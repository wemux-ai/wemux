import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import type { ExecutorDescriptor } from '@shared/types'
import type { RuntimeCloudAvailability } from '@shared/runtime-placement'
import { createWorkspaceRuntimeTargetService, type WorkspaceRuntimeTargetServiceDeps } from '../services/workspace-runtime-target-service'
import type { PlacementCandidateSources } from '../services/placement-candidate-service'
import type { ComputerRecord } from '../storage/postgres/computer-store-types'
import type { AuditLogRecord } from '../storage/postgres/governance-store'
import type { WorkspaceRuntimeTargetRecord, WorkspaceRuntimeTargetStore } from '../storage/postgres/workspace-runtime-target-store'
import { registerCollaborationWorkspaceRoutes } from './collaboration-workspace-routes'

const NOW = '2026-12-22T10:00:00.000Z'

const computer = (overrides: Partial<ComputerRecord> & { id: string; ownerUserId: string }): ComputerRecord => ({
  name: overrides.id,
  platform: 'darwin',
  approvalStatus: 'approved',
  approvalAttempts: 0,
  accessPolicy: {
    allowRemoteDesktop: true,
    allowAgentControl: true,
  },
  leaseEpoch: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
})

const executor = (overrides: Partial<ExecutorDescriptor> & { executorId: string; ownerUserId: string }): ExecutorDescriptor => ({
  machineId: overrides.executorId,
  machineName: overrides.executorId,
  name: overrides.executorId,
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution', 'git'],
  labels: [],
  createdAt: NOW,
  lastSeenAt: NOW,
  ...overrides,
})

const requireAuthFromHeader: MiddlewareHandler = async (c, next) => {
  const header = c.req.header('x-test-user')
  if (header) {
    c.set('userId', header)
  }
  await next()
}

const authHeaders = (userId: string) => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

const createHarness = (options: {
  cloud?: RuntimeCloudAvailability
  computers?: ComputerRecord[]
  executors?: ExecutorDescriptor[]
} = {}) => {
  const computers = options.computers ?? [
    computer({ id: 'computer-a', ownerUserId: 'user-a', name: 'MacBook A' }),
    computer({ id: 'computer-off', ownerUserId: 'user-a', name: 'Offline A' }),
    computer({ id: 'computer-b', ownerUserId: 'user-b', name: 'Other B' }),
  ]
  const executors = options.executors ?? [
    executor({ executorId: 'computer-a', ownerUserId: 'user-a' }),
    executor({ executorId: 'computer-off', ownerUserId: 'user-a', status: 'offline' }),
    executor({ executorId: 'computer-b', ownerUserId: 'user-b' }),
    executor({ executorId: 'exec-shared', ownerUserId: 'user-a', name: 'Office PC' }),
  ]
  const members = new Set(['user-a', 'user-member', 'user-b'])
  const admins = new Set(['user-a'])
  const storeState = new Map<string, WorkspaceRuntimeTargetRecord>([['ws-1', { workspaceId: 'ws-1', target: null }]])
  const audits: AuditLogRecord[] = []
  const store: WorkspaceRuntimeTargetStore = {
    async read(workspaceId) {
      return storeState.get(workspaceId) ?? null
    },
    async write(input) {
      if (!storeState.has(input.workspaceId)) return false
      storeState.set(input.workspaceId, {
        workspaceId: input.workspaceId,
        target: input.target,
        updatedByUserId: input.updatedByUserId,
        updatedAt: input.updatedAt,
      })
      return true
    },
  }
  const executorById = new Map(executors.map((item) => [item.executorId, item]))
  const sources: PlacementCandidateSources = {
    listComputersByOwner: (ownerUserId) => computers.filter((item) => item.ownerUserId === ownerUserId),
    listVisibleExecutors: (ownerUserId) => executors.filter((item) => item.ownerUserId === ownerUserId || item.visibility === 'team'),
    getExecutor: (executorId) => executorById.get(executorId) ?? null,
  }
  let seq = 0
  const deps: Partial<WorkspaceRuntimeTargetServiceDeps> = {
    workspaceExists: async (workspaceId) => workspaceId === 'ws-1',
    isMember: async (workspaceId, userId) => workspaceId === 'ws-1' && members.has(userId),
    isAdmin: async (workspaceId, userId) => workspaceId === 'ws-1' && admins.has(userId),
    candidateSources: sources,
    store,
    appendAudit: (record) => { audits.push(record) },
    cloud: () => options.cloud ?? { state: 'unsupported', reason: 'pending_support', message: 'pending support' },
    now: () => NOW,
    newId: () => `audit-${++seq}`,
  }
  const service = createWorkspaceRuntimeTargetService(deps)
  const app = new Hono()
  registerCollaborationWorkspaceRoutes(app, requireAuthFromHeader, { runtimeTargetService: service })
  return { app, service, storeState, audits, store }
}

test('GET runtime-target returns cloud unsupported, own options, canEdit, and hides other accounts', async () => {
  const { app } = createHarness()
  const memberResponse = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    headers: authHeaders('user-member'),
  })
  assert.equal(memberResponse.status, 200)
  const memberBody = await memberResponse.json() as { target: unknown; canEdit: boolean; options: unknown[] }
  assert.equal(memberBody.target, null)
  assert.equal(memberBody.canEdit, false)
  assert.equal(memberBody.options.length, 1)

  const response = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    headers: authHeaders('user-a'),
  })
  assert.equal(response.status, 200)
  const body = await response.json() as {
    target: unknown
    canEdit: boolean
    cloud: { state: string; reason?: string }
    options: Array<{ target: { kind: string; computerId?: string }; state: string; selectable: boolean }>
  }
  assert.equal(body.target, null)
  assert.equal(body.canEdit, true)
  assert.equal(body.cloud.state, 'unsupported')
  assert.equal(body.cloud.reason, 'pending_support')
  const cloudOption = body.options.find((item) => item.target.kind === 'cloud-headless')
  assert.equal(cloudOption?.state, 'unsupported')
  assert.equal(cloudOption?.selectable, false)
  const computerIds = body.options
    .filter((item) => item.target.kind === 'computer')
    .map((item) => item.target.computerId)
  assert.deepEqual(computerIds.sort(), ['computer-a', 'computer-off'])
  assert.equal(body.options.some((item) => item.target.computerId === 'computer-b'), false)
})

test('GET runtime-target rejects non-members and unknown organizations', async () => {
  const { app } = createHarness()
  const forbidden = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    headers: authHeaders('outsider'),
  })
  assert.equal(forbidden.status, 403)
  const missing = await app.request('/api/collab/workspaces/ws-missing/runtime-target', {
    headers: authHeaders('user-a'),
  })
  assert.equal(missing.status, 404)
})

test('PUT runtime-target enforces admin, validates cloud/ownership/approval, writes audit', async () => {
  const { app, audits } = createHarness({
    computers: [
      computer({ id: 'computer-a', ownerUserId: 'user-a', name: 'MacBook A' }),
      computer({ id: 'computer-off', ownerUserId: 'user-a', name: 'Offline A' }),
      computer({ id: 'computer-pending', ownerUserId: 'user-a', approvalStatus: 'pending_approval' }),
      computer({ id: 'computer-b', ownerUserId: 'user-b' }),
    ],
    executors: [
      executor({ executorId: 'computer-a', ownerUserId: 'user-a' }),
      executor({ executorId: 'computer-off', ownerUserId: 'user-a', status: 'offline' }),
      executor({ executorId: 'computer-pending', ownerUserId: 'user-a', status: 'offline' }),
      executor({ executorId: 'computer-b', ownerUserId: 'user-b' }),
      executor({ executorId: 'exec-shared', ownerUserId: 'user-b', visibility: 'team', name: 'Shared' }),
    ],
  })

  const memberPut = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-member'),
    body: JSON.stringify({ target: { kind: 'computer', computerId: 'computer-a' } }),
  })
  assert.equal(memberPut.status, 403)
  assert.equal(audits.length, 0)

  const cloudPut = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'cloud-headless' } }),
  })
  assert.equal(cloudPut.status, 409)
  const cloudBody = await cloudPut.json() as { code: string }
  assert.equal(cloudBody.code, 'runtime_target_unsupported')
  assert.equal(audits.at(-1)?.eventType, 'workspace.runtime_target.update_rejected')

  const otherAccount = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId: 'computer-b' } }),
  })
  assert.ok(otherAccount.status === 403 || otherAccount.status === 404)

  const pending = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId: 'computer-pending' } }),
  })
  assert.equal(pending.status, 403)

  const offlineSave = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId: 'computer-off' } }),
  })
  assert.equal(offlineSave.status, 200)
  const offlineBody = await offlineSave.json() as { target: unknown; canEdit: boolean }
  assert.deepEqual(offlineBody.target, { kind: 'computer', computerId: 'computer-off' })
  assert.equal(offlineBody.canEdit, true)
  const savedAudit = audits.at(-1)
  assert.equal(savedAudit?.eventType, 'workspace.runtime_target.updated')
  assert.deepEqual(savedAudit?.payload?.after, { kind: 'computer', computerId: 'computer-off' })

  const visibleShared = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'executor', executorId: 'exec-shared' } }),
  })
  assert.equal(visibleShared.status, 200)

  const cleared = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: null }),
  })
  assert.equal(cleared.status, 200)
  const clearedBody = await cleared.json() as { target: unknown; options: Array<{ isCurrent?: boolean }> }
  assert.equal(clearedBody.target, null)
  assert.equal(clearedBody.options.some((item) => item.isCurrent), false)

  const invalidPayload = await app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer' } }),
  })
  assert.equal(invalidPayload.status, 400)
})

test('service resolveForDispatch priority, no silent reassignment, and NULL legacy compatibility', async () => {
  const harness = createHarness({
    computers: [
      computer({ id: 'computer-a', ownerUserId: 'user-a', name: 'MacBook A' }),
      computer({ id: 'computer-off', ownerUserId: 'user-a', name: 'Offline A' }),
    ],
    executors: [
      executor({ executorId: 'computer-a', ownerUserId: 'user-a' }),
      executor({ executorId: 'computer-off', ownerUserId: 'user-a', status: 'offline' }),
      executor({ executorId: 'exec-1', ownerUserId: 'user-a', name: 'First online executor' }),
    ],
  })
  const service = harness.service

  const legacyNull = await service.resolveForDispatch({ actorUserId: 'user-a', workspaceId: 'ws-1' })
  assert.equal(legacyNull.ok, true)
  assert.equal(legacyNull.ok && legacyNull.source, 'first-online-local-computer')

  await harness.store.write({
    workspaceId: 'ws-1',
    target: { kind: 'computer', computerId: 'computer-a' },
    updatedByUserId: 'user-a',
    updatedAt: NOW,
  })
  const orgDefault = await service.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    userDefaultExecutorId: 'exec-1',
  })
  assert.equal(orgDefault.ok && orgDefault.source, 'org-default')
  assert.equal(orgDefault.ok && orgDefault.executorNodeId, 'computer-a')

  const explicitWins = await service.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    explicitTarget: { kind: 'executor', executorId: 'exec-1' },
  })
  assert.equal(explicitWins.ok && explicitWins.source, 'explicit')

  const fixedWins = await service.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    botDefault: null,
    sessionExecutorNodeId: 'exec-1',
  })
  assert.equal(fixedWins.ok && fixedWins.source, 'workspace-session')

  const botWins = await service.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    botDefault: { target: { kind: 'executor', executorId: 'exec-1' }, source: 'bot-policy' },
    sessionExecutorNodeId: 'computer-a',
  })
  assert.equal(botWins.ok && botWins.source, 'bot-policy')

  await harness.store.write({
    workspaceId: 'ws-1',
    target: { kind: 'computer', computerId: 'computer-off' },
    updatedByUserId: 'user-a',
    updatedAt: NOW,
  })
  const offlineDefault = await service.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    userDefaultExecutorId: 'exec-1',
  })
  assert.equal(offlineDefault.ok, false)
  assert.equal(!offlineDefault.ok && offlineDefault.code, 'default_computer_offline')

  await harness.store.write({
    workspaceId: 'ws-1',
    target: { kind: 'cloud-headless' },
    updatedByUserId: 'user-a',
    updatedAt: NOW,
  })
  const cloudRejected = await service.resolveForDispatch({ actorUserId: 'user-a', workspaceId: 'ws-1' })
  assert.equal(cloudRejected.ok, false)
  assert.equal(!cloudRejected.ok && cloudRejected.code, 'runtime_target_unsupported')

  const noTargetsHarness = createHarness({ computers: [], executors: [] })
  const noTarget = await noTargetsHarness.service.resolveForDispatch({ actorUserId: 'user-a', workspaceId: 'ws-1' })
  assert.equal(noTarget.ok, false)
  assert.equal(!noTarget.ok && noTarget.code, 'no_runtime_target')
})
