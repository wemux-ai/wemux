import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RUNTIME_TARGET_CLOUD_AVAILABLE,
  RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  resolveRuntimeTarget,
  runtimeTargetFromStoredParts,
  runtimeTargetStoredParts,
  validateRuntimeTargetUpdate,
  type RuntimeTargetOption,
} from './runtime-placement'

const computerOption = (overrides: Partial<RuntimeTargetOption> & { computerId: string }): RuntimeTargetOption => ({
  target: { kind: 'computer', computerId: overrides.computerId },
  label: overrides.computerId,
  group: 'my-computers',
  state: 'available',
  ownerUserId: 'user-a',
  selectable: true,
  ...overrides,
})

const executorOption = (executorId: string, overrides: Partial<RuntimeTargetOption> = {}): RuntimeTargetOption => ({
  target: { kind: 'executor', executorId },
  label: executorId,
  group: 'shared-executors',
  state: 'available',
  ownerUserId: 'user-a',
  selectable: true,
  ...overrides,
})

const options: RuntimeTargetOption[] = [
  computerOption({ computerId: 'computer-a', isThisComputer: true }),
  computerOption({ computerId: 'computer-b' }),
  computerOption({ computerId: 'computer-pending', state: 'pending_approval', selectable: false }),
  computerOption({ computerId: 'computer-off', state: 'offline' }),
  executorOption('exec-shared', { group: 'shared-executors', ownerUserId: 'user-b' }),
]

test('runtime target stored parts roundtrip and NULL compatibility', () => {
  assert.equal(runtimeTargetFromStoredParts(null, null), null)
  assert.equal(runtimeTargetFromStoredParts('', ''), null)
  assert.deepEqual(runtimeTargetStoredParts({ kind: 'computer', computerId: 'c1' }), { kind: 'computer', targetId: 'c1' })
  assert.deepEqual(runtimeTargetStoredParts({ kind: 'cloud-headless' }), { kind: 'cloud-headless', targetId: null })
  assert.deepEqual(runtimeTargetStoredParts(null), { kind: null, targetId: null })
  assert.deepEqual(runtimeTargetFromStoredParts('computer', 'c1'), { kind: 'computer', computerId: 'c1' })
})

test('resolveRuntimeTarget priority: explicit > bot > fixed workspace/session > org default > user > project > first online', () => {
  const base = {
    explicitTarget: { kind: 'computer' as const, computerId: 'computer-a' },
    botDefault: { target: { kind: 'computer' as const, computerId: 'computer-b' }, source: 'bot-policy' as const },
    sessionExecutorNodeId: 'computer-b',
    workspaceExecutorNodeId: 'computer-a',
    orgDefaultTarget: { kind: 'computer' as const, computerId: 'computer-b' },
    userDefaultExecutorId: 'exec-shared',
    projectPreferredExecutorId: 'exec-shared',
    firstOnlineLocalExecutorId: 'computer-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    actorUserId: 'user-a',
  }
  const step1 = resolveRuntimeTarget(base)
  assert.equal(step1.ok, true)
  assert.equal(step1.ok && step1.source, 'explicit')
  assert.equal(step1.ok && step1.executorNodeId, 'computer-a')

  const step2 = resolveRuntimeTarget({ ...base, explicitTarget: null })
  assert.equal(step2.ok && step2.source, 'bot-policy')
  assert.equal(step2.ok && step2.executorNodeId, 'computer-b')

  const step3 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null })
  assert.equal(step3.ok && step3.source, 'workspace-session')
  assert.equal(step3.ok && step3.executorNodeId, 'computer-b')

  const step4 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null })
  assert.equal(step4.ok && step4.source, 'workspace')
  assert.equal(step4.ok && step4.executorNodeId, 'computer-a')

  const step5 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null, workspaceExecutorNodeId: null })
  assert.equal(step5.ok && step5.source, 'org-default')
  assert.equal(step5.ok && step5.executorNodeId, 'computer-b')

  const step6 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null, workspaceExecutorNodeId: null, orgDefaultTarget: null })
  assert.equal(step6.ok && step6.source, 'user-default')
  assert.equal(step6.ok && step6.executorNodeId, 'exec-shared')

  const step7 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null, workspaceExecutorNodeId: null, orgDefaultTarget: null, userDefaultExecutorId: null })
  assert.equal(step7.ok && step7.source, 'project-preferred')

  const step8 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null, workspaceExecutorNodeId: null, orgDefaultTarget: null, userDefaultExecutorId: null, projectPreferredExecutorId: null })
  assert.equal(step8.ok && step8.source, 'first-online-local-computer')

  const step9 = resolveRuntimeTarget({ ...base, explicitTarget: null, botDefault: null, sessionExecutorNodeId: null, workspaceExecutorNodeId: null, orgDefaultTarget: null, userDefaultExecutorId: null, projectPreferredExecutorId: null, firstOnlineLocalExecutorId: null })
  assert.equal(step9.ok, false)
  assert.equal(!step9.ok && step9.code, 'no_runtime_target')
})

test('resolveRuntimeTarget never silently reassigns an unusable chosen target', () => {
  const legacyExplicitComputerId = resolveRuntimeTarget({
    explicitTarget: { kind: 'executor', executorId: 'computer-a' },
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    actorUserId: 'user-a',
  })
  assert.equal(legacyExplicitComputerId.ok, true)
  assert.equal(legacyExplicitComputerId.ok && legacyExplicitComputerId.target.kind, 'computer')
  assert.equal(legacyExplicitComputerId.ok && legacyExplicitComputerId.executorNodeId, 'computer-a')

  const explicitOffline = resolveRuntimeTarget({
    explicitTarget: { kind: 'computer', computerId: 'computer-off' },
    firstOnlineLocalExecutorId: 'computer-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(explicitOffline.ok, false)
  assert.equal(!explicitOffline.ok && explicitOffline.code, 'computer_offline')

  const orgOffline = resolveRuntimeTarget({
    orgDefaultTarget: { kind: 'computer', computerId: 'computer-off' },
    firstOnlineLocalExecutorId: 'computer-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(orgOffline.ok, false)
  assert.equal(!orgOffline.ok && orgOffline.code, 'default_computer_offline')

  const botPending = resolveRuntimeTarget({
    botDefault: { target: { kind: 'computer', computerId: 'computer-pending' }, source: 'bot-binding' },
    orgDefaultTarget: { kind: 'computer', computerId: 'computer-a' },
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(botPending.ok, false)
  assert.equal(!botPending.ok && botPending.code, 'node_not_approved')

  const missing = resolveRuntimeTarget({
    explicitTarget: { kind: 'executor', executorId: 'ghost' },
    orgDefaultTarget: { kind: 'computer', computerId: 'computer-a' },
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.code, 'node_not_found')
})

test('online local preference does not override an organization default and is not a silent cloud fallback', () => {
  const orgWins = resolveRuntimeTarget({
    orgDefaultTarget: { kind: 'computer', computerId: 'computer-b' },
    onlineLocalPreferenceExecutorId: 'computer-a',
    firstOnlineLocalExecutorId: 'computer-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    actorUserId: 'user-a',
  })
  assert.equal(orgWins.ok && orgWins.source, 'org-default')
  assert.equal(orgWins.ok && orgWins.executorNodeId, 'computer-b')

  const localHint = resolveRuntimeTarget({
    onlineLocalPreferenceExecutorId: 'computer-a',
    firstOnlineLocalExecutorId: 'exec-shared',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    actorUserId: 'user-a',
  })
  assert.equal(localHint.ok && localHint.source, 'first-online-local-computer')
  assert.equal(localHint.ok && localHint.executorNodeId, 'computer-a')

  const computerTools = resolveRuntimeTarget({
    explicitTarget: { kind: 'computer', computerId: 'computer-a' },
    options: [computerOption({ computerId: 'computer-a', allowAgentControl: false })],
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    requirements: { computer: true },
  })
  assert.equal(computerTools.ok, false)
  assert.equal(!computerTools.ok && computerTools.code, 'capability_mismatch')
})

test('cloud-headless is rejected while unsupported and accepted once available', () => {
  const rejected = resolveRuntimeTarget({
    explicitTarget: { kind: 'cloud-headless' },
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(rejected.ok, false)
  assert.equal(!rejected.ok && rejected.code, 'runtime_target_unsupported')
  assert.equal(!rejected.ok && rejected.status, 409)

  const accepted = resolveRuntimeTarget({
    explicitTarget: { kind: 'cloud-headless' },
    options,
    cloud: RUNTIME_TARGET_CLOUD_AVAILABLE,
  })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.ok && accepted.executorNodeId, null)

  const updateRejected = validateRuntimeTargetUpdate({
    target: { kind: 'cloud-headless' },
    actorUserId: 'user-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(updateRejected.ok, false)
  assert.equal(!updateRejected.ok && updateRejected.status, 409)
  assert.equal(!updateRejected.ok && updateRejected.code, 'runtime_target_unsupported')

  const updateAccepted = validateRuntimeTargetUpdate({
    target: { kind: 'cloud-headless' },
    actorUserId: 'user-a',
    options: [...options, {
      target: { kind: 'cloud-headless' },
      label: 'Cloud',
      group: 'cloud',
      state: 'available',
      selectable: true,
    }],
    cloud: RUNTIME_TARGET_CLOUD_AVAILABLE,
  })
  assert.equal(updateAccepted.ok, true)
})

test('validateRuntimeTargetUpdate rejects cross-account, pending, revoked, and allows offline/null', () => {
  const crossAccount = validateRuntimeTargetUpdate({
    target: { kind: 'computer', computerId: 'computer-a' },
    actorUserId: 'user-b',
    options: [computerOption({ computerId: 'computer-a', ownerUserId: 'user-a' })],
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(crossAccount.ok, false)
  assert.equal(!crossAccount.ok && crossAccount.status, 403)

  const otherAccountComputerNotListed = validateRuntimeTargetUpdate({
    target: { kind: 'computer', computerId: 'computer-x' },
    actorUserId: 'user-b',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(otherAccountComputerNotListed.ok, false)
  assert.equal(!otherAccountComputerNotListed.ok && otherAccountComputerNotListed.status, 404)

  const pending = validateRuntimeTargetUpdate({
    target: { kind: 'computer', computerId: 'computer-pending' },
    actorUserId: 'user-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(pending.ok, false)
  assert.equal(!pending.ok && pending.code, 'node_not_approved')

  const offline = validateRuntimeTargetUpdate({
    target: { kind: 'computer', computerId: 'computer-off' },
    actorUserId: 'user-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(offline.ok, true)

  const cleared = validateRuntimeTargetUpdate({
    target: null,
    actorUserId: 'user-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(cleared.ok, true)

  const sharedExecutor = validateRuntimeTargetUpdate({
    target: { kind: 'executor', executorId: 'exec-shared' },
    actorUserId: 'user-a',
    options,
    cloud: RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  })
  assert.equal(sharedExecutor.ok, true)
})
