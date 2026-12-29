import assert from 'node:assert/strict'
import test from 'node:test'

import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, BotComputerPermissions, ExecutorDescriptor } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { BotRuntimePolicyRecord, BotRuntimePolicyStore } from '../storage/postgres/bot-policy-store'
import { createBotPlacementService, type BotPlacementServiceDependencies } from './bot-placement-service'

const NOW = '2026-12-20T00:00:00.000Z'

const permissions: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

const createAgent = (overrides: Partial<AgentRecord> & { defaultExecutorId?: string } = {}): AgentRecord => {
  const { defaultExecutorId, ...recordOverrides } = overrides
  const config = writeCustomAgentConfig({}, {
    role: 'Coordinator',
    defaultExecutorId: defaultExecutorId ?? '',
  })
  return {
    id: 'bot-a',
    name: '狸猫',
    type: 'custom',
    status: 'offline',
    endpoint: null,
    config,
    ownerUserId: 'user-a',
    createdAt: NOW,
    updatedAt: NOW,
    lastHeartbeatAt: null,
    workDir: '',
    workDirStatus: 'missing',
    ...recordOverrides,
  }
}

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

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const createMemoryPolicyStore = () => {
  const rows = new Map<string, BotRuntimePolicyRecord>()
  const store: BotRuntimePolicyStore = {
    async getPolicy(botId) {
      const row = rows.get(botId)
      return row ? clone(row) : null
    },
    async upsertPolicy(record) {
      rows.set(record.botId, clone(record))
      return clone(record)
    },
    async deletePolicy(botId) {
      rows.delete(botId)
    },
  }
  return { store, rows }
}

const createHarness = async (options: {
  agents?: AgentRecord[]
  executors?: ExecutorDescriptor[]
  approved?: boolean
  allowAgentControl?: boolean
} = {}) => {
  const { store: computerStore, state: computerState } = createInMemoryComputerStore()
  const agents = new Map((options.agents ?? [createAgent()]).map((agent) => [agent.id, agent]))
  const executors = new Map((options.executors ?? []).map((executor) => [executor.executorId, executor]))
  const policyStore = createMemoryPolicyStore()

  const addComputer = async (overrides: {
    id?: string
    ownerUserId?: string
    name?: string
    approved?: boolean
    allowAgentControl?: boolean
    online?: boolean
  } = {}) => {
    const id = overrides.id ?? 'computer-1'
    const ownerUserId = overrides.ownerUserId ?? 'user-a'
    if (!executors.has(id)) {
      executors.set(id, createExecutor({
        executorId: id,
        ownerUserId,
        machineId: `machine-${id}`,
        machineName: id,
        name: id,
        status: overrides.online === false ? 'offline' : 'online',
      }))
    }
    await computerStore.createOrUpdateComputer({
      id,
      ownerUserId,
      name: overrides.name ?? 'Studio Mac',
      platform: 'macos',
      approvalStatus: (overrides.approved ?? options.approved ?? true) ? 'approved' : 'pending_approval',
      approvalAttempts: 0,
      accessPolicy: {
        allowRemoteDesktop: true,
        allowAgentControl: overrides.allowAgentControl ?? options.allowAgentControl ?? true,
      },
      leaseEpoch: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })
    return id
  }

  const bindComputer = async (agentId: string, computerId: string, ownerUserId = 'user-a') => {
    await computerStore.createBotBinding({
      id: `binding-${agentId}-${computerId}`,
      computerId,
      agentId,
      ownerUserId,
      status: 'active',
      permissions,
      createdByUserId: ownerUserId,
      createdAt: NOW,
      updatedAt: NOW,
    })
  }

  const deps: BotPlacementServiceDependencies = {
    policyStore: policyStore.store,
    agents: { getAgent: (agentId) => agents.get(agentId) ?? null },
    computerStore,
    executors: {
      getExecutor: (executorId) => executors.get(executorId) ?? null,
      listVisibleExecutors: (userId) => [...executors.values()].filter((executor) => (
        executor.ownerUserId === userId || executor.visibility === 'team'
      )),
    },
    now: () => NOW,
  }
  const service = createBotPlacementService(deps)
  return { service, agents, executors, policyStore, computerStore, computerState, addComputer, bindComputer }
}

test('effective policy defaults to cloud-headless when no policy row or legacy config exists', async () => {
  const { service } = await createHarness()
  const result = await service.getPlacementPolicy('user-a', 'bot-a')
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.policy, null)
  assert.deepEqual(result.value.effectivePolicy.target, { kind: 'cloud-headless' })
  assert.equal(result.value.effectivePolicy.source, 'system-default')
  assert.equal(result.value.effectivePolicy.allowAgentChoice, false)

  const placement = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-a' })
  assert.equal(placement.ok, true)
  if (placement.ok) assert.deepEqual(placement.decision.target, { kind: 'cloud-headless' })
})

test('PUT/GET placement policy persists target and allowAgentChoice and returns effective policy', async () => {
  const { service, policyStore } = await createHarness({
    executors: [createExecutor()],
  })
  const put = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'executor', executorId: 'exec-1' },
    allowAgentChoice: true,
    allowedTargets: [{ kind: 'cloud-headless' }, { kind: 'executor', executorId: 'exec-1' }],
  })
  assert.equal(put.ok, true)
  if (!put.ok) return
  assert.equal(put.value.policy?.defaultTarget.kind, 'executor')
  assert.equal(put.value.policy?.allowAgentChoice, true)
  assert.equal(put.value.effectivePolicy.source, 'bot-default')
  assert.deepEqual(put.value.effectivePolicy.target, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(policyStore.rows.get('bot-a')?.ownerUserId, 'user-a')
  assert.equal(policyStore.rows.get('bot-a')?.createdByUserId, 'user-a')

  const get = await service.getPlacementPolicy('user-a', 'bot-a')
  assert.equal(get.ok, true)
  if (get.ok) {
    assert.equal(get.value.policy?.allowAgentChoice, true)
    assert.equal(get.value.policy?.allowedTargets?.length, 2)
  }

  const resolved = await service.resolveBotPlacementForWorkItem({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    agentRequest: { kind: 'executor', executorId: 'exec-1' },
  })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.decision.source, 'agent-choice')
    assert.deepEqual(resolved.decision.target, { kind: 'executor', executorId: 'exec-1' })
  }
})

test('PUT placement policy validates target ownership, approval, visibility, and structured errors', async () => {
  const { service, addComputer } = await createHarness({
    agents: [
      createAgent(),
      createAgent({ id: 'bot-other', ownerUserId: 'user-b' }),
    ],
    executors: [
      createExecutor(),
      createExecutor({ executorId: 'exec-other', ownerUserId: 'user-b' }),
    ],
    approved: false,
  })
  await addComputer()

  const missingBot = await service.putPlacementPolicy('user-b', 'bot-a', {
    defaultTarget: { kind: 'cloud-headless' },
  })
  assert.equal(missingBot.ok, false)
  if (!missingBot.ok) {
    assert.equal(missingBot.status, 404)
    assert.equal(missingBot.code, 'bot_not_found')
  }

  const missingComputer = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'computer', computerId: 'missing' },
  })
  assert.equal(missingComputer.ok, false)
  if (!missingComputer.ok) assert.equal(missingComputer.code, 'node_not_found')

  const pendingComputer = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'computer', computerId: 'computer-1' },
  })
  assert.equal(pendingComputer.ok, false)
  if (!pendingComputer.ok) assert.equal(pendingComputer.code, 'node_not_approved')

  const crossAccountExecutor = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'executor', executorId: 'exec-other' },
  })
  assert.equal(crossAccountExecutor.ok, false)
  if (!crossAccountExecutor.ok) {
    assert.equal(crossAccountExecutor.status, 403)
    assert.equal(crossAccountExecutor.code, 'node_not_allowed')
  }

  const invalidAllowed = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'cloud-headless' },
    allowedTargets: [{ kind: 'executor', executorId: 'exec-other' }],
  })
  assert.equal(invalidAllowed.ok, false)
  if (!invalidAllowed.ok) assert.equal(invalidAllowed.code, 'node_not_allowed')

  const valid = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'executor', executorId: 'exec-1' },
  })
  assert.equal(valid.ok, true)
})

test('placement policy requires allowAgentControl on computer targets and rejects cross-owner computers', async () => {
  const { service, addComputer } = await createHarness({ allowAgentControl: false })
  await addComputer({ id: 'computer-1', allowAgentControl: false })
  await addComputer({ id: 'computer-other', ownerUserId: 'user-b', allowAgentControl: true })

  const noControl = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'computer', computerId: 'computer-1' },
  })
  assert.equal(noControl.ok, false)
  if (!noControl.ok) assert.equal(noControl.code, 'node_not_allowed')

  const crossOwner = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'computer', computerId: 'computer-other' },
  })
  assert.equal(crossOwner.ok, false)
  if (!crossOwner.ok) assert.equal(crossOwner.code, 'node_not_allowed')
})

test('legacy defaultExecutorId compatibility resolves auto-local, cloud, executor, and computer targets', async () => {
  const { service, addComputer } = await createHarness({
    agents: [
      createAgent({ id: 'bot-empty', defaultExecutorId: '' }),
      createAgent({ id: 'bot-auto', defaultExecutorId: 'managed-cloud:auto' }),
      createAgent({ id: 'bot-exec', defaultExecutorId: 'exec-1' }),
      createAgent({ id: 'bot-computer', defaultExecutorId: 'computer-1' }),
    ],
    executors: [createExecutor()],
  })
  await addComputer({ id: 'computer-1' })

  const empty = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-empty' })
  assert.equal(empty.ok, true)
  if (empty.ok) {
    assert.deepEqual(empty.decision.target, { kind: 'executor', executorId: 'exec-1' })
    assert.equal(empty.decision.source, 'system-default')
  }

  const auto = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-auto' })
  assert.equal(auto.ok, true)
  if (auto.ok) {
    assert.deepEqual(auto.decision.target, { kind: 'cloud-headless' })
    assert.equal(auto.decision.source, 'bot-default')
  }

  const executor = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-exec' })
  assert.equal(executor.ok, true)
  if (executor.ok) {
    assert.deepEqual(executor.decision.target, { kind: 'executor', executorId: 'exec-1' })
    assert.equal(executor.decision.source, 'bot-default')
  }

  const computer = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-computer' })
  assert.equal(computer.ok, true)
  if (computer.ok) assert.deepEqual(computer.decision.target, { kind: 'computer', computerId: 'computer-1' })

  const effective = await service.getPlacementPolicy('user-a', 'bot-computer')
  assert.equal(effective.ok, true)
  if (effective.ok) {
    assert.deepEqual(effective.value.effectivePolicy.target, { kind: 'computer', computerId: 'computer-1' })
    assert.equal(effective.value.effectivePolicy.source, 'bot-default')
  }
})

test('active P2 computer binding overrides policy defaults and keeps P2 mismatch/offline semantics', async () => {
  const { service, addComputer, bindComputer } = await createHarness()
  await addComputer({ id: 'computer-1', approved: true })
  await bindComputer('bot-a', 'computer-1')

  const effective = await service.getPlacementPolicy('user-a', 'bot-a')
  assert.equal(effective.ok, true)
  if (effective.ok) {
    assert.deepEqual(effective.value.effectivePolicy.target, { kind: 'computer', computerId: 'computer-1' })
    assert.equal(effective.value.effectivePolicy.source, 'binding-compat')
    assert.equal(effective.value.effectivePolicy.boundComputerId, 'computer-1')
  }

  const policyWithBinding = await service.putPlacementPolicy('user-a', 'bot-a', {
    defaultTarget: { kind: 'cloud-headless' },
  })
  assert.equal(policyWithBinding.ok, false)
  if (!policyWithBinding.ok) {
    assert.equal(policyWithBinding.status, 409)
    assert.equal(policyWithBinding.code, 'bot_computer_mismatch')
  }

  const mismatch = await service.resolveBotPlacementForWorkItem({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'cloud-headless' },
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.code, 'bot_computer_mismatch')

  const resolved = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-a' })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.deepEqual(resolved.decision.target, { kind: 'computer', computerId: 'computer-1' })
    assert.equal(resolved.decision.source, 'binding-compat')
  }

  const offlineHarness = await createHarness()
  await offlineHarness.addComputer({ id: 'computer-1', approved: true, online: false })
  await offlineHarness.bindComputer('bot-a', 'computer-1')
  const offline = await offlineHarness.service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-a', botId: 'bot-a' })
  assert.equal(offline.ok, false)
  if (!offline.ok) assert.equal(offline.code, 'computer_offline')
})

test('bot placement cannot access another account BOT and BotDto projects bound computer summary', async () => {
  const { service, addComputer, bindComputer } = await createHarness({
    agents: [
      createAgent({ id: 'bot-a', ownerUserId: 'user-a' }),
      createAgent({ id: 'bot-b', ownerUserId: 'user-b' }),
    ],
  })
  await addComputer({ id: 'computer-1' })
  await bindComputer('bot-a', 'computer-1')
  const agent = await service.resolveBotPlacementForWorkItem({ ownerUserId: 'user-b', botId: 'bot-a' })
  assert.equal(agent.ok, false)
  if (!agent.ok) assert.equal(agent.code, 'bot_not_found')

  const crossGet = await service.getPlacementPolicy('user-b', 'bot-a')
  assert.equal(crossGet.ok, false)
  if (!crossGet.ok) assert.equal(crossGet.code, 'bot_not_found')

  const dto = await service.buildBotDto('user-a', createAgent({ id: 'bot-a', ownerUserId: 'user-a' }))
  assert.equal(dto.botId, 'bot-a')
  assert.equal(dto.boundComputer?.computerId, 'computer-1')
  assert.equal(dto.boundComputer?.name, 'Studio Mac')
  assert.equal(dto.defaultTargetSummary.kind, 'computer')
  assert.equal(dto.defaultTargetSummary.source, 'binding-compat')
})

test('resolveBotExecutionPlacement fails closed with cloud_provider_disabled when managed cloud gate is unavailable', async () => {
  const { service } = await createHarness({ executors: [] })
  const result = await service.resolveBotExecutionPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    state: { config: {}, projects: [] } as unknown as import('@shared/types').AppState,
  })
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.code, 'cloud_provider_disabled')
    assert.equal(result.status, 503)
  }
})
