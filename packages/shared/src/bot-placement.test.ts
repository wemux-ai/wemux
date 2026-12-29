import assert from 'node:assert/strict'
import test from 'node:test'

import {
  botTargetFromParts,
  botTargetKey,
  botTargetParts,
  normalizeBotTarget,
  resolveBotDefaultTarget,
  resolveBotPlacement,
  sameBotTarget,
  type BotPlacementNode,
  type BotTarget,
} from './bot-placement'

const executorNode = (overrides: Partial<BotPlacementNode> = {}): BotPlacementNode => ({
  nodeId: 'exec-1',
  kind: 'executor',
  displayName: 'Office worker',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  capabilities: ['code-execution', 'git'],
  ...overrides,
})

const computerNode = (overrides: Partial<BotPlacementNode> = {}): BotPlacementNode => ({
  nodeId: 'computer-1',
  kind: 'computer',
  displayName: 'Studio Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  approvalStatus: 'approved',
  allowAgentControl: true,
  capabilities: ['code-execution', 'git', 'host.computer'],
  ...overrides,
})

test('no policy and no legacy config defaults to cloud-headless (BOT-first, fail-closed source)', () => {
  const result = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    candidates: [],
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.decision.target, { kind: 'cloud-headless' })
  assert.equal(result.decision.source, 'system-default')
  assert.equal(result.decision.fallback, false)
  assert.equal(result.decision.resolved.kind, 'cloud-headless')
  assert.equal(result.decision.resolved.nodeId, 'managed-cloud:auto')
})

test('policy default target is used when present and overrides legacy defaultExecutorId', () => {
  const result = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: {
      defaultTarget: { kind: 'executor', executorId: 'exec-1' },
      allowAgentChoice: false,
    },
    legacyDefaultExecutorId: 'exec-other',
    candidates: [executorNode()],
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.decision.target, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(result.decision.source, 'bot-default')
  assert.deepEqual(result.decision.resolved, {
    nodeId: 'exec-1',
    kind: 'executor',
    displayName: 'Office worker',
  })
})

test('legacy defaultExecutorId maps empty/managed-cloud:auto to cloud-headless and explicit ids to nodes', () => {
  const empty = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    legacyDefaultExecutorId: '',
    candidates: [executorNode()],
  })
  assert.equal(empty.ok, true)
  if (empty.ok) {
    assert.deepEqual(empty.decision.target, { kind: 'cloud-headless' })
    assert.equal(empty.decision.source, 'system-default')
  }

  const auto = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    legacyDefaultExecutorId: 'managed-cloud:auto',
    candidates: [executorNode()],
  })
  assert.equal(auto.ok, true)
  if (auto.ok) {
    assert.deepEqual(auto.decision.target, { kind: 'cloud-headless' })
    assert.equal(auto.decision.source, 'bot-default')
  }

  const executor = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    legacyDefaultExecutorId: 'exec-1',
    candidates: [executorNode()],
  })
  assert.equal(executor.ok, true)
  if (executor.ok) {
    assert.deepEqual(executor.decision.target, { kind: 'executor', executorId: 'exec-1' })
    assert.equal(executor.decision.source, 'bot-default')
  }

  const computer = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    legacyDefaultExecutorId: 'computer-1',
    candidates: [computerNode()],
  })
  assert.equal(computer.ok, true)
  if (computer.ok) {
    assert.deepEqual(computer.decision.target, { kind: 'computer', computerId: 'computer-1' })
  }

  const missing = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    legacyDefaultExecutorId: 'missing-exec',
    candidates: [executorNode()],
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.code, 'node_not_found')
})

test('active P2 binding overrides policy/legacy defaults and rejects mismatched explicit targets', () => {
  const binding = {
    computerId: 'computer-1',
    ownerUserId: 'user-a',
    status: 'active' as const,
  }
  const bound = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: false },
    legacyDefaultExecutorId: 'exec-1',
    activeComputerBinding: binding,
    candidates: [computerNode(), executorNode()],
  })
  assert.equal(bound.ok, true)
  if (!bound.ok) return
  assert.deepEqual(bound.decision.target, { kind: 'computer', computerId: 'computer-1' })
  assert.equal(bound.decision.source, 'binding-compat')

  const mismatch = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    explicitRequest: { kind: 'cloud-headless' },
    candidates: [computerNode(), executorNode()],
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.code, 'bot_computer_mismatch')

  const sameTarget = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    explicitRequest: { kind: 'computer', computerId: 'computer-1' },
    candidates: [computerNode()],
  })
  assert.equal(sameTarget.ok, true)
  if (sameTarget.ok) assert.equal(sameTarget.decision.source, 'explicit-user')

  const crossOwner = resolveBotPlacement({
    ownerUserId: 'user-b',
    botId: 'bot-a',
    activeComputerBinding: binding,
    candidates: [computerNode()],
  })
  assert.equal(crossOwner.ok, false)
  if (!crossOwner.ok) assert.equal(crossOwner.code, 'node_not_allowed')
})

test('bound computer offline or pending approval fails closed without fallback to cloud or other nodes', () => {
  const binding = {
    computerId: 'computer-1',
    ownerUserId: 'user-a',
    status: 'active' as const,
  }
  const offline = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    candidates: [computerNode({ status: 'offline' }), executorNode()],
  })
  assert.equal(offline.ok, false)
  if (!offline.ok) {
    assert.equal(offline.code, 'computer_offline')
  }

  const pending = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    candidates: [computerNode({ status: 'pending_approval', approvalStatus: 'pending_approval' })],
  })
  assert.equal(pending.ok, false)
  if (!pending.ok) assert.equal(pending.code, 'node_not_approved')

  const revoked = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    candidates: [computerNode({ status: 'revoked', approvalStatus: 'revoked' })],
  })
  assert.equal(revoked.ok, false)
  if (!revoked.ok) assert.equal(revoked.code, 'node_revoked')

  const agentControlOff = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    activeComputerBinding: binding,
    requirements: { computer: true },
    candidates: [computerNode({ allowAgentControl: false })],
  })
  assert.equal(agentControlOff.ok, false)
  if (!agentControlOff.ok) assert.equal(agentControlOff.code, 'node_not_allowed')
})

test('agent choice requires allowAgentChoice and allowedTargets membership', () => {
  const disabled = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: false },
    agentRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode()],
  })
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.code, 'agent_choice_disabled')

  const notAllowed = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: {
      defaultTarget: { kind: 'cloud-headless' },
      allowAgentChoice: true,
      allowedTargets: [{ kind: 'computer', computerId: 'computer-1' }],
    },
    agentRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode(), computerNode()],
  })
  assert.equal(notAllowed.ok, false)
  if (!notAllowed.ok) assert.equal(notAllowed.code, 'node_not_allowed')

  const allowed = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: {
      defaultTarget: { kind: 'cloud-headless' },
      allowAgentChoice: true,
      allowedTargets: [{ kind: 'executor', executorId: 'exec-1' }],
    },
    agentRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode()],
  })
  assert.equal(allowed.ok, true)
  if (allowed.ok) assert.equal(allowed.decision.source, 'agent-choice')

  const locked = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: true },
    agentRequest: { kind: 'executor', executorId: 'exec-1' },
    sessionLocked: true,
    candidates: [executorNode()],
  })
  assert.equal(locked.ok, false)
  if (!locked.ok) assert.equal(locked.code, 'session_node_locked')
})

test('explicit user override wins over agent/session/policy and fails closed when offline', () => {
  const explicit = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    policy: { defaultTarget: { kind: 'cloud-headless' }, allowAgentChoice: false },
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    sessionTarget: { kind: 'computer', computerId: 'computer-1' },
    candidates: [executorNode(), computerNode()],
  })
  assert.equal(explicit.ok, true)
  if (explicit.ok) assert.equal(explicit.decision.source, 'explicit-user')

  const offline = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode({ status: 'offline' }), computerNode()],
  })
  assert.equal(offline.ok, false)
  if (!offline.ok) assert.equal(offline.code, 'node_offline')
})

test('cloud provider/quota/start failures map to typed errors and never fall back', () => {
  const providerDisabled = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    candidates: [executorNode()],
    cloud: { providerAvailable: false, reason: 'cloud_provider_disabled' },
  })
  assert.equal(providerDisabled.ok, false)
  if (!providerDisabled.ok) assert.equal(providerDisabled.code, 'cloud_provider_disabled')

  const quota = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    candidates: [],
    cloud: { providerAvailable: false, reason: 'quota_exceeded', message: 'quota exceeded' },
  })
  assert.equal(quota.ok, false)
  if (!quota.ok) {
    assert.equal(quota.code, 'quota_exceeded')
    assert.equal(quota.message, 'quota exceeded')
  }

  const startFailed = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    candidates: [],
    cloud: { providerAvailable: false, reason: 'cloud_start_failed' },
  })
  assert.equal(startFailed.ok, false)
  if (!startFailed.ok) assert.equal(startFailed.code, 'cloud_start_failed')
})

test('cloud-headless rejects computer-required work with capability_mismatch and alternatives', () => {
  const result = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    requirements: { computer: true },
    candidates: [computerNode(), executorNode()],
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.code, 'capability_mismatch')
  assert.deepEqual(result.alternatives, [
    { nodeId: 'computer-1', kind: 'computer', displayName: 'Studio Mac' },
  ])
})

test('executor targets enforce account visibility, online status, capabilities, and quota', () => {
  const crossAccount = resolveBotPlacement({
    ownerUserId: 'user-b',
    botId: 'bot-b',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode()],
  })
  assert.equal(crossAccount.ok, false)
  if (!crossAccount.ok) assert.equal(crossAccount.code, 'node_not_allowed')

  const teamVisible = resolveBotPlacement({
    ownerUserId: 'user-b',
    botId: 'bot-b',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode({ visibility: 'team' })],
  })
  assert.equal(teamVisible.ok, true)

  const noCode = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    requirements: { code: true },
    candidates: [executorNode({ capabilities: ['git'] })],
  })
  assert.equal(noCode.ok, false)
  if (!noCode.ok) assert.equal(noCode.code, 'capability_mismatch')

  const noGit = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    requirements: { git: true },
    candidates: [executorNode({ capabilities: ['code-execution'] })],
  })
  assert.equal(noGit.ok, false)
  if (!noGit.ok) assert.equal(noGit.code, 'capability_mismatch')

  const quota = resolveBotPlacement({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    explicitRequest: { kind: 'executor', executorId: 'exec-1' },
    candidates: [executorNode({ quota: { ok: false } })],
  })
  assert.equal(quota.ok, false)
  if (!quota.ok) assert.equal(quota.code, 'quota_exceeded')
})

test('target helpers normalize and compare targets consistently', () => {
  const computer: BotTarget = { kind: 'computer', computerId: ' computer-1 ' }
  assert.deepEqual(normalizeBotTarget(computer), { kind: 'computer', computerId: 'computer-1' })
  assert.equal(botTargetKey(computer), 'computer:computer-1')
  assert.equal(sameBotTarget(computer, { kind: 'computer', computerId: 'computer-1' }), true)
  assert.deepEqual(botTargetParts(computer), { kind: 'computer', targetId: 'computer-1' })
  assert.deepEqual(botTargetParts({ kind: 'cloud-headless' }), { kind: 'cloud-headless', targetId: null })
  assert.deepEqual(botTargetFromParts('executor', ' exec-1 '), { kind: 'executor', executorId: 'exec-1' })
  assert.equal(botTargetFromParts('computer', ''), null)
  assert.equal(botTargetFromParts('unknown', 'x'), null)
})

test('resolveBotDefaultTarget classifies legacy ids using candidates without availability checks', () => {
  const selection = resolveBotDefaultTarget({
    legacyDefaultExecutorId: 'computer-1',
    candidates: [computerNode({ status: 'offline' })],
  })
  assert.deepEqual(selection.target, { kind: 'computer', computerId: 'computer-1' })
  assert.equal(selection.source, 'bot-default')
})
