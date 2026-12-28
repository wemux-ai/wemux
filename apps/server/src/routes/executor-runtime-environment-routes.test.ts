import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import type {
  ExecutorRecord,
  ExecutorRuntimeEnvironmentsSnapshot,
  ExecutorRuntimeEnvironmentUpgradeResult,
  RuntimeEnvironmentId,
  RuntimeEnvironmentUpgradeProgress,
} from '@shared/types'
import {
  registerExecutorRuntimeEnvironmentRoutes,
  type ExecutorRuntimeEnvironmentRouteDeps,
} from './executor-runtime-environment-routes'

const requireTestAuth: MiddlewareHandler = async (c, next) => {
  const userId = c.req.header('x-test-user')
  if (userId) c.set('userId', userId)
  await next()
}

const authHeaders = (userId: string) => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

const createExecutor = (overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: 'exec-owner',
  machineId: 'machine-1',
  machineName: 'Owner Mac',
  name: 'Owner Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 2,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-12-28T00:00:00.000Z',
  ...overrides,
})

const createSnapshot = (): ExecutorRuntimeEnvironmentsSnapshot => ({
  capturedAt: '2026-12-28T00:00:00.000Z',
  environments: [
    {
      id: 'opencode',
      label: 'OpenCode',
      availability: 'available',
      available: true,
      version: '1.17.3',
      upgradeSupported: true,
      upgradeAction: 'upgrade',
      upgradeStrategy: 'npm-global',
    },
    {
      id: 'pi',
      label: 'Pi',
      availability: 'available',
      available: true,
      version: '0.70.6',
      upgradeSupported: false,
      upgradeUnsupportedCode: 'bundled_runtime',
      upgradeUnsupportedReason: 'Pi 随 Worker 内置发布，请升级 Worker 版本。',
    },
  ],
})

const createHarness = (overrides: Partial<ExecutorRuntimeEnvironmentRouteDeps> = {}) => {
  const executors: ExecutorRecord[] = [
    createExecutor(),
    createExecutor({ executorId: 'exec-offline', status: 'offline' }),
    createExecutor({ executorId: 'exec-team', ownerUserId: 'user-b', visibility: 'team', teamId: 'team-1' }),
    createExecutor({ executorId: 'exec-managed', executorSource: 'managed-cloud', managedBy: 'wemux', runtimeClass: 'managed-worker' }),
  ]
  const deps: ExecutorRuntimeEnvironmentRouteDeps = {
    listVisibleExecutors: (userId) => executors.filter((executor) => {
      if (executor.ownerUserId === userId) return true
      return executor.visibility === 'team' && executor.teamId === 'team-1'
    }),
    canManageExecutor: (userId, executor) => (
      executor.ownerUserId === userId
      || (executor.visibility === 'team' && executor.teamId === 'team-1' && userId === 'admin-a')
    ),
    requestRuntimeEnvironments: async () => createSnapshot(),
    requestRuntimeEnvironmentUpgrade: async () => {
      throw new Error('upgrade stub not configured')
    },
    ...overrides,
  }
  const app = new Hono()
  registerExecutorRuntimeEnvironmentRoutes(app, requireTestAuth, deps)
  return { app, executors }
}

const postProbe = (app: Hono, executorId: string, userId = 'user-a') => (
  app.request(`/api/control-plane/executors/${executorId}/runtime-environments`, {
    method: 'POST',
    headers: authHeaders(userId),
    body: '{}',
  })
)

const postUpgrade = (app: Hono, executorId: string, environmentId: string, userId = 'user-a') => (
  app.request(`/api/control-plane/executors/${executorId}/runtime-environments/${environmentId}/upgrade`, {
    method: 'POST',
    headers: authHeaders(userId),
    body: '{}',
  })
)

const getJob = (app: Hono, executorId: string, upgradeId: string, userId = 'user-a') => (
  app.request(`/api/control-plane/executors/${executorId}/runtime-environments/upgrades/${upgradeId}`, {
    headers: authHeaders(userId),
  })
)

test('runtime environment probe requires auth, visibility, and an online executor', async () => {
  const { app } = createHarness()

  const anonymous = await app.request('/api/control-plane/executors/exec-owner/runtime-environments', {
    method: 'POST',
    body: '{}',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(anonymous.status, 401)

  const hidden = await postProbe(app, 'exec-owner', 'user-b')
  assert.equal(hidden.status, 404)
  assert.equal((await hidden.json() as { code: string }).code, 'executor_not_found')

  const offline = await postProbe(app, 'exec-offline')
  assert.equal(offline.status, 409)
  assert.equal((await offline.json() as { code: string }).code, 'executor_offline')

  const teamVisible = await postProbe(app, 'exec-team', 'user-a')
  assert.equal(teamVisible.status, 200)
  const body = await teamVisible.json() as { ok: boolean; snapshot: ExecutorRuntimeEnvironmentsSnapshot }
  assert.equal(body.ok, true)
  assert.equal(body.snapshot.environments.find((env) => env.id === 'opencode')?.version, '1.17.3')
})

test('runtime environment probe surfaces upstream failures as runtime_probe_failed', async () => {
  const { app } = createHarness({
    requestRuntimeEnvironments: async () => {
      throw new Error('node did not answer')
    },
  })
  const response = await postProbe(app, 'exec-owner')
  assert.equal(response.status, 503)
  const body = await response.json() as { code: string; message: string }
  assert.equal(body.code, 'runtime_probe_failed')
  assert.match(body.message, /node did not answer/)
})

test('runtime environment upgrade validates allowlist, ownership, admin permission, managed cloud, and offline state', async () => {
  let upgradeCalls = 0
  const { app } = createHarness({
    requestRuntimeEnvironmentUpgrade: async () => {
      upgradeCalls += 1
      throw new Error('should not start')
    },
  })

  const pi = await postUpgrade(app, 'exec-owner', 'pi')
  assert.equal(pi.status, 409)
  assert.equal((await pi.json() as { code: string }).code, 'runtime_upgrade_unsupported')

  const unknown = await postUpgrade(app, 'exec-owner', 'bash')
  assert.equal(unknown.status, 400)
  assert.equal((await unknown.json() as { code: string }).code, 'invalid_environment')

  const hidden = await postUpgrade(app, 'exec-owner', 'opencode', 'user-b')
  assert.equal(hidden.status, 404)

  const teamViewer = await postUpgrade(app, 'exec-team', 'opencode', 'user-a')
  assert.equal(teamViewer.status, 403)
  assert.equal((await teamViewer.json() as { code: string }).code, 'executor_forbidden')

  const managed = await postUpgrade(app, 'exec-managed', 'opencode')
  assert.equal(managed.status, 409)
  assert.equal((await managed.json() as { code: string }).code, 'runtime_upgrade_unsupported')

  const offline = await postUpgrade(app, 'exec-offline', 'opencode')
  assert.equal(offline.status, 409)
  assert.equal((await offline.json() as { code: string }).code, 'executor_offline')
  assert.equal(upgradeCalls, 0)
})

test('runtime environment upgrade blocks duplicate clicks, exposes progress, and allows a new upgrade after completion', async () => {
  const pending: { resolve?: (result: ExecutorRuntimeEnvironmentUpgradeResult) => void } = {}
  let calls = 0
  const upgradeCalls: Array<{ executorId: string; environmentId: string }> = []
  const { app } = createHarness({
    requestRuntimeEnvironmentUpgrade: async (executorId, payload) => {
      upgradeCalls.push({ executorId, environmentId: payload.environmentId })
      calls += 1
      payload.onProgress?.({
        phase: 'preparing',
        percent: 5,
        message: '正在准备升级 OpenCode',
        at: '2026-12-28T00:00:00.000Z',
      })
      if (calls === 1) {
        return await new Promise<ExecutorRuntimeEnvironmentUpgradeResult>((resolve) => {
          pending.resolve = resolve
        })
      }
      return {
        ok: true,
        environmentId: payload.environmentId,
        version: '2.0.0',
        progress: [],
        startedAt: '2026-12-28T00:00:05.000Z',
        finishedAt: '2026-12-28T00:00:06.000Z',
      }
    },
  })

  const first = await postUpgrade(app, 'exec-owner', 'opencode')
  assert.equal(first.status, 202)
  const firstBody = await first.json() as { ok: boolean; job: { upgradeId: string; status: string; environmentId: string } }
  assert.equal(firstBody.ok, true)
  assert.equal(firstBody.job.status, 'running')
  assert.equal(firstBody.job.environmentId, 'opencode')
  assert.equal(upgradeCalls.length, 1)

  const duplicate = await postUpgrade(app, 'exec-owner', 'opencode')
  assert.equal(duplicate.status, 409)
  const duplicateBody = await duplicate.json() as { code: string; job?: { upgradeId: string } }
  assert.equal(duplicateBody.code, 'upgrade_in_progress')
  assert.equal(duplicateBody.job?.upgradeId, firstBody.job.upgradeId)
  assert.equal(upgradeCalls.length, 1)

  const runningJob = await getJob(app, 'exec-owner', firstBody.job.upgradeId)
  assert.equal(runningJob.status, 200)
  const runningBody = await runningJob.json() as { job: { status: string; progress: Array<{ phase: string }> } }
  assert.equal(runningBody.job.status, 'running')
  assert.equal(runningBody.job.progress[0]?.phase, 'preparing')

  pending.resolve?.({
    ok: false,
    environmentId: 'opencode',
    error: 'OpenCode 升级失败：permission denied',
    code: 'command_failed',
    progress: [],
    startedAt: '2026-12-28T00:00:00.000Z',
    finishedAt: '2026-12-28T00:00:02.000Z',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))

  const failedJob = await getJob(app, 'exec-owner', firstBody.job.upgradeId)
  const failedBody = await failedJob.json() as { job: { status: string; error: string; result?: { ok: boolean } } }
  assert.equal(failedBody.job.status, 'failed')
  assert.match(failedBody.job.error, /permission denied/)
  assert.equal(failedBody.job.result?.ok, false)

  // Retry creates a fresh job and succeeds without stale error state.
  const retry = await postUpgrade(app, 'exec-owner', 'opencode')
  assert.equal(retry.status, 202)
  const retryBody = await retry.json() as { job: { upgradeId: string } }
  assert.notEqual(retryBody.job.upgradeId, firstBody.job.upgradeId)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const retryJob = await getJob(app, 'exec-owner', retryBody.job.upgradeId)
  const retryJobBody = await retryJob.json() as { job: { status: string; result?: { version?: string } } }
  assert.equal(retryJobBody.job.status, 'succeeded')
  assert.equal(retryJobBody.job.result?.version, '2.0.0')
  assert.equal(upgradeCalls.length, 2)
})

test('runtime environment upgrade job rejects unexpected upstream rejection with a readable error', async () => {
  const { app } = createHarness({
    requestRuntimeEnvironmentUpgrade: async () => {
      throw new Error('执行器已断开连接。')
    },
  })
  const started = await postUpgrade(app, 'exec-owner', 'codex')
  assert.equal(started.status, 202)
  const { job } = await started.json() as { job: { upgradeId: string } }
  await new Promise((resolve) => setTimeout(resolve, 0))
  const response = await getJob(app, 'exec-owner', job.upgradeId)
  const body = await response.json() as { job: { status: string; error: string } }
  assert.equal(body.job.status, 'failed')
  assert.match(body.job.error, /断开连接/)
})

test('runtime environment upgrade job endpoint enforces visibility and job ownership', async () => {
  const { app } = createHarness({
    requestRuntimeEnvironmentUpgrade: async (_executorId, payload) => ({
      ok: true,
      environmentId: payload.environmentId,
      version: '2.0.0',
      progress: [],
      startedAt: '2026-12-28T00:00:00.000Z',
      finishedAt: '2026-12-28T00:00:01.000Z',
    }),
  })
  const started = await postUpgrade(app, 'exec-owner', 'opencode')
  const { job } = await started.json() as { job: { upgradeId: string } }
  await new Promise((resolve) => setTimeout(resolve, 0))

  const otherUser = await getJob(app, 'exec-owner', job.upgradeId, 'user-b')
  assert.equal(otherUser.status, 404)
  const wrongExecutor = await getJob(app, 'exec-team', job.upgradeId, 'user-a')
  assert.equal(wrongExecutor.status, 404)
  const missing = await getJob(app, 'exec-owner', 'missing-upgrade')
  assert.equal(missing.status, 404)
  const visible = await getJob(app, 'exec-owner', job.upgradeId)
  assert.equal(visible.status, 200)
})
