// [INPUT]: Selected executor id/online state, runtime environment probe/upgrade APIs, and current language.
// [OUTPUT]: Live runtime environment section for the executor detail dialog: availability, versions, one-click upgrade progress, failures, and retry.
// [POS]: Node detail runtime environment panel; derives all values from worker responses and server-hosted upgrade jobs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, TerminalSquare } from 'lucide-react'
import { toast } from 'sonner'
import type {
  ExecutorRuntimeEnvironment,
  ExecutorRuntimeEnvironmentsSnapshot,
  RuntimeEnvironmentId,
  RuntimeEnvironmentUpgradeJob,
  RuntimeEnvironmentUpgradePhase,
} from '@shared/types'
import { api } from '../../lib/api'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { cn } from '../../lib/utils'

const tr = (language: string, zh: string, en: string) => language === 'zh' ? zh : en
const POLL_INTERVAL_MS = 600

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const getPhaseLabel = (phase: RuntimeEnvironmentUpgradePhase, language: string) => {
  if (phase === 'preparing') return tr(language, '准备中', 'Preparing')
  if (phase === 'installing') return tr(language, '安装中', 'Installing')
  if (phase === 'verifying') return tr(language, '验证版本中', 'Verifying')
  if (phase === 'succeeded') return tr(language, '升级完成', 'Completed')
  return tr(language, '升级失败', 'Failed')
}

const getAvailabilityLabel = (environment: ExecutorRuntimeEnvironment, language: string) => {
  if (environment.availability === 'available') return tr(language, '可用', 'Available')
  if (environment.availability === 'error') return tr(language, '异常', 'Error')
  return tr(language, '未安装', 'Not installed')
}

const getAvailabilityBadgeClassName = (environment: ExecutorRuntimeEnvironment) => {
  if (environment.availability === 'available') return 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
  if (environment.availability === 'error') return 'border-rose-500/25 bg-rose-500/10 text-rose-300'
  return 'border-amber-500/25 bg-amber-500/10 text-amber-200'
}

const getUnsupportedReason = (environment: ExecutorRuntimeEnvironment, language: string) => {
  if (environment.upgradeUnsupportedCode === 'bundled_runtime') {
    return tr(language, 'Pi 随 Worker 内置发布，请升级 Worker 版本。', 'Pi is bundled with the Worker; update the Worker instead.')
  }
  if (environment.upgradeUnsupportedCode === 'packaged_opencode') {
    return tr(language, 'OpenCode 随 Worker 内置发布，请升级 Worker 版本。', 'OpenCode is bundled with the Worker; update the Worker instead.')
  }
  if (environment.upgradeUnsupportedCode === 'npm_unavailable') {
    return tr(language, '未检测到 npm，无法自动升级。', 'npm is not available, so automatic upgrade is unavailable.')
  }
  if (environment.upgradeUnsupportedCode === 'not_allowed') {
    return tr(language, '该运行环境不支持一键升级。', 'This runtime does not support one-click upgrade.')
  }
  return environment.upgradeUnsupportedReason
    || tr(language, '当前不支持一键升级。', 'One-click upgrade is not supported.')
}

const applyUpgradeResultToSnapshot = (
  snapshot: ExecutorRuntimeEnvironmentsSnapshot | null,
  job: RuntimeEnvironmentUpgradeJob,
): ExecutorRuntimeEnvironmentsSnapshot | null => {
  if (!snapshot) return snapshot
  const result = job.result
  if (!result?.ok) return snapshot
  const updatedEnvironment = result.environment
  return {
    ...snapshot,
    environments: snapshot.environments.map((environment) => {
      if (environment.id !== job.environmentId) return environment
      if (updatedEnvironment) {
        return { ...environment, ...updatedEnvironment }
      }
      return result.version
        ? { ...environment, availability: 'available', available: true, version: result.version }
        : environment
    }),
  }
}

const useExecutorRuntimeEnvironments = (params: {
  executorId: string
  online: boolean
  enabled: boolean
}) => {
  const { executorId, online, enabled } = params
  const [snapshot, setSnapshot] = useState<ExecutorRuntimeEnvironmentsSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [jobs, setJobs] = useState<Partial<Record<RuntimeEnvironmentId, RuntimeEnvironmentUpgradeJob>>>({})
  const requestSerialRef = useRef(0)
  const pollControllersRef = useRef<Partial<Record<RuntimeEnvironmentId, AbortController>>>({})
  const upgradingRef = useRef<Set<RuntimeEnvironmentId>>(new Set())
  const mountedRef = useRef(true)

  const abortPolls = useCallback(() => {
    for (const controller of Object.values(pollControllersRef.current)) {
      controller?.abort()
    }
    pollControllersRef.current = {}
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortPolls()
      upgradingRef.current.clear()
    }
  }, [abortPolls])

  useEffect(() => {
    abortPolls()
    upgradingRef.current.clear()
    setSnapshot(null)
    setError('')
    setJobs({})
    setLoading(false)
  }, [abortPolls, executorId])

  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (!enabled || !executorId) return
    const serial = ++requestSerialRef.current
    if (!online) {
      setLoading(false)
      if (!options?.silent) {
        setError('')
      }
      return
    }
    if (!options?.silent) {
      setLoading(true)
    }
    setError('')
    try {
      const response = await api.getExecutorRuntimeEnvironments(executorId)
      if (!mountedRef.current || serial !== requestSerialRef.current) return
      setSnapshot(response.snapshot)
    } catch (loadError) {
      if (!mountedRef.current || serial !== requestSerialRef.current) return
      setError(loadError instanceof Error ? loadError.message : tr('zh', '读取节点运行环境失败。', 'Failed to read executor runtime environments.'))
    } finally {
      if (mountedRef.current && serial === requestSerialRef.current) {
        setLoading(false)
      }
    }
  }, [enabled, executorId, online])

  useEffect(() => {
    if (!enabled) return
    if (!online) {
      setSnapshot(null)
      setLoading(false)
      setError('')
      return
    }
    void load()
  }, [enabled, load, online])

  const upgrade = useCallback(async (environmentId: RuntimeEnvironmentId): Promise<RuntimeEnvironmentUpgradeJob | null> => {
    if (!enabled || !online || !executorId) return null
    if (upgradingRef.current.has(environmentId)) return null
    upgradingRef.current.add(environmentId)
    pollControllersRef.current[environmentId]?.abort()
    const controller = new AbortController()
    pollControllersRef.current[environmentId] = controller

    const startedAt = new Date().toISOString()
    setJobs((current) => ({
      ...current,
      [environmentId]: {
        upgradeId: '',
        executorId,
        environmentId,
        status: 'running',
        progress: [],
        startedAt,
      },
    }))

    try {
      const response = await api.startExecutorRuntimeEnvironmentUpgrade(executorId, environmentId)
      let job = response.job
      if (mountedRef.current) {
        setJobs((current) => ({ ...current, [environmentId]: job }))
      }

      while (job.status === 'running') {
        if (controller.signal.aborted) return null
        await sleep(POLL_INTERVAL_MS)
        if (controller.signal.aborted) return null
        const polled = await api.getExecutorRuntimeEnvironmentUpgradeJob(executorId, job.upgradeId)
        job = polled.job
        if (!mountedRef.current) return job
        setJobs((current) => ({ ...current, [environmentId]: job }))
      }

      if (job.status === 'succeeded') {
        setSnapshot((current) => applyUpgradeResultToSnapshot(current, job))
      }
      return job
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : tr('zh', '启动升级失败。', 'Failed to start upgrade.')
      const failedJob: RuntimeEnvironmentUpgradeJob = {
        upgradeId: pollControllersRef.current[environmentId] ? `failed-${Date.now()}` : '',
        executorId,
        environmentId,
        status: 'failed',
        progress: [{
          phase: 'failed',
          message,
          at: new Date().toISOString(),
        }],
        startedAt,
        finishedAt: new Date().toISOString(),
        error: message,
      }
      if (mountedRef.current) {
        setJobs((current) => ({ ...current, [environmentId]: failedJob }))
      }
      return failedJob
    } finally {
      if (pollControllersRef.current[environmentId] === controller) {
        delete pollControllersRef.current[environmentId]
      }
      upgradingRef.current.delete(environmentId)
    }
  }, [enabled, executorId, online])

  const refresh = useCallback(async () => {
    await load()
  }, [load])

  return {
    snapshot,
    loading,
    error,
    jobs,
    upgrade,
    refresh,
  }
}

export function ExecutorRuntimeEnvironmentsPanel({
  executorId,
  online,
  language,
}: {
  executorId: string
  online: boolean
  language: string
}) {
  const { snapshot, loading, error, jobs, upgrade, refresh } = useExecutorRuntimeEnvironments({
    executorId,
    online,
    enabled: true,
  })

  const handleUpgrade = async (environmentId: RuntimeEnvironmentId) => {
    const job = await upgrade(environmentId)
    if (!job) return
    const label = snapshot?.environments.find((environment) => environment.id === environmentId)?.label || environmentId
    if (job.status === 'succeeded') {
      const version = job.result?.version
      toast.success(version
        ? tr(language, `${label} 已升级到 v${version}`, `${label} upgraded to v${version}`)
        : tr(language, `${label} 升级完成`, `${label} upgrade completed`))
    } else if (job.status === 'failed') {
      toast.error(job.error || tr(language, `${label} 升级失败`, `${label} upgrade failed`))
    }
  }

  return (
    <Card className="rounded-lg border-zinc-800 bg-zinc-950/75" data-testid="runtime-environments-panel">
      <CardContent className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-2.5 text-zinc-300">
              <TerminalSquare className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-medium text-zinc-100">{tr(language, '运行环境', 'Runtime Environments')}</h3>
              <p className="mt-1 text-sm text-zinc-500">
                {tr(language, '所选节点实际检测到的 Agent 运行时、可用状态与版本。升级命令仅在对应节点本机执行。', 'Agent runtimes actually detected on the selected node, with availability and versions. Upgrades execute only on that node.')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!online || loading}
            onClick={() => void refresh()}
            className="border-zinc-800 bg-zinc-950 text-zinc-200 hover:bg-zinc-900 hover:text-zinc-50"
            data-testid="runtime-environments-refresh"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {tr(language, '刷新', 'Refresh')}
          </Button>
        </div>

        <div className="mt-4 space-y-3">
          {!online ? (
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-100">
              {tr(language, '节点当前离线，无法读取实时运行环境。启动节点后即可查看版本并升级。', 'The node is offline, so live runtime environments cannot be read. Start the node to view versions and upgrade.')}
            </div>
          ) : null}

          {online && loading && !snapshot ? (
            <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-3 py-3 text-sm text-zinc-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tr(language, '正在读取节点运行环境...', 'Reading node runtime environments...')}
            </div>
          ) : null}

          {online && error && !snapshot ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-100">
              <span>{tr(language, `读取运行环境失败：${error}`, `Failed to read runtime environments: ${error}`)}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void refresh()}
                className="border-rose-500/30 bg-rose-500/10 text-rose-100 hover:bg-rose-500/20"
              >
                {tr(language, '重试', 'Retry')}
              </Button>
            </div>
          ) : null}

          {online && snapshot ? snapshot.environments.map((environment) => {
            const job = jobs[environment.id]
            const running = job?.status === 'running'
            const failed = job?.status === 'failed'
            const succeeded = job?.status === 'succeeded'
            const latestProgress = job?.progress?.at(-1)
            const percent = latestProgress?.percent
            return (
              <div
                key={environment.id}
                className={cn(
                  'rounded-lg border px-3 py-3',
                  failed
                    ? 'border-rose-500/25 bg-rose-500/5'
                    : running
                      ? 'border-sky-500/25 bg-sky-500/5'
                      : 'border-zinc-800 bg-zinc-900/40',
                )}
                data-testid={`runtime-env-${environment.id}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-100">{environment.label}</span>
                      <Badge className={cn('border', getAvailabilityBadgeClassName(environment))}>
                        {getAvailabilityLabel(environment, language)}
                      </Badge>
                      <span className="font-mono text-xs text-zinc-400" data-testid={`runtime-env-version-${environment.id}`}>
                        {environment.version ? `v${environment.version}` : tr(language, '版本未知', 'Version unknown')}
                      </span>
                    </div>
                    {environment.detail ? (
                      <p className="mt-1 text-xs leading-5 text-zinc-500">{environment.detail}</p>
                    ) : null}
                    {!environment.upgradeSupported ? (
                      <p className="mt-1 text-xs leading-5 text-zinc-500" data-testid={`runtime-env-unsupported-${environment.id}`}>
                        {tr(language, '不可升级', 'Not upgradable')} · {getUnsupportedReason(environment, language)}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {environment.upgradeSupported ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!online || running}
                        onClick={() => void handleUpgrade(environment.id)}
                        className="border-zinc-700 bg-zinc-950 text-zinc-100 hover:bg-zinc-900 hover:text-zinc-50"
                        data-testid={`runtime-env-upgrade-${environment.id}`}
                      >
                        {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {running
                          ? tr(language, '升级中...', 'Upgrading...')
                          : failed
                            ? tr(language, '重试', 'Retry')
                            : environment.upgradeAction === 'install'
                              ? tr(language, '安装', 'Install')
                              : tr(language, '升级', 'Upgrade')}
                      </Button>
                    ) : (
                      <Badge className="border border-zinc-700 bg-zinc-900 text-zinc-400">
                        {tr(language, '不可升级', 'Not upgradable')}
                      </Badge>
                    )}
                  </div>
                </div>

                {job && (running || failed || succeeded) ? (
                  <div className="mt-3 space-y-1.5" data-testid={`runtime-env-progress-${environment.id}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className={cn(
                        failed ? 'text-rose-300' : succeeded ? 'text-emerald-300' : 'text-sky-200',
                      )}>
                        {latestProgress
                          ? `${getPhaseLabel(latestProgress.phase, language)} · ${latestProgress.message}`
                          : getPhaseLabel(running ? 'preparing' : failed ? 'failed' : 'succeeded', language)}
                      </span>
                      {typeof percent === 'number' ? (
                        <span className="tabular-nums text-zinc-400">{percent}%</span>
                      ) : null}
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          failed ? 'bg-rose-500/80' : succeeded ? 'bg-emerald-500/80' : 'bg-sky-500/80',
                          running && typeof percent !== 'number' ? 'w-1/3 animate-pulse' : '',
                        )}
                        style={typeof percent === 'number' ? { width: `${Math.max(0, Math.min(100, percent))}%` } : undefined}
                      />
                    </div>
                    {failed ? (
                      <p className="text-xs leading-5 text-rose-200" data-testid={`runtime-env-error-${environment.id}`}>
                        {tr(language, `升级失败：${job.error || job.result?.error || '未知错误'}`, `Upgrade failed: ${job.error || job.result?.error || 'Unknown error'}`)}
                      </p>
                    ) : null}
                    {succeeded ? (
                      <p className="text-xs leading-5 text-emerald-200" data-testid={`runtime-env-success-${environment.id}`}>
                        {job.result?.version
                          ? tr(language, `已升级到 v${job.result.version}`, `Upgraded to v${job.result.version}`)
                          : tr(language, '升级完成', 'Upgrade completed')}
                      </p>
                    ) : null}
                    {job.progress?.length > 1 ? (
                      <details className="pt-1 text-xs text-zinc-500">
                        <summary className="cursor-pointer select-none">{tr(language, '查看升级日志', 'View upgrade log')}</summary>
                        <div className="mt-1 max-h-32 space-y-1 overflow-y-auto rounded border border-zinc-800 bg-black/30 p-2 font-mono text-[11px] leading-4 text-zinc-400">
                          {job.progress.map((entry, index) => (
                            <div key={`${entry.at}-${index}`}>[{getPhaseLabel(entry.phase, language)}] {entry.message}</div>
                          ))}
                        </div>
                      </details>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          }) : null}
        </div>
      </CardContent>
    </Card>
  )
}
