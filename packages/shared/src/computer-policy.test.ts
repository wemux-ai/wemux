import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildComputerTypeEventData,
  classifyComputerToolRisk,
  isSensitiveComputerApp,
  isSystemLevelHotkey,
  normalizeComputerPermissions,
  redactComputerToolArgs,
} from './computer-policy'

test('normalizeComputerPermissions defaults to conservative launch/sensitive policies and sanitizes app lists', () => {
  const defaults = normalizeComputerPermissions()
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.launchApps, 'ask')
  assert.equal(defaults.sensitiveActions, 'ask')

  const normalized = normalizeComputerPermissions({
    launchApps: 'allow',
    allowedApps: [' Safari ', 'safari', ''],
    deniedApps: ['1Password'],
    maxInputActionsPerMinute: 99999,
  })
  assert.equal(normalized.launchApps, 'allow')
  assert.deepEqual(normalized.allowedApps, ['safari'])
  assert.deepEqual(normalized.deniedApps, ['1password'])
  assert.equal(normalized.maxInputActionsPerMinute, 600)
})

test('sensitive app and window detection covers password managers, settings and risky titles', () => {
  assert.equal(isSensitiveComputerApp({ appName: '1Password 8' }), true)
  assert.equal(isSensitiveComputerApp({ appName: 'System Settings' }), true)
  assert.equal(isSensitiveComputerApp({ appName: 'Safari', title: 'Checkout — Credit Card' }), true)
  assert.equal(isSensitiveComputerApp({ appName: 'TextEdit', title: 'notes.txt' }), false)
})

test('risk classification tiers read-only, normal, launch, secret, hotkey and sensitive app actions', () => {
  const permissions = normalizeComputerPermissions()
  assert.deepEqual(
    classifyComputerToolRisk({ tool: 'computer.screenshot', args: {}, permissions }).decision,
    'allow',
  )
  assert.equal(
    classifyComputerToolRisk({ tool: 'computer.click', args: { x: 10, y: 10 }, permissions }).tier,
    'normal_input',
  )
  assert.equal(
    classifyComputerToolRisk({ tool: 'computer.launch_app', args: { app: 'Safari' }, permissions }).decision,
    'ask',
  )
  assert.equal(
    classifyComputerToolRisk({ tool: 'computer.type', args: { text: 'x', secret: true }, permissions }).decision,
    'ask',
  )
  assert.equal(
    classifyComputerToolRisk({ tool: 'computer.key', args: { key: 'q', modifiers: ['cmd'] }, permissions }).decision,
    'ask',
  )
  assert.equal(
    classifyComputerToolRisk({
      tool: 'computer.click',
      args: { x: 10, y: 10 },
      permissions,
      activeWindow: { appName: '1Password', title: 'Vault' },
    }).decision,
    'ask',
  )
  assert.equal(
    classifyComputerToolRisk({
      tool: 'computer.click',
      args: { x: 10, y: 10 },
      permissions: normalizeComputerPermissions({ sensitiveActions: 'deny' }),
      activeWindow: { appName: '1Password', title: 'Vault' },
    }).decision,
    'deny',
  )
  assert.equal(
    classifyComputerToolRisk({
      tool: 'computer.launch_app',
      args: { app: '1Password' },
      permissions: normalizeComputerPermissions({ launchApps: 'allow' }),
    }).decision,
    'ask',
  )
  assert.equal(
    classifyComputerToolRisk({
      tool: 'computer.launch_app',
      args: { app: 'Terminal' },
      permissions: normalizeComputerPermissions({ deniedApps: ['terminal'], launchApps: 'allow' }),
    }).decision,
    'deny',
  )
  assert.equal(
    classifyComputerToolRisk({
      tool: 'computer.click',
      args: {},
      permissions: normalizeComputerPermissions({ input: false }),
    }).decision,
    'deny',
  )
})

test('system hotkeys include cmd+q, cmd+space, alt+tab and cmd+delete but not normal typing combos', () => {
  assert.equal(isSystemLevelHotkey('q', ['cmd']), true)
  assert.equal(isSystemLevelHotkey('Space', ['cmd']), true)
  assert.equal(isSystemLevelHotkey('Tab', ['alt']), true)
  assert.equal(isSystemLevelHotkey('Backspace', ['cmd']), true)
  assert.equal(isSystemLevelHotkey('c', ['cmd']), false)
  assert.equal(isSystemLevelHotkey('Enter', []), false)
})

test('redaction never includes typed text and reports length/secret only', () => {
  const secretText = 'hunter2-secret-密码'
  const summary = redactComputerToolArgs('computer.type', { text: secretText, secret: true, submit: true })
  assert.deepEqual(summary, { length: secretText.length, secret: true, submit: true })
  assert.equal(JSON.stringify(summary).includes(secretText), false)

  const eventData = buildComputerTypeEventData(secretText)
  assert.deepEqual(eventData, { chars: secretText.length, redacted: true, typing: true })
  assert.equal(JSON.stringify(eventData).includes(secretText), false)

  const launch = redactComputerToolArgs('computer.launch_app', {
    app: 'Safari',
    args: ['--secret-token', 'abc'],
  })
  assert.deepEqual(launch, { app: 'Safari', file: undefined, args: { count: 2 }, waitForWindowMs: undefined })
  assert.equal(JSON.stringify(launch).includes('abc'), false)
})
