// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Bot placement service harness with in-memory audit store plus entry-level resolution helpers.
// [OUTPUT]: Verifies A3 attribution (botId/target/node/source + audit event + metadata snapshot) across main chat/channel/workspace/task/event/cron.
// [POS]: Focused A3 entry-attribution regression tests.
import assert from 'node:assert/strict'
import test from 'node:test'

import { readCustomAgentConfig, writeCustomAgentConfig } from '@shared/custom-agent'
import type { BotPlacementSnapshot, BotTarget } from '@shared/bot-placement'
import type { AgentRecord, AppState, BotComputerPermissions, ComputerApprovalRequestRecord, ExecutorDescriptor, MainChatSession, Task, WorkspaceSession } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import { createInMemoryBotAttributionStore } from '../storage/postgres/bot-attribution-memory.test-helper'
import type { BotRuntimePolicyRecord, BotRuntimePolicyStore } from '../storage/postgres/bot-policy-store'
import { resolveTaskAgentExecutorNodeId } from '../routes/task-interaction-routes'
import { resolveMainChatExecutor } from '../routes/project-main-chat'
import { ensureAgentChannelSession } from './agent-channel-session-service'
import { resolveAgentDispatchReadiness, resolveAgentEventExecutor } from './agent-event-runtime'
import { createBotAttributionService } from './bot-attribution-service'
import { createBotPlacementService, type BotPlacementCloudAdapter } from './bot-placement-service'
import { withMainChatSessionPlacement, withTaskPlacement, withWorkspaceSessionPlacement } from './bot-session-attribution'
import { resolveWorkspaceChatBotExecutor } from './task-chat-dispatch/workspace-executor'

const NOW = '2026-12-28T00:00:00.000Z'

const permissions: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const minimalState = {
  config: { workspaceExecutionDefaults: {} },
  projects: [],
  tasks: [],
  workspaces: [],
  workspaceSessions: [],
  mainChatSessions: [],
} as unknown as AppState

const createAgent = (defaultExecutorId = ''): AgentRecord => ({
  id: 'bot-a',
  name: '狸猫',
  type: 'custom',
  status: 'offline',
  endpoint: null,
  config: writeCustomAgentConfig({}, { role: 'Coordinator', defaultExecutorId }),
  ownerUserId: 'user-a',
  createdAt: NOW,
  updatedAt: NOW,
  lastHeartbeatAt: null,
  workDir: '',
  workDirStatus: 'missing',
})

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'exec-1',
  machineId: 'machine-1',
  machineName: 'office-worker',
  name: 'Office worker',
  ownerUserId: 'user-a',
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

type HarnessOptions = {
  policy?: { defaultTarget: BotTarget; allowAgentChoice?: boolean }
  binding?: { computerId: string; online?: boolean }
  defaultExecutorId?: string
  includeLocalExecutor?: boolean
}

const createHarness = async (options: HarnessOptions = {}) => {
  const agent = createAgent(options.defaultExecutorId ?? '')
  const agents = new Map([[agent.id, agent]])
  const executors = new Map<string, ExecutorDescriptor>(
    options.includeLocalExecutor === false ? [] : [['exec-1', createExecutor()]],
  )
  const { store: computerStore } = createInMemoryComputerStore()
  const policyRows = new Map<string, BotRuntimePolicyRecord>()
  if (options.policy) {
    policyRows.set(agent.id, {
      botId: agent.id,
      ownerUserId: 'user-a',
      defaultTarget: options.policy.defaultTarget,
      allowAgentChoice: options.policy.allowAgentChoice === true,
      createdAt: NOW,
      updatedAt: NOW,
    })
  }
  if (options.binding) {
    const { computerId, online = true } = options.binding
    executors.set(computerId, createExecutor({
      executorId: computerId,
      machineId: `machine-${computerId}`,
      machineName: computerId,
      name: 'Studio Mac',
      status: online ? 'online' : 'offline',
    }))
    await computerStore.createOrUpdateComputer({
      id: computerId,
      ownerUserId: 'user-a',
      name: 'Studio Mac',
      platform: 'macos',
      approvalStatus: 'approved',
      approvalAttempts: 0,
      accessPolicy: { allowRemoteDesktop: true, allowAgentControl: true },
      leaseEpoch: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })
    await computerStore.createBotBinding({
      id: `binding-${agent.id}-${computerId}`,
      computerId,
      agentId: agent.id,
      ownerUserId: 'user-a',
      status: 'active',
      permissions,
      createdByUserId: 'user-a',
      createdAt: NOW,
      updatedAt: NOW,
    })
  }
  const cloud: BotPlacementCloudAdapter = {
    isAvailable: () => true,
    async ensureHeadless() {
      const existing = executors.get('cloud-exec-1') ?? createExecutor({
        executorId: 'cloud-exec-1',
        machineId: 'managed-cloud:user:user-a',
        machineName: 'Hosted Cloud',
        name: 'Hosted Cloud',
        executorSource: 'managed-cloud',
        managedBy: 'wemux',
        status: 'online',
      })
      executors.set('cloud-exec-1', existing)
      return { ok: true, executorId: 'cloud-exec-1', displayName: 'Hosted Cloud', executor: existing }
    },
    async startManagedExecutor({ executorId }) {
      const existing = executors.get(executorId)
      if (existing) executors.set(executorId, { ...existing, status: 'online' })
      return { ok: true, executorId, ...(executors.get(executorId) ? { executor: executors.get(executorId) } : {}) }
    },
  }
  const policyStore: BotRuntimePolicyStore = {
    async getPolicy(botId) {
      const row = policyRows.get(botId)
      return row ? clone(row) : null
    },
    async upsertPolicy(record) {
      policyRows.set(record.botId, clone(record))
      return clone(record)
    },
    async deletePolicy(botId) {
      policyRows.delete(botId)
    },
  }
  const memory = createInMemoryBotAttributionStore()
  const attributionService = createBotAttributionService({ store: memory.store, now: () => NOW })
  const placementService = createBotPlacementService({
    policyStore,
    agents: { getAgent: (agentId) => agents.get(agentId) ?? null },
    computerStore,
    executors: {
      getExecutor: (executorId) => executors.get(executorId) ?? null,
      listVisibleExecutors: (userId) => [...executors.values()].filter((executor) => (
        executor.ownerUserId === userId || executor.visibility === 'team'
      )),
    },
    cloud,
    attribution: attributionService,
    loadAppState: () => minimalState,
    now: () => NOW,
  })
  return { agent, placementService, attributionService, memory, executors }
}

const latestAudit = (harness: Awaited<ReturnType<typeof createHarness>>) => {
  const record = harness.memory.state.auditLogs[0]
  assert.ok(record, 'expected a placement audit event')
  return record
}

const assertSnapshot = (snapshot: BotPlacementSnapshot | undefined, expected: {
  botId?: string
  entry: string
  source: string
  target: BotTarget
  executorId: string
}) => {
  assert.ok(snapshot, 'expected placement snapshot')
  assert.equal(snapshot.botId, expected.botId ?? 'bot-a')
  assert.equal(snapshot.entry, expected.entry)
  assert.equal(snapshot.source, expected.source)
  assert.deepEqual(snapshot.target, expected.target)
  assert.equal(snapshot.resolvedNode.nodeId, expected.executorId)
}

type EntryName = 'main-chat' | 'channel' | 'workspace' | 'task' | 'agent-event' | 'cron'

const runEntry = async (
  harness: Awaited<ReturnType<typeof createHarness>>,
  entry: EntryName,
  explicitExecutorId?: string,
): Promise<{ snapshot?: BotPlacementSnapshot; executorId?: string }> => {
  if (entry === 'main-chat') {
    const session = {
      id: 'session-main',
      title: 'Main',
      customAgentId: 'bot-a',
      ownerUserId: 'user-a',
      messages: [],
      createdAt: NOW,
      updatedAt: NOW,
    } as MainChatSession
    const result = await resolveMainChatExecutor('user-a', session, explicitExecutorId, {
      placementService: harness.placementService,
      resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
      loadState: () => minimalState,
      visibleExecutors: [],
    })
    if (!result.ok) throw new Error(result.message)
    const placementSnapshot = result.placementSnapshot
    assert.ok(placementSnapshot)
    const persisted = withMainChatSessionPlacement(session, placementSnapshot)
    assert.equal(persisted.placement?.resolvedNode.nodeId, placementSnapshot.resolvedNode.nodeId)
    assert.equal(persisted.botId, 'bot-a')
    return { snapshot: placementSnapshot, executorId: result.executorId }
  }
  if (entry === 'channel') {
    const state = { mainChatSessions: [], selectedMainChatSessionId: '' } as unknown as AppState
    const created = await ensureAgentChannelSession({
      state,
      agentId: 'bot-a',
      ownerUserId: 'user-a',
      title: 'Telegram',
      sourceChannel: 'telegram',
      externalConversationId: 'telegram:1',
    }, { placementService: harness.placementService })
    if (!created.placement.ok) throw new Error(created.placement.message)
    assert.equal(created.session.placement?.source, created.placement.snapshot.source)
    assert.equal(created.session.ownerUserId, 'user-a')
    assert.equal(created.session.botId, 'bot-a')
    return { snapshot: created.placement.snapshot, executorId: created.executorId }
  }
  if (entry === 'workspace') {
    const result = await resolveWorkspaceChatBotExecutor({
      ownerUserId: 'user-a',
      botId: 'bot-a',
      requestedExecutorId: explicitExecutorId,
      workspaceId: 'ws-1',
      workspaceSessionId: 'ws-session-1',
      taskId: 'task-1',
      state: minimalState,
    }, harness.placementService)
    if (!result.ok) throw new Error(result.message)
    const persisted = withWorkspaceSessionPlacement({ id: 'ws-session-1', customAgentId: 'bot-a' } as WorkspaceSession, result.snapshot)
    assert.equal(persisted.placement?.resolvedNode.nodeId, result.snapshot.resolvedNode.nodeId)
    return { snapshot: result.snapshot, executorId: result.executorId }
  }
  if (entry === 'task') {
    const executorId = await resolveTaskAgentExecutorNodeId({
      state: minimalState,
      userId: 'user-a',
      botId: 'bot-a',
      workspaceId: 'ws-1',
      executorNodeId: explicitExecutorId,
    }, harness.placementService)
    const audit = latestAudit(harness)
    assert.equal(audit.eventType, 'bot.placement.resolved')
    const snapshot = audit.placement
    assert.ok(snapshot)
    const persisted = withTaskPlacement({ id: 'task-1', title: 'Task' } as Task, snapshot, 'bot-a')
    assert.equal(persisted.botId, 'bot-a')
    assert.equal(persisted.placement?.resolvedNode.nodeId, snapshot.resolvedNode.nodeId)
    return { snapshot, executorId }
  }
  const workItemKind = entry === 'cron' ? 'cron' : 'inbox-event'
  const result = await resolveAgentEventExecutor({
    userId: 'user-a',
    agentId: 'bot-a',
    workspaceId: 'ws-1',
    workItemKind,
    sessionExecutorNodeId: explicitExecutorId,
  }, { placementService: harness.placementService, state: minimalState })
  if (!result.ok) throw new Error(result.message)
  return { snapshot: result.snapshot, executorId: result.executorId }
}

test('A3 each work-item entry records botId/node/target/source snapshot and placement audit event (system-default cloud)', async () => {
  const entries: Array<{ entry: EntryName; expectedSource: string }> = [
    { entry: 'main-chat', expectedSource: 'system-default' },
    { entry: 'channel', expectedSource: 'system-default' },
    { entry: 'workspace', expectedSource: 'system-default' },
    { entry: 'task', expectedSource: 'system-default' },
    { entry: 'agent-event', expectedSource: 'system-default' },
    { entry: 'cron', expectedSource: 'system-default' },
  ]
  for (const { entry, expectedSource } of entries) {
    const harness = await createHarness({ includeLocalExecutor: false })
    const before = harness.memory.state.auditLogs.length
    const result = await runEntry(harness, entry)
    assert.equal(harness.memory.state.auditLogs.length, before + 1, `${entry} audit count`)
    assertSnapshot(result.snapshot, {
      entry,
      source: expectedSource,
      target: { kind: 'cloud-headless' },
      executorId: 'cloud-exec-1',
    })
    const audit = latestAudit(harness)
    assert.equal(audit.eventType, 'bot.placement.resolved')
    assert.equal(audit.botId, 'bot-a')
    assert.equal(audit.ownerUserId, 'user-a')
    assert.equal(audit.placement?.entry, entry)
    assert.equal(audit.placement?.source, expectedSource)
    assert.deepEqual(audit.placement?.target, { kind: 'cloud-headless' })
    assert.equal((audit.payload as Record<string, unknown>).entry, entry)
    assert.equal((audit.payload as Record<string, unknown>).workItemKind !== undefined, true)
  }
})

test('A3 entry attribution distinguishes policy, binding, session and explicit-user sources', async () => {
  // policy -> bot-default
  const policyHarness = await createHarness({ policy: { defaultTarget: { kind: 'executor', executorId: 'exec-1' } } })
  const policyResult = await runEntry(policyHarness, 'main-chat')
  assertSnapshot(policyResult.snapshot, {
    entry: 'main-chat',
    source: 'bot-default',
    target: { kind: 'executor', executorId: 'exec-1' },
    executorId: 'exec-1',
  })

  // binding -> binding-compat with computer node
  const boundHarness = await createHarness({ binding: { computerId: 'computer-1' } })
  const boundResult = await runEntry(boundHarness, 'channel')
  assertSnapshot(boundResult.snapshot, {
    entry: 'channel',
    source: 'binding-compat',
    target: { kind: 'computer', computerId: 'computer-1' },
    executorId: 'computer-1',
  })
  assert.equal(latestAudit(boundHarness).placement?.resolvedNode.kind, 'computer')

  // explicit-user override (main chat preferred local executor)
  const explicitHarness = await createHarness()
  const explicitResult = await runEntry(explicitHarness, 'main-chat', 'exec-1')
  assertSnapshot(explicitResult.snapshot, {
    entry: 'main-chat',
    source: 'explicit-user',
    target: { kind: 'executor', executorId: 'exec-1' },
    executorId: 'exec-1',
  })

  // session affinity (workspace / event)
  const sessionHarness = await createHarness()
  const workspaceResult = await runEntry(sessionHarness, 'workspace', 'exec-1')
  assertSnapshot(workspaceResult.snapshot, {
    entry: 'workspace',
    source: 'session',
    target: { kind: 'executor', executorId: 'exec-1' },
    executorId: 'exec-1',
  })
  const eventHarness = await createHarness()
  const eventResult = await runEntry(eventHarness, 'agent-event', 'exec-1')
  assertSnapshot(eventResult.snapshot, {
    entry: 'agent-event',
    source: 'session',
    target: { kind: 'executor', executorId: 'exec-1' },
    executorId: 'exec-1',
  })
})

test('A3 placement denial writes a denied audit event with botId/owner/error code and no fallback', async () => {
  const harness = await createHarness({ binding: { computerId: 'computer-offline', online: false } })
  const session = {
    id: 'session-offline',
    title: 'Offline',
    customAgentId: 'bot-a',
    ownerUserId: 'user-a',
    messages: [],
    createdAt: NOW,
    updatedAt: NOW,
  } as MainChatSession
  const result = await resolveMainChatExecutor('user-a', session, undefined, {
    placementService: harness.placementService,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.code, 'computer_offline')
  const audit = latestAudit(harness)
  assert.equal(audit.eventType, 'bot.placement.denied')
  assert.equal(audit.botId, 'bot-a')
  assert.equal(audit.ownerUserId, 'user-a')
  assert.equal(audit.placement, undefined)
  assert.equal((audit.payload as Record<string, unknown>).errorCode, 'computer_offline')
  assert.equal(harness.executors.has('cloud-exec-1'), false)
})

test('A3 approvals projection surfaces persistent pending and resolved computer approvals through the A4 source', async () => {
  const memory = createInMemoryBotAttributionStore()
  const approvals: ComputerApprovalRequestRecord[] = [
    {
      approvalId: 'a4-pending',
      interactionId: 'interaction-pending',
      computerId: 'computer-1',
      ownerUserId: 'user-a',
      botId: 'bot-a',
      sessionId: 'session-1',
      tool: 'computer.launch_app',
      title: 'Pending launch',
      reason: 'launch_app_requires_approval',
      argsSummary: { app: 'Safari' },
      status: 'pending',
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      expiresAt: '2026-12-28T00:02:00.000Z',
    },
    {
      approvalId: 'a4-approved',
      interactionId: 'interaction-approved',
      computerId: 'computer-1',
      ownerUserId: 'user-a',
      botId: 'bot-a',
      tool: 'computer.type',
      title: 'Resolved type',
      reason: 'secret_text_requires_approval',
      argsSummary: { length: 7, secret: true },
      status: 'approved',
      resolvedBy: 'user-a',
      resolvedAt: '2026-12-28T00:00:10.000Z',
      createdAt: '2026-12-27T23:59:00.000Z',
      updatedAt: '2026-12-28T00:00:10.000Z',
      expiresAt: '2026-12-28T00:01:00.000Z',
    },
    {
      approvalId: 'a4-expired',
      interactionId: 'interaction-expired',
      computerId: 'computer-1',
      ownerUserId: 'user-b',
      botId: 'bot-a',
      tool: 'computer.launch_app',
      title: 'Foreign approval',
      reason: 'launch_app_requires_approval',
      argsSummary: { app: 'Safari' },
      status: 'expired',
      createdAt: '2026-12-27T23:58:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      expiresAt: '2026-12-28T00:00:00.000Z',
    },
  ]
  const attributionService = createBotAttributionService({
    store: memory.store,
    approvals: {
      listApprovalsForBotOwner: async (ownerUserId, botId) => approvals.filter((approval) => (
        approval.ownerUserId === ownerUserId && approval.botId === botId
      )),
      listPendingForBotOwner: async () => ({ approvals: [] }),
    },
    sources: {
      listMainChatSessions: () => [],
      listWorkspaceSessions: () => [],
      listTasks: () => [],
      listAgentTasks: () => [],
      listUsageEvents: () => [],
      listApprovalRequests: () => [],
      listComputerAudits: () => [],
    },
    now: () => NOW,
  })
  const page = await attributionService.listApprovals('user-a', 'bot-a', { limit: 100 })
  assert.deepEqual(page.items.map((item) => [item.id, item.status]).sort(), [
    ['a4-approved', 'approved'],
    ['a4-pending', 'pending'],
  ])
  const approved = page.items.find((item) => item.id === 'a4-approved')
  assert.equal(approved?.kind, 'computer-approval')
  assert.equal(approved?.updatedAt, '2026-12-28T00:00:10.000Z')
  assert.equal(approved?.detail?.resolvedBy, 'user-a')
  assert.equal(approved?.detail?.resolvedAt, '2026-12-28T00:00:10.000Z')
  const filtered = await attributionService.listApprovals('user-a', 'bot-a', { status: 'approved' })
  assert.deepEqual(filtered.items.map((item) => item.id), ['a4-approved'])
  const foreign = await attributionService.listApprovals('user-b', 'bot-a', { limit: 100 })
  assert.deepEqual(foreign.items.map((item) => item.id), ['a4-expired'])
})

test('A3 resolveAgentDispatchReadiness returns placement snapshot and writes entry audit for agent events', async () => {
  const harness = await createHarness({ includeLocalExecutor: false })
  const ready = await resolveAgentDispatchReadiness('bot-a', 'user-a', 'ws-1', {
    getAgent: () => harness.agent,
    placementService: harness.placementService,
    state: minimalState,
  })
  assert.equal(ready.ok, true)
  if (!ready.ok) return
  assert.equal(ready.executorId, 'cloud-exec-1')
  assert.equal(ready.placementSnapshot?.botId, 'bot-a')
  assert.equal(ready.placementSnapshot?.entry, 'agent-event')
  const audit = latestAudit(harness)
  assert.equal(audit.eventType, 'bot.placement.resolved')
  assert.equal((audit.payload as Record<string, unknown>).entry, 'agent-event')
})
