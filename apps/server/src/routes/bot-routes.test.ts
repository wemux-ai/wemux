import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'

import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, BotComputerPermissions, ExecutorDescriptor } from '@shared/types'
import { agentService } from '../integrations/agent/service'
import { createBotPlacementService } from '../services/bot-placement-service'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { BotRuntimePolicyRecord, BotRuntimePolicyStore } from '../storage/postgres/bot-policy-store'
import { registerBotRoutes, type BotCrudAdapter } from './bot-routes'
import { registerAgentSystemRoutes } from './system-routes/agent-routes'

const NOW = '2026-12-20T00:00:00.000Z'

const permissions: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

const createAgentRecord = (overrides: Partial<AgentRecord> & { defaultExecutorId?: string } = {}): AgentRecord => {
  const { defaultExecutorId, ...recordOverrides } = overrides
  return {
    id: 'bot-1',
    name: '狸猫',
    type: 'custom',
    status: 'online',
    endpoint: null,
    config: writeCustomAgentConfig({}, {
      role: 'Coordinator',
      summary: '协调项目',
      preferredRuntime: 'Pi',
      preferredModel: 'gpt-test',
      defaultExecutorId: defaultExecutorId ?? '',
    }),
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

const requireAuthFromHeader: MiddlewareHandler = async (c, next) => {
  const header = c.req.header('x-test-user')
  if (header) {
    c.set('userId', header)
  }
  await next()
}

const authHeaders = (userId: string): Record<string, string> => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

const createTestApp = async (options: {
  initialAgents?: AgentRecord[]
  executors?: ExecutorDescriptor[]
  computers?: Array<{ id: string; ownerUserId?: string; name?: string; approved?: boolean; allowAgentControl?: boolean }>
  bindings?: Array<{ agentId: string; computerId: string; ownerUserId?: string }>
  seed?: (helpers: {
    agents: Map<string, AgentRecord>
    policyRows: Map<string, BotRuntimePolicyRecord>
    computerState: ReturnType<typeof createInMemoryComputerStore>['state']
  }) => void
} = {}) => {
  const agents = new Map<string, AgentRecord>((options.initialAgents ?? []).map((agent) => [agent.id, agent]))
  const { store: computerStore, state: computerState } = createInMemoryComputerStore()
  const executors = new Map<string, ExecutorDescriptor>((options.executors ?? []).map((executor) => [executor.executorId, executor]))
  const policyRows = new Map<string, BotRuntimePolicyRecord>()
  let sequence = 0

  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const crud: BotCrudAdapter = {
    getUserAgents: (userId) => [...agents.values()].filter((agent) => agent.ownerUserId === userId).map(clone),
    getAllAgents: () => [...agents.values()].map(clone),
    getAgent: (agentId) => {
      const agent = agents.get(agentId)
      return agent ? clone(agent) : null
    },
    registerAgent: (name, type, endpoint, config, ownerUserId) => {
      const now = NOW
      const agent: AgentRecord = {
        id: `bot-${++sequence}`,
        name,
        type,
        status: 'offline',
        endpoint,
        config,
        ownerUserId,
        createdAt: now,
        updatedAt: now,
        lastHeartbeatAt: null,
        workDir: '',
        workDirStatus: 'missing',
      }
      agents.set(agent.id, agent)
      return clone(agent)
    },
    updateAgent: (id, payload) => {
      const agent = agents.get(id)
      if (!agent) return null
      agent.name = payload.name
      agent.type = payload.type
      agent.endpoint = payload.endpoint
      agent.config = payload.config
      agent.ownerUserId = payload.ownerUserId ?? agent.ownerUserId
      agent.updatedAt = NOW
      return clone(agent)
    },
    deleteAgent: (agentId) => agents.delete(agentId),
    clearOtherPrimaryAgents: (userId, exceptAgentId) => {
      for (const agent of agents.values()) {
        if (agent.ownerUserId !== userId || agent.id === exceptAgentId) continue
        const config = agent.config as { customAgent?: Record<string, unknown> }
        if (config.customAgent?.isPrimary === true) {
          agent.config = { ...config, customAgent: { ...config.customAgent, isPrimary: false } }
        }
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

  for (const computer of options.computers ?? []) {
    const ownerUserId = computer.ownerUserId ?? 'user-a'
    if (!executors.has(computer.id)) {
      executors.set(computer.id, createExecutor({
        executorId: computer.id,
        ownerUserId,
        machineId: `machine-${computer.id}`,
        machineName: computer.id,
        name: computer.name ?? computer.id,
      }))
    }
    await computerStore.createOrUpdateComputer({
      id: computer.id,
      ownerUserId,
      name: computer.name ?? 'Studio Mac',
      platform: 'macos',
      approvalStatus: computer.approved === false ? 'pending_approval' : 'approved',
      approvalAttempts: 0,
      accessPolicy: {
        allowRemoteDesktop: true,
        allowAgentControl: computer.allowAgentControl ?? true,
      },
      leaseEpoch: 0,
      createdAt: NOW,
      updatedAt: NOW,
    })
  }
  for (const binding of options.bindings ?? []) {
    const ownerUserId = binding.ownerUserId ?? 'user-a'
    await computerStore.createBotBinding({
      id: `binding-${binding.agentId}`,
      computerId: binding.computerId,
      agentId: binding.agentId,
      ownerUserId,
      status: 'active',
      permissions,
      createdByUserId: ownerUserId,
      createdAt: NOW,
      updatedAt: NOW,
    })
  }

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
    now: () => NOW,
  })

  options.seed?.({ agents, policyRows, computerState })

  const app = new Hono()
  registerBotRoutes(app, requireAuthFromHeader, {
    agents: crud,
    placementService,
    sideEffects: {
      ensureAgentWorkdir: () => undefined,
      ensureAgentMindFiles: async () => ({}),
      syncAgentChannelBindings: async () => ({ telegramWebhookRegistered: false, warnings: [] }),
      onBotDeleted: async () => undefined,
    },
  })
  return { app, agents, crud, placementService, policyRows, computerState, executors }
}

test('/api/bots CRUD aliases expose BotDto while keeping ownership isolation', async () => {
  const { app } = await createTestApp()

  const emptyList = await app.request('/api/bots', { headers: authHeaders('user-a') })
  assert.equal(emptyList.status, 200)
  assert.deepEqual(await emptyList.json(), { bots: [], primaryBotId: '' })

  const create = await app.request('/api/bots', {
    method: 'POST',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ name: '狸猫', type: 'custom', config: { customAgent: { role: 'Coordinator', isPrimary: true } } }),
  })
  assert.equal(create.status, 200)
  const created = await create.json() as { bot: { botId: string; name: string; isPrimary: boolean; defaultTargetSummary: { kind: string; runtimeEnforced?: boolean } }; syncStatus: { warnings: string[] } }
  assert.equal(created.bot.name, '狸猫')
  assert.equal(created.bot.isPrimary, true)
  assert.equal(created.bot.defaultTargetSummary.kind, 'cloud-headless')
  assert.equal(created.bot.defaultTargetSummary.runtimeEnforced, true)
  assert.ok(Array.isArray(created.syncStatus.warnings))

  const duplicate = await app.request('/api/bots', {
    method: 'POST',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ name: '狸猫', type: 'custom' }),
  })
  assert.equal(duplicate.status, 409)

  const emptyName = await app.request('/api/bots', {
    method: 'POST',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ name: '', type: 'custom' }),
  })
  assert.equal(emptyName.status, 400)
  assert.match((await emptyName.json() as { message: string }).message, /名称/)

  const list = await app.request('/api/bots', { headers: authHeaders('user-a') })
  const listed = await list.json() as { bots: Array<{ botId: string }>; primaryBotId: string }
  assert.equal(listed.bots.length, 1)
  assert.equal(listed.bots[0]?.botId, created.bot.botId)
  assert.equal(listed.primaryBotId, created.bot.botId)

  const detail = await app.request(`/api/bots/${created.bot.botId}`, { headers: authHeaders('user-a') })
  assert.equal(detail.status, 200)
  assert.equal((await detail.json() as { bot: { botId: string } }).bot.botId, created.bot.botId)

  const update = await app.request(`/api/bots/${created.bot.botId}`, {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ name: '柴犬', type: 'custom', endpoint: null, config: { customAgent: { role: 'Engineer' } } }),
  })
  assert.equal(update.status, 200)
  const updated = await update.json() as { bot: { name: string; role: string } }
  assert.equal(updated.bot.name, '柴犬')
  assert.equal(updated.bot.role, 'Engineer')

  const patch = await app.request(`/api/bots/${created.bot.botId}`, {
    method: 'PATCH',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ name: '狐狸', type: 'custom', endpoint: null, config: { customAgent: { role: 'Reviewer' } } }),
  })
  assert.equal(patch.status, 200)

  const crossRead = await app.request(`/api/bots/${created.bot.botId}`, { headers: authHeaders('user-b') })
  assert.equal(crossRead.status, 404)
  const crossUpdate = await app.request(`/api/bots/${created.bot.botId}`, {
    method: 'PUT',
    headers: authHeaders('user-b'),
    body: JSON.stringify({ name: 'Hijack', type: 'custom' }),
  })
  assert.equal(crossUpdate.status, 404)
  const crossDelete = await app.request(`/api/bots/${created.bot.botId}`, {
    method: 'DELETE',
    headers: authHeaders('user-b'),
  })
  assert.equal(crossDelete.status, 404)

  const del = await app.request(`/api/bots/${created.bot.botId}`, {
    method: 'DELETE',
    headers: authHeaders('user-a'),
  })
  assert.equal(del.status, 200)
  assert.deepEqual(await del.json(), { ok: true })
  const missing = await app.request(`/api/bots/${created.bot.botId}`, { headers: authHeaders('user-a') })
  assert.equal(missing.status, 404)
})

test('/api/bots/:botId/placement-policy reads default local executor, writes policy, and rejects invalid or cross-account targets', async () => {
  const { app } = await createTestApp({
    initialAgents: [createAgentRecord({ id: 'bot-a', ownerUserId: 'user-a' })],
    executors: [createExecutor()],
  })

  const initial = await app.request('/api/bots/bot-a/placement-policy', { headers: authHeaders('user-a') })
  assert.equal(initial.status, 200)
  const initialPayload = await initial.json() as {
    botId: string
    policy: unknown
    effectivePolicy: { target: { kind: string }; source: string; allowAgentChoice: boolean; runtimeEnforced?: boolean; note?: string }
  }
  assert.equal(initialPayload.botId, 'bot-a')
  assert.equal(initialPayload.policy, null)
  assert.deepEqual(initialPayload.effectivePolicy.target, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(initialPayload.effectivePolicy.source, 'system-default')
  assert.equal(initialPayload.effectivePolicy.allowAgentChoice, false)
  assert.equal(initialPayload.effectivePolicy.runtimeEnforced, true)
  assert.equal(initialPayload.effectivePolicy.note, undefined)

  const put = await app.request('/api/bots/bot-a/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({
      defaultTarget: { kind: 'executor', executorId: 'exec-1' },
      allowAgentChoice: true,
      allowedTargets: [{ kind: 'executor', executorId: 'exec-1' }],
    }),
  })
  assert.equal(put.status, 200)
  const putPayload = await put.json() as {
    policy: { defaultTarget: { kind: string; executorId?: string }; allowAgentChoice: boolean }
    effectivePolicy: { target: { kind: string; executorId?: string }; source: string; allowAgentChoice: boolean; runtimeEnforced?: boolean; note?: string }
  }
  assert.deepEqual(putPayload.policy.defaultTarget, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(putPayload.policy.allowAgentChoice, true)
  assert.equal(putPayload.effectivePolicy.source, 'bot-default')
  assert.equal(putPayload.effectivePolicy.allowAgentChoice, true)
  assert.equal(putPayload.effectivePolicy.runtimeEnforced, true)
  assert.equal(putPayload.effectivePolicy.note, undefined)

  const flatPut = await app.request('/api/bots/bot-a/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ defaultTargetKind: 'cloud-headless' }),
  })
  assert.equal(flatPut.status, 200)
  const flatPayload = await flatPut.json() as { effectivePolicy: { target: { kind: string } } }
  assert.deepEqual(flatPayload.effectivePolicy.target, { kind: 'cloud-headless' })

  const invalidBody = await app.request('/api/bots/bot-a/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ defaultTargetKind: 'computer', defaultTargetId: '' }),
  })
  assert.equal(invalidBody.status, 400)
  assert.equal((await invalidBody.json() as { code: string }).code, 'invalid_request')

  const missingComputer = await app.request('/api/bots/bot-a/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ defaultTarget: { kind: 'computer', computerId: 'missing' } }),
  })
  assert.equal(missingComputer.status, 404)
  assert.equal((await missingComputer.json() as { code: string }).code, 'node_not_found')

  const crossAccountGet = await app.request('/api/bots/bot-a/placement-policy', { headers: authHeaders('user-b') })
  assert.equal(crossAccountGet.status, 404)
  assert.equal((await crossAccountGet.json() as { code: string }).code, 'bot_not_found')
  const crossAccountPut = await app.request('/api/bots/bot-a/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-b'),
    body: JSON.stringify({ defaultTarget: { kind: 'cloud-headless' } }),
  })
  assert.equal(crossAccountPut.status, 404)

  const missingBot = await app.request('/api/bots/missing/placement-policy', { headers: authHeaders('user-a') })
  assert.equal(missingBot.status, 404)
  assert.equal((await missingBot.json() as { code: string }).code, 'bot_not_found')
})

test('placement-policy effective includes legacy defaultExecutorId and active P2 binding override', async () => {
  const { app } = await createTestApp({
    initialAgents: [
      createAgentRecord({ id: 'bot-legacy', ownerUserId: 'user-a', defaultExecutorId: 'exec-1' }),
      createAgentRecord({ id: 'bot-bound', ownerUserId: 'user-a' }),
    ],
    executors: [createExecutor()],
    computers: [{ id: 'computer-1', name: 'Studio Mac', approved: true }],
    bindings: [{ agentId: 'bot-bound', computerId: 'computer-1' }],
  })

  const legacy = await app.request('/api/bots/bot-legacy/placement-policy', { headers: authHeaders('user-a') })
  assert.equal(legacy.status, 200)
  const legacyPayload = await legacy.json() as {
    effectivePolicy: { target: { kind: string; executorId?: string }; source: string }
  }
  assert.deepEqual(legacyPayload.effectivePolicy.target, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(legacyPayload.effectivePolicy.source, 'bot-default')

  const bound = await app.request('/api/bots/bot-bound/placement-policy', { headers: authHeaders('user-a') })
  const boundPayload = await bound.json() as {
    effectivePolicy: { target: { kind: string; computerId?: string }; source: string; boundComputerId?: string }
  }
  assert.deepEqual(boundPayload.effectivePolicy.target, { kind: 'computer', computerId: 'computer-1' })
  assert.equal(boundPayload.effectivePolicy.source, 'binding-compat')
  assert.equal(boundPayload.effectivePolicy.boundComputerId, 'computer-1')

  const boundPut = await app.request('/api/bots/bot-bound/placement-policy', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ defaultTarget: { kind: 'cloud-headless' } }),
  })
  assert.equal(boundPut.status, 409)
  assert.equal((await boundPut.json() as { code: string }).code, 'bot_computer_mismatch')
})

test('/api/agents response stays unchanged while /api/bots projects the same agent as BotDto', async () => {
  const userId = `compat-${crypto.randomUUID().slice(0, 8)}`
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('[postgres]')) {
      return
    }
    originalConsoleError(...args)
  }

  const { store: computerStore } = createInMemoryComputerStore()
  const placementService = createBotPlacementService({
    policyStore: {
      async getPolicy() { return null },
      async upsertPolicy(record) { return record },
      async deletePolicy() {},
    },
    agents: { getAgent: (agentId) => agentService.getAgent(agentId) },
    computerStore,
    executors: {
      getExecutor: () => null,
      listVisibleExecutors: () => [],
    },
    now: () => NOW,
  })

  // This compatibility test exercises the in-memory agent cache only; avoid opening a Postgres pool
  // so the test never leaves background persistence handles behind in CI or local runs.
  const previousDatabaseUrl = process.env.DATABASE_URL
  const previousPostgresUrl = process.env.POSTGRES_URL
  delete process.env.DATABASE_URL
  delete process.env.POSTGRES_URL

  const seeded = agentService.registerAgent(
    `CompatBot-${userId}`,
    'custom',
    null,
    writeCustomAgentConfig({}, { role: 'Coordinator', preferredRuntime: 'Pi' }),
    userId,
  )

  try {
    const app = new Hono()
    registerAgentSystemRoutes(app, requireAuthFromHeader)
    registerBotRoutes(app, requireAuthFromHeader, { placementService })

    const agentsResponse = await app.request('/api/agents', { headers: authHeaders(userId) })
    assert.equal(agentsResponse.status, 200)
    const agentsPayload = await agentsResponse.json() as {
      agents: Array<Record<string, unknown>>
      primaryAgentId: string
    }
    assert.equal(agentsPayload.agents.length, 1)
    assert.equal(agentsPayload.agents[0]?.id, seeded.id)
    assert.equal(typeof agentsPayload.agents[0]?.workDir, 'string')
    assert.equal('bots' in agentsPayload, false)
    assert.equal(agentsPayload.primaryAgentId, seeded.id)

    const botsResponse = await app.request('/api/bots', { headers: authHeaders(userId) })
    assert.equal(botsResponse.status, 200)
    const botsPayload = await botsResponse.json() as {
      bots: Array<{ botId: string; name: string }>
      primaryBotId: string
    }
    assert.equal(botsPayload.bots.length, 1)
    assert.equal(botsPayload.bots[0]?.botId, seeded.id)
    assert.equal(botsPayload.bots[0]?.name, `CompatBot-${userId}`)
    assert.equal(botsPayload.primaryBotId, seeded.id)
  } finally {
    try {
      agentService.deleteAgent(seeded.id)
    } catch {
      // Cache is already cleared before persistence when Postgres is not configured.
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl
    }
    if (previousPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL
    } else {
      process.env.POSTGRES_URL = previousPostgresUrl
    }
    console.error = originalConsoleError
  }
})
