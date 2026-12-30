// [INPUT]: Managed-cloud runtime/usage payloads plus loading and error flags from `/execution`.
// [OUTPUT]: Official cloud node overview card with live availability, free-trial quota, and loading/error states.
// [POS]: Presentational managed-cloud summary on the node management page; does not fetch control-plane data.
// [PROTOCOL]: Update this header when exported contracts change, then check AGENTS.md.
import { useMemo } from 'react'
import { Cloud, PauseCircle, PlayCircle, ShieldCheck, Wallet } from 'lucide-react'
import type { ExecutorRecord } from '@shared/types'
import type { ManagedCloudRuntimeStatus, ManagedCloudUsageResponse } from '../../lib/api'
import { resolveManagedCloudLifecycleStateForDisplay } from '../../lib/managed-cloud-executor'
import { resolveManagedCloudPanelLoadState, resolveManagedCloudUsageQuota } from '../../lib/managed-cloud-usage'
import { useTranslation } from '../../lib/i18n/react'
import { formatDate } from '../../lib/utils'

export function ManagedCloudOverviewPanel({
  executors,
  managedCloudRuntime,
  managedCloudRuntimeLoading = false,
  managedCloudRuntimeError = false,
  managedCloudUsage,
  managedCloudUsageLoading = false,
  managedCloudUsageError = false,
  busy,
  onStartManagedCloudExecutor,
  onRetryManagedCloudRuntime,
  onRetryManagedCloudUsage,
}: {
  executors: ExecutorRecord[]
  managedCloudRuntime: ManagedCloudRuntimeStatus | null
  managedCloudRuntimeLoading?: boolean
  managedCloudRuntimeError?: boolean
  managedCloudUsage: ManagedCloudUsageResponse | null
  managedCloudUsageLoading?: boolean
  managedCloudUsageError?: boolean
  busy: boolean
  onStartManagedCloudExecutor: () => Promise<void>
  onRetryManagedCloudRuntime?: () => void | Promise<void>
  onRetryManagedCloudUsage?: () => void | Promise<void>
}) {
  const { t } = useTranslation()
  const managedCloudExecutors = executors.filter((executor) => executor.executorSource === 'managed-cloud' || executor.managedBy === 'vibemux')

  const managedCloudOverview = useMemo(() => {
    const runtime = managedCloudRuntime
    const runtimeLoadState = resolveManagedCloudPanelLoadState({
      loading: managedCloudRuntimeLoading,
      error: managedCloudRuntimeError,
      hasValue: runtime != null,
    })
    const usageQuota = resolveManagedCloudUsageQuota(managedCloudUsage)
    const usageLoadState = resolveManagedCloudPanelLoadState({
      loading: managedCloudUsageLoading,
      error: managedCloudUsageError,
      hasValue: usageQuota != null,
    })
    const activeLeaseCount = managedCloudExecutors.filter((executor) => resolveManagedCloudLifecycleStateForDisplay(executor) === 'active').length
    const autoStoppedExecutors = managedCloudExecutors
      .filter((executor) => resolveManagedCloudLifecycleStateForDisplay(executor) === 'auto-stopped')
      .sort((left, right) => (
        (right.managedCloudLifecycle?.stoppedAt || '').localeCompare(left.managedCloudLifecycle?.stoppedAt || '')
      ))
    const latestAutoStoppedExecutor = autoStoppedExecutors[0]
    const available = runtimeLoadState === 'ready' && Boolean(runtime?.available)
    const productMessage = runtimeLoadState === 'loading'
      ? t('execution.managedCloud.loadingMessage', { defaultValue: '正在加载官方云节点状态…' })
      : runtimeLoadState === 'error' || runtimeLoadState === 'unavailable'
        ? t('execution.managedCloud.errorMessage', { defaultValue: '官方云节点状态加载失败，请重试。' })
        : available
          ? t('execution.managedCloud.readyMessage', { defaultValue: '官方云节点已就绪，任务可在云端执行，无需本地运行环境。' })
          : t('execution.managedCloud.unavailableMessage', { defaultValue: '官方云节点当前不可用，请稍后重试。' })

    return {
      runtimeLoadState,
      usageLoadState,
      available,
      productMessage,
      managedExecutorCount: managedCloudExecutors.length,
      activeLeaseCount,
      latestAutoStoppedExecutor,
      usedComputeHours: usageQuota?.usedComputeHours ?? 0,
      remainingComputeHours: usageQuota?.remainingComputeHours ?? 0,
      usagePercent: usageQuota?.usagePercent ?? 0,
    }
  }, [
    managedCloudRuntime,
    managedCloudRuntimeLoading,
    managedCloudRuntimeError,
    managedCloudUsage,
    managedCloudUsageLoading,
    managedCloudUsageError,
    managedCloudExecutors,
    t,
  ])

  const runtimePending = managedCloudOverview.runtimeLoadState === 'loading'
    || managedCloudOverview.runtimeLoadState === 'error'
    || managedCloudOverview.runtimeLoadState === 'unavailable'

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4 shadow-sm shadow-black/20">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-100 text-zinc-950">
              <Cloud className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-zinc-100">{t('execution.managedCloud.title', { defaultValue: '官方云节点' })}</p>
              <div className="flex items-center gap-1.5">
                <span className={managedCloudOverview.available ? 'h-1.5 w-1.5 rounded-full bg-emerald-400' : 'h-1.5 w-1.5 rounded-full bg-zinc-600'} />
                <p className="text-xs text-zinc-500">
                  {managedCloudOverview.runtimeLoadState === 'loading'
                    ? t('execution.managedCloud.statusLoading', { defaultValue: '加载中...' })
                    : runtimePending
                      ? t('execution.managedCloud.statusError', { defaultValue: '—' })
                      : managedCloudOverview.available
                        ? t('execution.managedCloud.available', { defaultValue: '官方云节点运行时可用' })
                        : t('execution.managedCloud.unavailable', { defaultValue: '官方云节点运行时当前不可用' })}
                </p>
              </div>
            </div>
          </div>
          <p className="max-w-2xl text-sm text-zinc-400">
            {managedCloudOverview.productMessage}
          </p>
        </div>
        <div className="flex items-start gap-2">
          {managedCloudOverview.runtimeLoadState === 'error' || managedCloudOverview.runtimeLoadState === 'unavailable' ? (
            <button
              type="button"
              onClick={() => {
                void onRetryManagedCloudRuntime?.()
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-900"
            >
              {t('execution.managedCloud.retry', { defaultValue: '重试' })}
            </button>
          ) : null}
          {managedCloudExecutors.length === 0 && managedCloudOverview.available ? (
            <button
              type="button"
              onClick={onStartManagedCloudExecutor}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <PlayCircle className="h-3.5 w-3.5" />
              {t('execution.managedCloud.start', { defaultValue: '启动官方云节点' })}
            </button>
          ) : null}
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <ManagedCloudMetricCard
          icon={<ShieldCheck className="h-4 w-4" />}
          label={t('execution.managedCloud.status', { defaultValue: '运行状态' })}
          value={managedCloudOverview.runtimeLoadState === 'loading'
            ? t('execution.managedCloud.statusLoading', { defaultValue: '加载中...' })
            : runtimePending
              ? t('execution.managedCloud.statusError', { defaultValue: '—' })
              : managedCloudOverview.available
                ? t('execution.managedCloud.statusReady', { defaultValue: '已就绪' })
                : t('execution.managedCloud.statusUnavailable', { defaultValue: '不可用' })}
          meta={t('execution.managedCloud.hosted', { defaultValue: '云端托管 · 空闲自动回收' })}
        />
        <ManagedCloudMetricCard
          icon={<Cloud className="h-4 w-4" />}
          label={t('execution.managedCloud.executors', { defaultValue: '云端执行节点' })}
          value={String(managedCloudOverview.managedExecutorCount)}
          meta={managedCloudOverview.managedExecutorCount > 0
            ? t('execution.managedCloud.activeNodes', { defaultValue: '{{count}} 个运行中', count: managedCloudOverview.activeLeaseCount })
            : t('execution.managedCloud.notRunning', { defaultValue: '未运行' })}
        />
        <div className="min-w-[180px] rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-3">
          <div className="flex items-center gap-2 text-zinc-500">
            <Wallet className="h-4 w-4" />
            <span className="text-xs">{t('execution.managedCloud.usage', { defaultValue: '算力使用' })}</span>
          </div>
          {managedCloudOverview.usageLoadState === 'ready' ? (
            <>
              <p className="mt-2 text-lg font-semibold text-zinc-100">{managedCloudOverview.usedComputeHours.toFixed(1)}h</p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={managedCloudOverview.usagePercent >= 90 ? 'h-full rounded-full bg-amber-500/80' : 'h-full rounded-full bg-emerald-500/80'}
                  style={{ width: `${managedCloudOverview.usagePercent}%` }}
                />
              </div>
              <p className="mt-1 text-xs text-zinc-500">
                {t('execution.managedCloud.remaining', { defaultValue: '剩余 {{count}}h', count: managedCloudOverview.remainingComputeHours.toFixed(1) })}
                {' · '}{managedCloudOverview.usagePercent}%
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-lg font-semibold text-zinc-100">
                {managedCloudOverview.usageLoadState === 'loading'
                  ? t('execution.managedCloud.statusLoading', { defaultValue: '加载中...' })
                  : t('execution.managedCloud.statusError', { defaultValue: '—' })}
              </p>
              {managedCloudOverview.usageLoadState === 'error' || managedCloudOverview.usageLoadState === 'unavailable' ? (
                <button
                  type="button"
                  onClick={() => {
                    void onRetryManagedCloudUsage?.()
                  }}
                  className="mt-2 text-xs text-zinc-300 underline-offset-2 hover:underline"
                >
                  {t('execution.managedCloud.retry', { defaultValue: '重试' })}
                </button>
              ) : (
                <p className="mt-1 text-xs text-zinc-500">
                  {t('execution.managedCloud.statusLoading', { defaultValue: '加载中...' })}
                </p>
              )}
            </>
          )}
        </div>
        <ManagedCloudMetricCard
          icon={<PauseCircle className="h-4 w-4" />}
          label={t('execution.managedCloud.latestStop', { defaultValue: '最近自动停止' })}
          value={managedCloudOverview.latestAutoStoppedExecutor?.name || t('execution.managedCloud.none', { defaultValue: '无' })}
          meta={managedCloudOverview.latestAutoStoppedExecutor?.managedCloudLifecycle?.stoppedAt
            ? formatDate(managedCloudOverview.latestAutoStoppedExecutor.managedCloudLifecycle.stoppedAt)
            : t('execution.managedCloud.noAutoStop', { defaultValue: '暂无自动停止记录' })}
        />
      </div>
      {managedCloudOverview.latestAutoStoppedExecutor?.managedCloudLifecycle?.stopReason ? (
        <div className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-3">
          <p className="text-xs text-amber-200/80">
            {t('execution.managedCloud.latestStopReason', { defaultValue: 'Latest auto-stop reason' })}
          </p>
          <p className="mt-1 text-sm text-amber-50">
            {managedCloudOverview.latestAutoStoppedExecutor.managedCloudLifecycle.stopReason}
          </p>
        </div>
      ) : null}
    </div>
  )
}

function ManagedCloudMetricCard({
  icon,
  label,
  value,
  meta,
}: {
  icon: React.ReactNode
  label: string
  value: string
  meta: string
}) {
  return (
    <div className="min-w-[180px] rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-3">
      <div className="flex items-center gap-2 text-zinc-500">
        {icon}
        <span className="text-xs">{label}</span>
      </div>
      <p className="mt-2 text-lg font-semibold text-zinc-100">{value}</p>
      <p className="mt-1 text-xs text-zinc-500">{meta}</p>
    </div>
  )
}
