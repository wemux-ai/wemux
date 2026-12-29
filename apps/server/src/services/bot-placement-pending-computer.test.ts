import assert from 'node:assert/strict'
import test from 'node:test'

import { readCustomAgentConfig, writeCustomAgentConfig } from '@shared/custom-agent'
import { resolveBotPlacement, type BotPlacementNode } from '@shared/bot-placement'
import { RUNTIME_TARGET_CLOUD_UNSUPPORTED, resolveRuntimeTarget } from '@shared/runtime-placement'
import type { AgentRecord, AppState, BotComputerPermissions, ExecutorDescriptor, MainChatSession } from '@shared/types'
import { resolveMainChatExecutor } from '../routes/project-main-chat'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { BotRuntimePolicyRecord, BotRuntimePolicyStore } from '../storage/postgres/bot-policy-store'
import { createBotPlacementService, type BotPlacementCloudAdapter } from './bot-placement-service'
import {
  buildBotPlacementNodes,
  buildRuntimeTargetOptions,
  loadPlacementCandidateSet,
} from './placement-candidate-service'

const NOW = '2026-12-29T00:00:00.000Z'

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

const buildAgent = (defaultExecutorId = ''): AgentRecord => ({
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

const buildExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'mac-1',
  machineId: 'machine-mac-1',
  machineName: 'mac-1',
  name: 'Kyro Mac Worker',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  executorSource: 'customer-worker',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution', 'git'],
  labels: [],
  createdAt: NOW,
  lastSeenAt: NOW,
  ...overrides,
})

type HarnessOptions = {
  agentDefaultExecutorId?: string
  computerApproval?: 'pending_approval' | 'approved' | 'revoked' | 'rejected'
  allowAgentControl?: boolean
  computerId?: string
  executorOverrides?: Partial<ExecutorDescriptor>
  includeExecutor?: boolean
  extraExecutors?: ExecutorDescriptor[]
  cloudAvailable?: boolean
}

const createHarness = async (options: HarnessOptions = {}) => {
  const { store: computerStore } = createInMemoryComputerStore()
  const computerId = options.computerId ?? 'mac-1'
  const agent = buildAgent(options.agentDefaultExecutorId ?? '')
  const agents = new Map([[agent.id, agent]])
  const executors = new Map<string, ExecutorDescriptor>()

  if (options.includeExecutor !== false) {
    executors.set(computerId, buildExecutor({
      executorId: computerId,
      machineId: `machine-${computerId}`,
      machineName: computerId,
      ...options.executorOverrides,
    }))
  }
  for (const executor of options.extraExecutors ?? []) {
    executors.set(executor.executorId, executor)
  }

  await computerStore.createOrUpdateComputer({
    id: computerId,
    ownerUserId: 'user-a',
    name: 'Kyro Mac',
    platform: 'macos',
    approvalStatus: options.computerApproval ?? 'pending_approval',
    approvalAttempts: 0,
    accessPolicy: {
      allowRemoteDesktop: true,
      allowAgentControl: options.allowAgentControl ?? false,
    },
    leaseEpoch: 0,
    createdAt: NOW,
    updatedAt: NOW,
  })

  const policyRows = new Map<string, BotRuntimePolicyRecord>()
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

  const cloudCalls = { ensureHeadless: 0, startManagedExecutor: 0 }
  const cloudAvailable = options.cloudAvailable ?? false
  const cloud: BotPlacementCloudAdapter = {
    isAvailable: () => cloudAvailable,
    async ensureHeadless() {
      cloudCalls.ensureHeadless += 1
      if (!cloudAvailable) {
        return { ok: false, code: 'cloud_provider_disabled', message: '官方云节点暂不可用。' }
      }
      const executor = buildExecutor({
        executorId: 'cloud-exec-1',
        machineId: 'managed-cloud:user-a',
        machineName: 'BoxLite',
        name: 'BoxLite',
        executorSource: 'managed-cloud',
        managedBy: 'wemux',
      })
      executors.set(executor.executorId, executor)
      return { ok: true, executorId: executor.executorId, displayName: 'BoxLite', executor }
    },
    async startManagedExecutor({ executorId }) {
      cloudCalls.startManagedExecutor += 1
      return { ok: false, code: 'cloud_start_failed', message: 'cloud start failed' }
    },
  }

  const listVisibleExecutors = (userId: string) => [...executors.values()].filter((executor) => (
    executor.ownerUserId === userId || executor.visibility === 'team'
  ))

  const service = createBotPlacementService({
    policyStore,
    agents: { getAgent: (agentId) => agents.get(agentId) ?? null },
    computerStore,
    executors: {
      getExecutor: (executorId) => executors.get(executorId) ?? null,
      listVisibleExecutors,
    },
    cloud,
    loadAppState: () => minimalState,
    attribution: {
      async recordPlacementResolved() {},
      async recordPlacementDenied() {},
    },
    now: () => NOW,
  })

  const candidateSources = {
    listComputersByOwner: (ownerUserId: string) => computerStore.listComputersByOwner(ownerUserId),
    listVisibleExecutors,
    getExecutor: (executorId: string) => executors.get(executorId) ?? null,
  }

  return {
    agent,
    computerId,
    executors,
    computerStore,
    service,
    cloudCalls,
    candidateSources,
    listVisibleExecutors,
  }
}

const chatSession = (overrides: Partial<MainChatSession> = {}): MainChatSession => ({
  id: 'session-regression',
  title: 'Mac chat',
  customAgentId: 'bot-a',
  executorId: undefined,
  messages: [],
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
} as MainChatSession)

test('pending computer with same-ID online worker keeps both projections and offers the worker as selectable', async () => {
  const harness = await createHarness()
  const candidates = await loadPlacementCandidateSet('user-a', harness.candidateSources)
  const nodes = buildBotPlacementNodes(candidates)

  const computerNode = nodes.find((node) => node.nodeId === harness.computerId && node.kind === 'computer')
  const executorNode = nodes.find((node) => node.nodeId === harness.computerId && node.kind === 'executor')
  assert.equal(computerNode?.status, 'pending_approval')
  assert.equal(computerNode?.approvalStatus, 'pending_approval')
  assert.equal(computerNode?.allowAgentControl, false)
  assert.equal(executorNode?.status, 'online')
  assert.equal(executorNode?.ownerUserId, 'user-a')

  const options = buildRuntimeTargetOptions({
    candidates,
    actorUserId: 'user-a',
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    currentTarget: null,
    thisComputerId: harness.computerId,
  })
  const computerOption = options.find((option) => option.target.kind === 'computer' && option.target.computerId === harness.computerId)
  const executorOption = options.find((option) => option.target.kind === 'executor' && option.target.executorId === harness.computerId)
  assert.equal(computerOption?.state, 'pending_approval')
  assert.equal(computerOption?.selectable, false)
  assert.equal(executorOption?.state, 'available')
  assert.equal(executorOption?.selectable, true)
})

test('runtime dispatch prefers the online same-ID executor while explicit pending computer stays rejected', async () => {
  const harness = await createHarness()
  const candidates = await loadPlacementCandidateSet('user-a', harness.candidateSources)
  const options = buildRuntimeTargetOptions({
    candidates,
    actorUserId: 'user-a',
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    currentTarget: null,
  })

  const ordinary = resolveRuntimeTarget({
    actorUserId: 'user-a',
    onlineLocalPreferenceExecutorId: harness.computerId,
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(ordinary.ok, true)
  if (ordinary.ok) {
    assert.deepEqual(ordinary.target, { kind: 'executor', executorId: harness.computerId })
    assert.equal(ordinary.executorNodeId, harness.computerId)
  }

  const session = resolveRuntimeTarget({
    actorUserId: 'user-a',
    sessionExecutorNodeId: harness.computerId,
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(session.ok, true)
  if (session.ok) {
    assert.deepEqual(session.target, { kind: 'executor', executorId: harness.computerId })
    assert.equal(session.source, 'workspace-session')
  }

  const explicitComputer = resolveRuntimeTarget({
    actorUserId: 'user-a',
    explicitTarget: { kind: 'computer', computerId: harness.computerId },
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(explicitComputer.ok, false)
  if (!explicitComputer.ok) assert.equal(explicitComputer.code, 'node_not_approved')

  const computerOnlyCandidates = {
    ...candidates,
    visibleExecutors: [],
    executorByComputerId: new Map([[harness.computerId, null]]),
  }
  const computerOnlyOptions = buildRuntimeTargetOptions({
    candidates: computerOnlyCandidates,
    actorUserId: 'user-a',
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    currentTarget: null,
  })
  const noWorkerFallback = resolveRuntimeTarget({
    actorUserId: 'user-a',
    onlineLocalPreferenceExecutorId: harness.computerId,
    options: computerOnlyOptions,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(noWorkerFallback.ok, false)
  if (!noWorkerFallback.ok) assert.equal(noWorkerFallback.code, 'node_not_approved')
})

test('old automatic local binding runs ordinary chat-turn on the online same-ID worker without touching cloud', async () => {
  const harness = await createHarness({ agentDefaultExecutorId: 'mac-1' })
  const placement = await harness.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(placement.ok, true)
  if (placement.ok) {
    assert.deepEqual(placement.decision.target, { kind: 'executor', executorId: 'mac-1' })
    assert.equal(placement.decision.source, 'bot-default')
    assert.equal(placement.executorId, 'mac-1')
    assert.equal(placement.computerContext, undefined)
  }
  assert.equal(harness.cloudCalls.ensureHeadless, 0)
  assert.equal(harness.cloudCalls.startManagedExecutor, 0)

  const mainChat = await resolveMainChatExecutor('user-a', chatSession(), undefined, {
    placementService: harness.service,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  assert.equal(mainChat.ok, true)
  if (mainChat.ok) {
    assert.equal(mainChat.executorId, 'mac-1')
    assert.deepEqual(mainChat.placement?.target, { kind: 'executor', executorId: 'mac-1' })
    assert.equal(mainChat.computerContext, undefined)
  }

  const lockedSession = await resolveMainChatExecutor('user-a', chatSession({ executorId: 'mac-1' }), undefined, {
    placementService: harness.service,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  assert.equal(lockedSession.ok, true)
  if (lockedSession.ok) {
    assert.equal(lockedSession.executorId, 'mac-1')
    assert.deepEqual(lockedSession.placement?.target, { kind: 'executor', executorId: 'mac-1' })
  }

  const preferredLocal = await resolveMainChatExecutor('user-a', chatSession(), 'mac-1', {
    placementService: harness.service,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  assert.equal(preferredLocal.ok, true)
  if (preferredLocal.ok) {
    assert.equal(preferredLocal.executorId, 'mac-1')
    assert.deepEqual(preferredLocal.placement?.target, { kind: 'executor', executorId: 'mac-1' })
  }
})

test('ordinary task with no explicit target auto-prefers the current user online local worker', async () => {
  const harness = await createHarness()
  const placement = await harness.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(placement.ok, true)
  if (placement.ok) {
    assert.deepEqual(placement.decision.target, { kind: 'executor', executorId: 'mac-1' })
    assert.equal(placement.decision.source, 'system-default')
    assert.equal(placement.executorId, 'mac-1')
  }
  assert.equal(harness.cloudCalls.ensureHeadless, 0)
})

test('explicit computer target and host-capability work keep failing as pending approval', async () => {
  const harness = await createHarness({ agentDefaultExecutorId: 'mac-1' })
  const explicitComputer = await harness.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    explicitRequest: { kind: 'computer', computerId: 'mac-1' },
    state: minimalState,
  })
  assert.equal(explicitComputer.ok, false)
  if (!explicitComputer.ok) assert.equal(explicitComputer.code, 'node_not_approved')

  const hostCapability = await harness.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    requirements: { computer: true },
    state: minimalState,
  })
  assert.equal(hostCapability.ok, false)
  if (!hostCapability.ok) assert.equal(hostCapability.code, 'node_not_approved')

  const candidates: BotPlacementNode[] = [
    {
      nodeId: 'mac-1',
      kind: 'computer',
      ownerUserId: 'user-a',
      visibility: 'private',
      status: 'pending_approval',
      approvalStatus: 'pending_approval',
      allowAgentControl: false,
    },
    {
      nodeId: 'mac-1',
      kind: 'executor',
      ownerUserId: 'user-a',
      visibility: 'private',
      status: 'online',
      capabilities: ['code-execution', 'git'],
    },
  ]
  const pendingHost = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'computer', computerId: 'mac-1' },
    requirements: { computer: true },
    candidates,
  })
  assert.equal(pendingHost.ok, false)
  if (!pendingHost.ok) assert.equal(pendingHost.code, 'node_not_approved')

  const pendingLocked = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    sessionTarget: { kind: 'computer', computerId: 'mac-1' },
    sessionLocked: true,
    candidates,
  })
  assert.equal(pendingLocked.ok, false)
  if (!pendingLocked.ok) assert.equal(pendingLocked.code, 'node_not_approved')

  const revoked = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'computer', computerId: 'mac-1' },
    candidates: [{
      ...candidates[0]!,
      status: 'revoked',
      approvalStatus: 'revoked',
    }, candidates[1]!],
  })
  assert.equal(revoked.ok, false)
  if (!revoked.ok) assert.equal(revoked.code, 'node_revoked')

  assert.equal(harness.cloudCalls.ensureHeadless, 0)
  assert.equal(harness.cloudCalls.startManagedExecutor, 0)
})

test('forced binding, revoked computer, disabled worker, and offline worker fail closed without cloud fallback', async () => {
  const pendingBinding = await createHarness({ agentDefaultExecutorId: 'mac-1' })
  await pendingBinding.computerStore.createBotBinding({
    id: 'binding-pending',
    computerId: 'mac-1',
    agentId: 'bot-a',
    ownerUserId: 'user-a',
    status: 'active',
    permissions,
    createdByUserId: 'user-a',
    createdAt: NOW,
    updatedAt: NOW,
  })
  const forced = await pendingBinding.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(forced.ok, false)
  if (!forced.ok) assert.equal(forced.code, 'node_not_approved')

  const mismatch = await pendingBinding.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    explicitRequest: { kind: 'cloud-headless' },
    state: minimalState,
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.code, 'bot_computer_mismatch')
  assert.equal(pendingBinding.cloudCalls.ensureHeadless, 0)

  const revokedComputer = await createHarness({
    agentDefaultExecutorId: 'mac-1',
    computerApproval: 'revoked',
  })
  const revoked = await revokedComputer.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(revoked.ok, false)
  if (!revoked.ok) assert.equal(revoked.code, 'node_revoked')

  const disabledWorker = await createHarness({
    agentDefaultExecutorId: 'mac-1',
    executorOverrides: { status: 'disabled' },
  })
  const disabled = await disabledWorker.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.code, 'node_revoked')

  const offlineWorker = await createHarness({
    agentDefaultExecutorId: 'mac-1',
    executorOverrides: { status: 'offline' },
  })
  const offline = await offlineWorker.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(offline.ok, false)
  if (!offline.ok) assert.equal(offline.code, 'node_offline')

  assert.equal(revokedComputer.cloudCalls.ensureHeadless, 0)
  assert.equal(disabledWorker.cloudCalls.ensureHeadless, 0)
  assert.equal(offlineWorker.cloudCalls.ensureHeadless, 0)
})

test('auto-selection ignores paused, managed-cloud, and other users workers', async () => {
  const otherUserExecutor = buildExecutor({
    executorId: 'other-team-worker',
    ownerUserId: 'user-b',
    visibility: 'team',
    name: 'Other team worker',
  })
  const managedCloudExecutor = buildExecutor({
    executorId: 'managed-cloud-local',
    executorSource: 'managed-cloud',
    managedBy: 'wemux',
    name: 'BoxLite',
  })
  const pausedLocal = await createHarness({
    includeExecutor: false,
    extraExecutors: [
      otherUserExecutor,
      managedCloudExecutor,
      { ...buildExecutor({ executorId: 'paused-local' }), intakePaused: true } as ExecutorDescriptor,
    ],
  })
  const pausedResult = await pausedLocal.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(pausedResult.ok, false)
  if (!pausedResult.ok) assert.equal(pausedResult.code, 'cloud_provider_disabled')
  assert.equal(pausedLocal.cloudCalls.ensureHeadless, 1)

  // Another account's team-visible worker must never be auto-selected for this user.
  const crossUser = await createHarness({
    includeExecutor: false,
    extraExecutors: [otherUserExecutor],
    cloudAvailable: false,
  })
  const crossUserResult = await crossUser.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(crossUserResult.ok, false)
  if (!crossUserResult.ok) assert.equal(crossUserResult.code, 'cloud_provider_disabled')
  assert.equal(crossUser.cloudCalls.ensureHeadless, 1)
  assert.equal(crossUser.executors.get('other-team-worker')?.status, 'online')
})

test('explicit cross-user and unavailable executor requests fail with typed errors and no cloud fallback', async () => {
  const harness = await createHarness({
    includeExecutor: false,
    extraExecutors: [buildExecutor({
      executorId: 'other-private',
      ownerUserId: 'user-b',
      visibility: 'private',
    })],
  })
  const crossUser = await harness.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    explicitExecutorId: 'other-private',
    state: minimalState,
  })
  assert.equal(crossUser.ok, false)
  if (!crossUser.ok) assert.equal(crossUser.code, 'node_not_found')

  const offline = await createHarness({
    agentDefaultExecutorId: 'mac-1',
    executorOverrides: { status: 'offline' },
  })
  const offlineResult = await offline.service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workItemKind: 'chat-turn',
    state: minimalState,
  })
  assert.equal(offlineResult.ok, false)
  if (!offlineResult.ok) assert.equal(offlineResult.code, 'node_offline')

  assert.equal(harness.cloudCalls.ensureHeadless, 0)
  assert.equal(offline.cloudCalls.ensureHeadless, 0)
})
