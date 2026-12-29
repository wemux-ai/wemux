import assert from 'node:assert/strict'
import test from 'node:test'

import type { BotComputerPermissions, ExecutorDescriptor } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import { createComputerBindingService } from './computer-binding-service'

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'computer-1',
  machineId: 'machine-1',
  machineName: 'mac-mini',
  name: 'My Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution', 'host.computer', 'experimental.computerUse'],
  labels: [],
  createdAt: '2026-12-18T00:00:00.000Z',
  lastSeenAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

const permissions: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

const createHarness = async (options: {
  approved?: boolean
  allowAgentControl?: boolean
  online?: boolean
} = {}) => {
  const { store, state } = createInMemoryComputerStore()
  const now = '2026-12-18T00:00:00.000Z'
  await store.createOrUpdateComputer({
    id: 'computer-1',
    ownerUserId: 'user-a',
    name: 'Studio Mac',
    platform: 'macos',
    approvalStatus: options.approved === false ? 'pending_approval' : 'approved',
    approvalAttempts: 0,
    accessPolicy: {
      allowRemoteDesktop: true,
      allowAgentControl: options.allowAgentControl !== false,
    },
    leaseEpoch: 0,
    createdAt: now,
    updatedAt: now,
  })
  const agents = new Map([
    ['bot-a', { id: 'bot-a', name: '狸猫', ownerUserId: 'user-a' }],
    ['bot-b', { id: 'bot-b', name: '柴犬', ownerUserId: 'user-a' }],
    ['bot-other', { id: 'bot-other', name: 'Other', ownerUserId: 'user-b' }],
  ])
  const executors = new Map<string, ExecutorDescriptor>([
    ['computer-1', createExecutor({ status: options.online === false ? 'offline' : 'online' })],
  ])
  let idSequence = 0
  const service = createComputerBindingService({
    store,
    agents: { getAgent: (agentId) => agents.get(agentId) ?? null },
    executors: {
      getExecutor: (executorId) => executors.get(executorId) ?? null,
      isOnline: (executorId) => executors.get(executorId)?.status === 'online',
    },
    now: () => now,
    generateId: () => `binding-${++idSequence}`,
  })
  return { store, state, service, now, agents, executors }
}

test('binding enforces same-owner hard invariant, approved computer and allowAgentControl opt-in', async () => {
  const { service } = await createHarness()
  const crossAccount = await service.createBinding('user-a', 'computer-1', { agentId: 'bot-other', permissions })
  assert.equal(crossAccount.ok, false)
  if (!crossAccount.ok) assert.equal(crossAccount.status, 403)

  const wrongOwner = await service.createBinding('user-b', 'computer-1', { agentId: 'bot-a', permissions })
  assert.equal(wrongOwner.ok, false)

  const pendingHarness = await createHarness({ approved: false })
  const pending = await pendingHarness.service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  assert.equal(pending.ok, false)
  if (!pending.ok) assert.equal(pending.code, 'computer_not_approved')

  const disabledHarness = await createHarness({ allowAgentControl: false })
  const disabled = await disabledHarness.service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.code, 'agent_control_disabled')
})

test('binding is idempotent for same computer, rejects a second computer per BOT, updates permissions and revokes with audit', async () => {
  const { service, state } = await createHarness()
  const created = await service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions: { ...permissions, launchApps: 'ask' } })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.value.agentName, '狸猫')
  assert.equal(created.value.permissions?.launchApps, 'ask')

  const again = await service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  assert.equal(again.ok, true)
  if (again.ok) assert.equal(again.value.bindingId, created.value.bindingId)

  // Add a second computer and ensure the same BOT cannot be actively bound twice (P2 one BOT -> one Computer).
  await state.computers.set('computer-2', {
    ...state.computers.get('computer-1')!,
    id: 'computer-2',
    name: 'Other Mac',
  })
  const second = await service.createBinding('user-a', 'computer-2', { agentId: 'bot-a', permissions })
  assert.equal(second.ok, false)
  if (!second.ok) assert.equal(second.code, 'bot_already_bound')

  const listing = await service.listBindings('user-a', 'computer-1')
  assert.equal(listing.ok, true)
  if (listing.ok) {
    assert.equal(listing.value.length, 1)
    assert.equal(listing.value[0]?.agentId, 'bot-a')
  }

  const updated = await service.updateBinding('user-a', 'computer-1', created.value.bindingId!, {
    permissions: { input: false, launchApps: 'deny' },
  })
  assert.equal(updated.ok, true)
  if (updated.ok) {
    assert.equal(updated.value.permissions?.input, false)
    assert.equal(updated.value.permissions?.launchApps, 'deny')
    assert.equal(updated.value.permissions?.screenshot, true)
  }

  const revoked = await service.revokeBinding('user-a', 'computer-1', created.value.bindingId!, { reason: 'test' })
  assert.equal(revoked.ok, true)
  const afterRevoke = await service.getBotComputer('user-a', 'bot-a')
  assert.equal(afterRevoke.ok, true)
  if (afterRevoke.ok) assert.equal(afterRevoke.value.bound, false)

  const auditEvents = (await state.audits).map((event) => event.eventType)
  assert.ok(auditEvents.includes('computer.bot_binding.created'))
  assert.ok(auditEvents.includes('computer.bot_binding.updated'))
  assert.ok(auditEvents.includes('computer.bot_binding.revoked'))
})

test('resolveBotComputerContext computes isolated BOT root and rejects offline or mismatched owners', async () => {
  const { service } = await createHarness()
  const created = await service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  assert.equal(created.ok, true)

  const resolved = await service.resolveBotComputerContext({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    workspaceId: 'ws-1',
    workspaceSessionId: 'session-1',
  })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.context.computerId, 'computer-1')
    assert.equal(resolved.context.botId, 'bot-a')
    assert.equal(resolved.context.botWorkspaceRoot, '/tmp/wemux/computers/computer-1/bots/bot-a')
    assert.equal(resolved.context.permissions.launchApps, 'ask')
  }

  const otherOwner = await service.resolveBotComputerContext({ ownerUserId: 'user-b', botId: 'bot-a' })
  assert.equal(otherOwner.ok, false)
  if (!otherOwner.ok) assert.equal(otherOwner.code, 'computer_owner_mismatch')

  const offlineHarness = await createHarness({ online: false })
  await offlineHarness.service.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  const offline = await offlineHarness.service.resolveBotComputerContext({ ownerUserId: 'user-a', botId: 'bot-a' })
  assert.equal(offline.ok, false)
  if (!offline.ok) assert.equal(offline.code, 'computer_offline')

  const mismatch = await offlineHarness.service.resolveDispatchForBot({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    requestedExecutorId: 'computer-other',
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.code, 'bot_computer_mismatch')
})
