// [INPUT]: Authenticated executor runtime environment requests, owner/admin permission checks, and worker WS request deps.
// [OUTPUT]: /api/control-plane/executors/:executorId/runtime-environments probe, async upgrade start, and job status routes.
// [POS]: Control-plane HTTP protocol for node runtime environment detection and allowlisted one-click upgrades.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import {
  isRuntimeEnvironmentId,
  isRuntimeEnvironmentUpgradeAllowed,
  type ExecutorRecord,
  type ExecutorRuntimeEnvironmentsSnapshot,
  type ExecutorRuntimeEnvironmentUpgradeResult,
  type RuntimeEnvironmentId,
  type RuntimeEnvironmentUpgradeJob,
} from '@shared/types'
import { listVisibleExecutorsForUser } from '../control-plane/collaboration'
import { executorWsService } from '../control-plane/executor-ws-service'
import { isTeamAdmin } from '../repositories/auth'
import { getUserIdFromHeader } from './shared'

const upstreamTimeoutMs = 15_000
const upgradeTimeoutMs = 15 * 60 * 1000
const jobTtlMs = 10 * 60 * 1000

export interface ExecutorRuntimeEnvironmentRouteDeps {
  listVisibleExecutors: (userId: string) => ExecutorRecord[]
  canManageExecutor: (userId: string, executor: ExecutorRecord) => boolean
  requestRuntimeEnvironments: (executorId: string, timeoutMs?: number) => Promise<ExecutorRuntimeEnvironmentsSnapshot>
  requestRuntimeEnvironmentUpgrade: (
    executorId: string,
    payload: {
      upgradeId: string
      environmentId: RuntimeEnvironmentId
      onProgress?: (progress: RuntimeEnvironmentUpgradeJob['progress'][number]) => void
    },
    timeoutMs?: number,
  ) => Promise<ExecutorRuntimeEnvironmentUpgradeResult>
  now?: () => string
  generateUpgradeId?: () => string
  jobTtlMs?: number
}

const defaultDeps = (): ExecutorRuntimeEnvironmentRouteDeps => ({
  listVisibleExecutors: (userId) => listVisibleExecutorsForUser(userId),
  canManageExecutor: (userId, executor) => (
    executor.ownerUserId === userId
    || Boolean(executor.visibility === 'team' && executor.teamId && isTeamAdmin(executor.teamId, userId))
  ),
  requestRuntimeEnvironments: (executorId, timeoutMs) => (
    executorWsService.requestRuntimeEnvironments(executorId, timeoutMs)
  ),
  requestRuntimeEnvironmentUpgrade: (executorId, payload, timeoutMs) => (
    executorWsService.requestRuntimeEnvironmentUpgrade(executorId, payload, timeoutMs)
  ),
})

const errorBody = (code: string, message: string, extra?: Record<string, unknown>) => ({
  ok: false,
  code,
  message,
  ...extra,
})

const isManagedCloudExecutor = (executor: Pick<ExecutorRecord, 'executorSource' | 'managedBy' | 'runtimeClass'>) => (
  executor.executorSource === 'managed-cloud'
  || executor.managedBy === 'wemux'
  || executor.managedBy === 'vibemux'
  || executor.runtimeClass === 'managed-worker'
)

export const registerExecutorRuntimeEnvironmentRoutes = (
  app: Hono,
  requireAuth: MiddlewareHandler,
  options: Partial<ExecutorRuntimeEnvironmentRouteDeps> = {},
) => {
  const deps: ExecutorRuntimeEnvironmentRouteDeps = { ...defaultDeps(), ...options }
  const now = deps.now ?? (() => new Date().toISOString())
  const generateUpgradeId = deps.generateUpgradeId ?? (() => crypto.randomUUID())
  const jobs = new Map<string, RuntimeEnvironmentUpgradeJob>()
  const activeJobs = new Map<string, string>()

  const pruneJobs = () => {
    const nowMs = Date.parse(now())
    const ttl = deps.jobTtlMs ?? jobTtlMs
    for (const [upgradeId, job] of jobs.entries()) {
      if (job.status === 'running' || !job.finishedAt) continue
      if (nowMs - Date.parse(job.finishedAt) > ttl) {
        jobs.delete(upgradeId)
      }
    }
  }

  const resolveVisibleExecutor = (userId: string, executorId: string) => (
    deps.listVisibleExecutors(userId).find((executor) => executor.executorId === executorId) ?? null
  )

  app.post('/api/control-plane/executors/:executorId/runtime-environments', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json(errorBody('unauthorized', '未登录'), 401)
    }
    const executorId = c.req.param('executorId')?.trim() || ''
    if (!executorId) {
      return c.json(errorBody('executor_not_found', '执行器不存在或无权限访问。'), 404)
    }
    const executor = resolveVisibleExecutor(userId, executorId)
    if (!executor) {
      return c.json(errorBody('executor_not_found', '执行器不存在或无权限访问。'), 404)
    }
    if (executor.status !== 'online') {
      return c.json(errorBody('executor_offline', '节点当前离线，无法读取运行环境。'), 409)
    }

    try {
      const snapshot = await deps.requestRuntimeEnvironments(executorId, upstreamTimeoutMs)
      return c.json({ ok: true, executorId, snapshot })
    } catch (error) {
      return c.json(errorBody(
        'runtime_probe_failed',
        error instanceof Error ? error.message : '节点运行环境读取失败。',
      ), 503)
    }
  })

  app.post('/api/control-plane/executors/:executorId/runtime-environments/:environmentId/upgrade', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json(errorBody('unauthorized', '未登录'), 401)
    }
    const executorId = c.req.param('executorId')?.trim() || ''
    const environmentIdParam = c.req.param('environmentId')?.trim() || ''
    if (!executorId) {
      return c.json(errorBody('executor_not_found', '执行器不存在或无权限访问。'), 404)
    }
    if (!isRuntimeEnvironmentId(environmentIdParam)) {
      return c.json(errorBody('invalid_environment', '未知的运行环境。'), 400)
    }
    const environmentId = environmentIdParam
    if (!isRuntimeEnvironmentUpgradeAllowed(environmentId)) {
      return c.json(errorBody('runtime_upgrade_unsupported', '该运行环境不支持一键升级。'), 409)
    }

    const executor = resolveVisibleExecutor(userId, executorId)
    if (!executor) {
      return c.json(errorBody('executor_not_found', '执行器不存在或无权限访问。'), 404)
    }
    if (!deps.canManageExecutor(userId, executor)) {
      return c.json(errorBody('executor_forbidden', '无权限升级该节点的运行环境。'), 403)
    }
    if (isManagedCloudExecutor(executor)) {
      return c.json(errorBody('runtime_upgrade_unsupported', '官方云节点的运行环境不支持手动升级。'), 409)
    }
    if (executor.status !== 'online') {
      return c.json(errorBody('executor_offline', '节点当前离线，无法升级运行环境。'), 409)
    }

    pruneJobs()
    const activeKey = `${executorId}:${environmentId}`
    const activeUpgradeId = activeJobs.get(activeKey)
    if (activeUpgradeId) {
      const activeJob = jobs.get(activeUpgradeId)
      return c.json(errorBody(
        'upgrade_in_progress',
        '该运行环境正在升级中，请等待当前升级完成。',
        activeJob ? { job: activeJob } : undefined,
      ), 409)
    }

    const upgradeId = generateUpgradeId()
    const job: RuntimeEnvironmentUpgradeJob = {
      upgradeId,
      executorId,
      environmentId,
      status: 'running',
      progress: [],
      startedAt: now(),
    }
    jobs.set(upgradeId, job)
    activeJobs.set(activeKey, upgradeId)

    void deps.requestRuntimeEnvironmentUpgrade(executorId, {
      upgradeId,
      environmentId,
      onProgress: (progress) => {
        if (job.status !== 'running') return
        job.progress.push(progress)
        if (job.progress.length > 200) {
          job.progress.splice(0, job.progress.length - 200)
        }
      },
    }, upgradeTimeoutMs).then((result) => {
      if (result.progress.length > 0 && job.progress.length === 0) {
        job.progress.push(...result.progress.slice(-200))
      }
      job.result = result
      job.status = result.ok ? 'succeeded' : 'failed'
      job.error = result.ok ? undefined : (result.error || '运行环境升级失败。')
      job.finishedAt = now()
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : '运行环境升级失败。'
      job.status = 'failed'
      job.error = message
      job.finishedAt = now()
      job.result = {
        ok: false,
        environmentId,
        error: message,
        code: 'unexpected_error',
        progress: job.progress.slice(),
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
      }
    }).finally(() => {
      if (activeJobs.get(activeKey) === upgradeId) {
        activeJobs.delete(activeKey)
      }
    })

    return c.json({ ok: true, job }, 202)
  })

  app.get('/api/control-plane/executors/:executorId/runtime-environments/upgrades/:upgradeId', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json(errorBody('unauthorized', '未登录'), 401)
    }
    const executorId = c.req.param('executorId')?.trim() || ''
    const upgradeId = c.req.param('upgradeId')?.trim() || ''
    const executor = executorId ? resolveVisibleExecutor(userId, executorId) : null
    if (!executor) {
      return c.json(errorBody('executor_not_found', '执行器不存在或无权限访问。'), 404)
    }
    const job = upgradeId ? jobs.get(upgradeId) : null
    if (!job || job.executorId !== executorId) {
      return c.json(errorBody('upgrade_not_found', '升级任务不存在或已过期。'), 404)
    }
    return c.json({ ok: true, job })
  })
}
