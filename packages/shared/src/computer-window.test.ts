import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyComputerTargetWindowAction,
  classifyComputerToolRisk,
  COMPUTER_LEASE_EXEMPT_TOOLS,
  COMPUTER_READ_ONLY_TOOLS,
  COMPUTER_INPUT_TOOLS,
  redactComputerToolArgs,
} from './computer-policy'
import { parseComputerToolArguments } from './computer-tool-args'
import {
  diffWindowSnapshots,
  digestWindowElements,
  normalizeWindowSnapshotElement,
  normalizeWindowSnapshotElements,
  resolveWindowSnapshotLimits,
} from './computer-window'

test('window snapshot normalization bounds sizes, drops secure values, and rejects malformed refs', () => {
  assert.equal(normalizeWindowSnapshotElement(null), null)
  assert.equal(normalizeWindowSnapshotElement({ ref: 'bad', role: 'AXButton' }), null)
  assert.equal(normalizeWindowSnapshotElement({ ref: 'e1', role: '' }), null)

  const secure = normalizeWindowSnapshotElement({
    ref: 'e1',
    depth: 2,
    role: 'AXSecureTextField',
    title: '  Password  ',
    value: 'hunter2-secret',
    enabled: true,
    focused: false,
    actions: ['AXPress', 'AXPress'],
    bounds: { x: 10, y: 20, width: 100, height: 24 },
  })
  assert.ok(secure)
  assert.equal(secure?.value, undefined, 'secure input fields never carry a value')
  assert.equal(secure?.title, 'Password')
  assert.deepEqual(secure?.actions, ['AXPress'])
  assert.deepEqual(secure?.bounds, { x: 10, y: 20, width: 100, height: 24 })

  // AXTextField + AXSecureTextField subrole is also a secure field and must redact its value.
  const secureBySubrole = normalizeWindowSnapshotElement({
    ref: 'e9',
    role: 'AXTextField',
    subrole: 'AXSecureTextField',
    title: 'Password',
    value: 'subrole-secret',
    enabled: true,
  })
  assert.ok(secureBySubrole)
  assert.equal(secureBySubrole?.subrole, 'AXSecureTextField')
  assert.equal(secureBySubrole?.value, undefined, 'secure subrole never carries a value')

  const longValue = 'x'.repeat(450)
  const text = normalizeWindowSnapshotElement({ ref: 'e2', role: 'AXStaticText', value: longValue, enabled: true })
  assert.equal(text?.value?.length, 400)
  assert.equal(text?.valueTruncated, true)

  const elements = normalizeWindowSnapshotElements([
    { ref: 'e0', role: 'AXWindow' },
    { ref: 'e0', role: 'AXWindow' },
    { ref: 'e1', role: 'AXButton', bounds: { x: 0, y: 0, width: 0, height: 10 } },
    { ref: 'nope', role: 'AXButton' },
  ])
  assert.deepEqual(elements.map((element) => element.ref), ['e0', 'e1'])
  assert.equal(elements[1]?.bounds, undefined)

  assert.deepEqual(resolveWindowSnapshotLimits(), { maxDepth: 8, maxElements: 250, maxValueChars: 400 })
  assert.deepEqual(resolveWindowSnapshotLimits({ maxDepth: 99, maxElements: 0 }), { maxDepth: 12, maxElements: 1, maxValueChars: 400 })
})

test('digest and diff detect one changed node without exposing titles, values or typed text', () => {
  const before = normalizeWindowSnapshotElements([
    { ref: 'e0', role: 'AXWindow', title: 'Docs' },
    { ref: 'e1', parentRef: 'e0', depth: 1, role: 'AXStaticText', value: 'Count: 0' },
    { ref: 'e2', parentRef: 'e0', depth: 1, role: 'AXButton', title: 'Increment', actions: ['AXPress'], bounds: { x: 200, y: 240, width: 120, height: 32 } },
    { ref: 'e3', parentRef: 'e0', depth: 1, role: 'AXTextField', value: 'initial' },
  ])
  const after = normalizeWindowSnapshotElements([
    { ref: 'e0', role: 'AXWindow', title: 'Docs' },
    { ref: 'e1', parentRef: 'e0', depth: 1, role: 'AXStaticText', value: 'Count: 1' },
    { ref: 'e2', parentRef: 'e0', depth: 1, role: 'AXButton', title: 'Increment', actions: ['AXPress'], bounds: { x: 200, y: 240, width: 120, height: 32 } },
    { ref: 'e3', parentRef: 'e0', depth: 1, role: 'AXTextField', value: 'written secret' },
    { ref: 'e4', parentRef: 'e0', depth: 2, role: 'AXStaticText', value: 'new row' },
  ])
  const beforeDigest = digestWindowElements(before)
  assert.match(beforeDigest, /^[0-9a-f]{16}$/)
  assert.equal(digestWindowElements(before), beforeDigest, 'digest is deterministic')
  assert.notEqual(digestWindowElements(after), beforeDigest)

  const diff = diffWindowSnapshots(before, after, 'e3')
  assert.equal(diff.added, 1)
  assert.equal(diff.removed, 0)
  assert.equal(diff.changed, 2)
  assert.equal(diff.target?.valueChanged, true)
  assert.equal(diff.target?.valueLengthBefore, 'initial'.length)
  assert.equal(diff.target?.valueLengthAfter, 'written secret'.length)
  const diffJson = JSON.stringify(diff)
  for (const forbidden of ['written secret', 'initial', 'Count: 1', 'new row', 'Increment']) {
    assert.equal(diffJson.includes(forbidden), false, `diff leaked ${forbidden}`)
  }

  const staticTargetDiff = diffWindowSnapshots(before.slice(0, 3), after.slice(0, 4), 'e2')
  assert.equal(staticTargetDiff.target?.valueChanged, false)
  assert.equal(staticTargetDiff.target?.titleChanged, false)
  assert.equal(staticTargetDiff.changed, 1)
})

test('target-window policy re-check denies, asks, or allows based on the live window app', () => {
  const notes = { appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' }
  const vault = { appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' }
  assert.equal(classifyComputerTargetWindowAction({ window: notes }).decision, 'allow')
  assert.equal(classifyComputerTargetWindowAction({ window: notes, policy: { deniedApps: ['notes'] } }).reason, 'app_denied')
  assert.equal(classifyComputerTargetWindowAction({ window: notes, policy: { allowedApps: ['safari'] } }).reason, 'app_not_allowed')
  assert.equal(classifyComputerTargetWindowAction({ window: notes, policy: { allowedApps: ['notes', 'safari'] } }).decision, 'allow')
  assert.equal(classifyComputerTargetWindowAction({ window: vault, policy: { sensitiveActions: 'deny' } }).reason, 'sensitive_actions_denied')
  assert.equal(classifyComputerTargetWindowAction({ window: vault, policy: { sensitiveActions: 'ask' } }).decision, 'ask')
  assert.equal(classifyComputerTargetWindowAction({ window: vault, policy: { sensitiveActions: 'ask', sensitiveApprovalGranted: true } }).decision, 'allow')
  assert.equal(classifyComputerTargetWindowAction({ window: vault, policy: { sensitiveActions: 'ask', sensitiveApprovalGranted: true, deniedApps: ['1password'] } }).decision, 'deny')
})

test('read_window/act_window policies, redaction and argument validation are wired into shared tool lists', () => {
  assert.equal(COMPUTER_READ_ONLY_TOOLS.has('computer.read_window'), true)
  assert.equal(COMPUTER_LEASE_EXEMPT_TOOLS.has('computer.read_window'), true)
  assert.equal(COMPUTER_INPUT_TOOLS.has('computer.act_window'), true)
  assert.equal(COMPUTER_LEASE_EXEMPT_TOOLS.has('computer.act_window'), false)

  const permissions = {
    enabled: true,
    screenshot: true,
    windowInfo: true,
    input: true,
    launchApps: 'ask' as const,
    sensitiveActions: 'ask' as const,
  }
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions }).decision, 'allow')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions: { ...permissions, windowInfo: false } }).decision, 'deny')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions: { ...permissions, deniedApps: ['notes'] }, activeWindow: { appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' } }).reason, 'app_denied')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions: { ...permissions, allowedApps: ['safari'] }, activeWindow: { appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' } }).reason, 'app_not_allowed')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions, activeWindow: { appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' } }).decision, 'ask')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.read_window', args: { windowId: '4242' }, permissions: { ...permissions, sensitiveActions: 'deny' }, activeWindow: { appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' } }).decision, 'deny')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.act_window', args: { windowId: '4242' }, permissions: { ...permissions, input: false } }).decision, 'deny')
  assert.equal(classifyComputerToolRisk({ tool: 'computer.act_window', args: { windowId: '4242' }, permissions: { ...permissions, allowedApps: ['safari'] }, activeWindow: { appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' } }).reason, 'app_not_allowed')

  const secretText = 'top-secret-秘密'
  const redacted = redactComputerToolArgs('computer.act_window', {
    windowId: '4242',
    snapshotId: 'snap-000001-abcd',
    ref: 'e3',
    action: 'set_text',
    text: secretText,
  })
  assert.deepEqual(redacted, {
    windowId: '4242',
    snapshotId: 'snap-000001-abcd',
    ref: 'e3',
    action: 'set_text',
    text: { length: secretText.length },
  })
  assert.equal(JSON.stringify(redacted).includes(secretText), false)

  const read = parseComputerToolArguments('computer.read_window', { windowId: '4242', maxDepth: 4, maxElements: 50 })
  assert.equal(read.ok, true)
  if (read.ok) assert.deepEqual(read.args, { windowId: '4242', maxDepth: 4, maxElements: 50 })
  assert.equal(parseComputerToolArguments('computer.read_window', { windowId: '../bad' }).ok, false)
  assert.equal(parseComputerToolArguments('computer.read_window', { windowId: '4242', maxDepth: 99 }).ok, false)

  const press = parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e2', action: 'press' })
  assert.equal(press.ok, true)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'short', ref: 'e2', action: 'press' }).ok, false)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'x2', action: 'press' }).ok, false)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e2', action: 'press', text: 'nope' }).ok, false)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e3', action: 'set_text' }).ok, false)
  const setText = parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e3', action: 'set_text', text: secretText })
  assert.equal(setText.ok, true)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e3', action: 'set_text', text: '' }).ok, false)
  assert.equal(parseComputerToolArguments('computer.act_window', { windowId: '4242', snapshotId: 'snap-000001-abcd', ref: 'e3', action: 'press', computerId: 'spoof' }).ok, false)
})
