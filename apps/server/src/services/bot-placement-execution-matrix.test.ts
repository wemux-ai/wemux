import assert from 'node:assert/strict'
import test from 'node:test'

import { readCustomAgentConfig, writeCustomAgentConfig } from '@shared/custom-agent'
import type { BotComputerBindingInput, BotPlacementPolicyInput, BotTarget } from '@shared/bot-placement'
import type { AgentRecord, AppState, BotComputerPermissions, ExecutorDescriptor, MainChatSession } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { BotRuntimePolicyRecord, BotRuntimePolicyStore } from '../storage/postgres/bot-policy-store'
import { resolveTaskAgentExecutorNodeId } from '../routes/task-interaction-routes'
import { resolveMainChatExecutor } from '../routes/project-main-chat'
import { resolveAgentChannelSessionPlacement } from './agent-channel-session-service'
import { resolveAgentDispatchReadiness, resolveAgentEventExecutor } from './agent-event-runtime'
import {
  createBotPlacementService,
  type BotPlacementCloudAdapter,
} from './bot-placement-service'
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

type MatrixCase = {
  name: string
  defaultExecutorId?: string
  policy?: BotPlacementPolicyInput
  binding?: { computerId: string; online?: boolean }
  explicitExecutorId?: string
  expected: {
    outcome: 'ok' | 'error'
    target?: BotTarget
    source?: string
    executorId?: string
    code?: string
    status?: number
    cloudEnsured?: boolean
  }
}

const CASES: MatrixCase[] = [
  {
    name: 'no policy -> first online local executor',
    expected: { outcome: 'ok', target: { kind: 'executor', executorId: 'exec-1' }, source: 'system-default', executorId: 'exec-1', cloudEnsured: false },
  },
  {
    name: 'policy cloud-headless',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: false },
    expected: { outcome: 'ok', target: { kind: 'cloud-headless' }, source: 'bot-default', executorId: 'cloud-exec-1', cloudEnsured: true },
  },
  {
    name: 'bound computer online',
    binding: { computerId: 'computer-1', online: true },
    expected: { outcome: 'ok', target: { kind: 'computer', computerId: 'computer-1' }, source: 'binding-compat', executorId: 'computer-1', cloudEnsured: false },
  },
  {
    name: 'bound computer offline fails closed without fallback',
    binding: { computerId: 'computer-1', online: false },
    expected: { outcome: 'error', code: 'computer_offline', status: 503, cloudEnsured: false },
  },
  {
    name: 'legacy defaultExecutorId explicit node',
    defaultExecutorId: 'exec-1',
    expected: { outcome: 'ok', target: { kind: 'executor', executorId: 'exec-1' }, source: 'bot-default', executorId: 'exec-1', cloudEnsured: false },
  },
  {
    name: 'explicit selected node overrides cloud-headless policy',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: false },
    explicitExecutorId: 'exec-1',
    expected: { outcome: 'ok', target: { kind: 'executor', executorId: 'exec-1' }, executorId: 'exec-1', cloudEnsured: false },
  },
]

const createHarness = async (matrixCase: MatrixCase) => {
  const { store: computerStore } = createInMemoryComputerStore()
  const agent = createAgent(matrixCase.defaultExecutorId ?? '')
  const agents = new Map([[agent.id, agent]])
  const executors = new Map<string, ExecutorDescriptor>([
    ['exec-1', createExecutor()],
  ])
  const policyRows = new Map<string, BotRuntimePolicyRecord>()

  if (matrixCase.policy) {
    policyRows.set(agent.id, {
      botId: agent.id,
      ownerUserId: 'user-a',
      defaultTarget: matrixCase.policy.defaultTarget,
      allowAgentChoice: matrixCase.policy.allowAgentChoice,
      ...(matrixCase.policy.allowedTargets ? { allowedTargets: matrixCase.policy.allowedTargets } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
  }

  if (matrixCase.binding) {
    const { computerId, online = true } = matrixCase.binding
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

  const cloudCalls = { ensureHeadless: 0, startManagedExecutor: 0 }
  const cloud: BotPlacementCloudAdapter = {
    isAvailable: () => true,
    async ensureHeadless() {
      cloudCalls.ensureHeadless += 1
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
      cloudCalls.startManagedExecutor += 1
      const existing = executors.get(executorId)
      if (existing) {
        executors.set(executorId, { ...existing, status: 'online' })
      }
      return {
        ok: true,
        executorId,
        ...(executors.get(executorId) ? { executor: executors.get(executorId) } : {}),
      }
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

  const service = createBotPlacementService({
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
    loadAppState: () => minimalState,
    attribution: {
      async recordPlacementResolved() {},
      async recordPlacementDenied() {},
    },
    now: () => NOW,
  })

  return { agent, service, cloudCalls, executors, computerStore }
}

type ObservedPlacement = {
  outcome: 'ok' | 'error'
  target?: BotTarget
  source?: string
  executorId?: string
  code?: string
  status?: number
  cloudEnsured?: boolean
}

const normalizePlacement = (result: {
  ok: boolean
  decision?: { target: BotTarget; source: string }
  executorId?: string
  code?: string
  status?: number
  cloudEnsured?: boolean
}): ObservedPlacement => ({
  outcome: result.ok ? 'ok' : 'error',
  ...(result.decision ? { target: result.decision.target, source: result.decision.source } : {}),
  ...(result.ok ? { executorId: result.executorId, cloudEnsured: result.cloudEnsured } : { code: result.code, status: result.status }),
})

const runChannel = async (harness: Awaited<ReturnType<typeof createHarness>>, matrixCase: MatrixCase): Promise<ObservedPlacement> => {
  const result = await resolveAgentChannelSessionPlacement({
    ownerUserId: 'user-a',
    agentId: 'bot-a',
    existingExecutorId: matrixCase.explicitExecutorId,
  }, { placementService: harness.service })
  return normalizePlacement(result)
}

const runWorkspace = async (harness: Awaited<ReturnType<typeof createHarness>>, matrixCase: MatrixCase): Promise<ObservedPlacement> => {
  const result = await resolveWorkspaceChatBotExecutor({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    requestedExecutorId: matrixCase.explicitExecutorId,
    workspaceId: 'ws-1',
    state: minimalState,
  }, harness.service)
  return normalizePlacement(result)
}

const runTask = async (harness: Awaited<ReturnType<typeof createHarness>>, matrixCase: MatrixCase): Promise<ObservedPlacement> => {
  try {
    const executorId = await resolveTaskAgentExecutorNodeId({
      state: minimalState,
      userId: 'user-a',
      botId: 'bot-a',
      workspaceId: 'ws-1',
      executorNodeId: matrixCase.explicitExecutorId,
    }, harness.service)
    return { outcome: 'ok', executorId }
  } catch (error) {
    const failure = error as Error & { code?: string; status?: number }
    return { outcome: 'error', code: failure.code, status: failure.status }
  }
}

const runEvent = async (harness: Awaited<ReturnType<typeof createHarness>>, matrixCase: MatrixCase): Promise<ObservedPlacement> => {
  const result = await resolveAgentEventExecutor({
    userId: 'user-a',
    agentId: 'bot-a',
    workItemKind: 'cron',
    sessionExecutorNodeId: matrixCase.explicitExecutorId,
  }, { placementService: harness.service, state: minimalState })
  return normalizePlacement(result)
}

const runMainChat = async (harness: Awaited<ReturnType<typeof createHarness>>, matrixCase: MatrixCase): Promise<ObservedPlacement> => {
  const session = {
    id: 'session-matrix',
    title: 'Matrix',
    customAgentId: 'bot-a',
    executorId: matrixCase.explicitExecutorId,
    executionModel: undefined,
    messages: [],
    createdAt: NOW,
    updatedAt: NOW,
  } as MainChatSession
  const result = await resolveMainChatExecutor('user-a', session, matrixCase.explicitExecutorId, {
    placementService: harness.service,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  if (!result.ok) {
    return { outcome: 'error', code: result.code, status: result.status }
  }
  const placement = result.placement
  if (!placement) {
    throw new Error('main chat placement decision missing')
  }
  return {
    outcome: 'ok',
    target: placement.target,
    source: placement.source,
    executorId: result.executorId,
    cloudEnsured: placement.target.kind === 'cloud-headless',
  }
}

for (const matrixCase of CASES) {
  test(`A2 placement matrix: ${matrixCase.name}`, async () => {
    const entries = {
      'main-chat': runMainChat,
      channel: runChannel,
      workspace: runWorkspace,
      task: runTask,
      'agent-event/cron': runEvent,
    } as const

    for (const [entryName, run] of Object.entries(entries)) {
      const harness = await createHarness(matrixCase)
      const observed = await run(harness, matrixCase)
      assert.equal(observed.outcome, matrixCase.expected.outcome, `${entryName} outcome`)
      if (matrixCase.expected.outcome === 'error') {
        assert.equal(observed.code, matrixCase.expected.code, `${entryName} code`)
        assert.equal(observed.status, matrixCase.expected.status, `${entryName} status`)
      } else {
        assert.equal(observed.executorId, matrixCase.expected.executorId, `${entryName} executorId`)
        if (entryName !== 'task') {
          assert.deepEqual(observed.target, matrixCase.expected.target, `${entryName} target`)
          if (matrixCase.expected.source === 'binding-compat' || matrixCase.name.includes('no policy') || matrixCase.name.includes('policy cloud-headless') || matrixCase.name.includes('legacy')) {
            assert.equal(observed.source, matrixCase.expected.source, `${entryName} source`)
          }
        }
        if (matrixCase.expected.cloudEnsured !== undefined) {
          const expectedCalls = matrixCase.expected.cloudEnsured ? 1 : 0
          if (entryName === 'task') {
            assert.equal(harness.cloudCalls.ensureHeadless, expectedCalls, `${entryName} ensureHeadless calls`)
          } else {
            const observedCloud = 'cloudEnsured' in observed ? observed.cloudEnsured : undefined
            // Main chat reports cloud target; other entries report decision target cloud-headless.
            const isCloud = matrixCase.expected.target?.kind === 'cloud-headless'
            assert.equal(isCloud ? harness.cloudCalls.ensureHeadless : 0, expectedCalls, `${entryName} ensureHeadless calls`)
            if (entryName !== 'main-chat') {
              assert.equal(observedCloud, matrixCase.expected.cloudEnsured, `${entryName} cloudEnsured`)
            }
          }
        }
      }
    }
  })
}

test('A2 event/inbox/cron triggers cloud ensure and recovers an offline managed-cloud executor via start', async () => {
  const harness = await createHarness(CASES[1])
  harness.executors.set('cloud-exec-1', createExecutor({
    executorId: 'cloud-exec-1',
    executorSource: 'managed-cloud',
    managedBy: 'wemux',
    status: 'offline',
  }))
  harness.executors.set('cloud-exec-1', { ...harness.executors.get('cloud-exec-1')!, status: 'offline' })

  const ensured = await resolveAgentEventExecutor({
    userId: 'user-a',
    agentId: 'bot-a',
    workItemKind: 'inbox-event',
  }, { placementService: harness.service, state: minimalState })
  assert.equal(ensured.ok, true)
  if (ensured.ok) assert.equal(ensured.executorId, 'cloud-exec-1')
  assert.equal(harness.cloudCalls.ensureHeadless, 1)

  // Session affinity to a stopped managed-cloud executor starts that same executor, not another node.
  harness.executors.set('managed-existing', createExecutor({
    executorId: 'managed-existing',
    executorSource: 'managed-cloud',
    managedBy: 'wemux',
    status: 'offline',
  }))
  const started = await resolveAgentEventExecutor({
    userId: 'user-a',
    agentId: 'bot-a',
    workItemKind: 'cron',
    sessionExecutorNodeId: 'managed-existing',
  }, { placementService: harness.service, state: minimalState })
  assert.equal(started.ok, true)
  if (started.ok) assert.equal(started.executorId, 'managed-existing')
  assert.equal(harness.cloudCalls.startManagedExecutor, 1)
})

test('A2 explicit offline executor fails closed with node_offline and never falls back to cloud or another node', async () => {
  const harness = await createHarness(CASES[0])
  harness.executors.set('exec-offline', createExecutor({ executorId: 'exec-offline', status: 'offline' }))
  const session = {
    id: 'session-offline',
    title: 'Offline',
    customAgentId: 'bot-a',
    executorId: undefined,
    messages: [],
    createdAt: NOW,
    updatedAt: NOW,
  } as MainChatSession
  const result = await resolveMainChatExecutor('user-a', session, 'exec-offline', {
    placementService: harness.service,
    resolveCustomAgent: () => ({ agent: harness.agent, profile: readCustomAgentConfig(harness.agent.config) }),
    loadState: () => minimalState,
    visibleExecutors: [],
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.code, 'node_offline')
    assert.equal(result.status, 503)
  }
  assert.equal(harness.cloudCalls.ensureHeadless, 0)
  assert.equal(harness.cloudCalls.startManagedExecutor, 0)
})

test('A2 resolveAgentDispatchReadiness ensures hosted cloud headless worker for inbox/cron when cloud provider is available and fails closed for offline bound computer', async () => {
  const cloudReady = await createHarness(CASES[1])
  const ready = await resolveAgentDispatchReadiness('bot-a', 'user-a', undefined, {
    getAgent: () => cloudReady.agent,
    placementService: cloudReady.service,
    state: minimalState,
  })
  assert.equal(ready.ok, true)
  if (ready.ok) assert.equal(ready.executorId, 'cloud-exec-1')
  assert.equal(cloudReady.cloudCalls.ensureHeadless, 1)

  const offlineBound = await createHarness(CASES[3])
  const blocked = await resolveAgentDispatchReadiness('bot-a', 'user-a', undefined, {
    getAgent: () => offlineBound.agent,
    placementService: offlineBound.service,
    state: minimalState,
  })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.code, 'computer_offline')
    assert.match(blocked.message, /离线/)
  }
  assert.equal(offlineBound.cloudCalls.ensureHeadless, 0)
  assert.equal(offlineBound.cloudCalls.startManagedExecutor, 0)
})
