import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMPUTER_HOST_EMERGENCY_SHORTCUT,
  formatComputerHostShortcutLabel,
  registerComputerHostEmergencyShortcut,
  unregisterComputerHostEmergencyShortcut,
} from './computer-host-shortcuts.mjs'

test('emergency-stop shortcut uses a distinct accelerator and platform labels', () => {
  assert.equal(COMPUTER_HOST_EMERGENCY_SHORTCUT, 'CommandOrControl+Alt+Shift+Escape')
  assert.notEqual(COMPUTER_HOST_EMERGENCY_SHORTCUT, 'CommandOrControl+Shift+W')
  assert.equal(formatComputerHostShortcutLabel(COMPUTER_HOST_EMERGENCY_SHORTCUT, 'darwin'), '⌘⌥⇧Esc')
  assert.equal(formatComputerHostShortcutLabel(COMPUTER_HOST_EMERGENCY_SHORTCUT, 'win32'), 'Ctrl+Alt+Shift+Esc')
  assert.equal(formatComputerHostShortcutLabel(COMPUTER_HOST_EMERGENCY_SHORTCUT, 'linux'), 'Ctrl+Alt+Shift+Esc')
})

test('registers emergency-stop shortcut and invokes the callback', async () => {
  const registered = new Map()
  const globalShortcut = {
    register(accelerator, handler) {
      registered.set(accelerator, handler)
      return true
    },
  }
  let stops = 0
  const result = registerComputerHostEmergencyShortcut({
    globalShortcut,
    onEmergencyStop: () => { stops += 1 },
    platform: 'darwin',
  })
  assert.deepEqual(result, {
    registered: true,
    shortcut: COMPUTER_HOST_EMERGENCY_SHORTCUT,
    label: '⌘⌥⇧Esc',
  })
  registered.get(COMPUTER_HOST_EMERGENCY_SHORTCUT)()
  assert.equal(stops, 1)

  unregisterComputerHostEmergencyShortcut({
    unregister(accelerator) {
      registered.delete(accelerator)
    },
  })
  assert.equal(registered.size, 0)
})

test('shortcut registration failures log and never throw into startup', () => {
  const warnings = []
  const denied = registerComputerHostEmergencyShortcut({
    globalShortcut: { register: () => false },
    onEmergencyStop: () => {},
    platform: 'darwin',
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
  })
  assert.equal(denied.registered, false)
  assert.match(warnings[0] ?? '', /⌘⌥⇧Esc/)
  assert.match(warnings[0] ?? '', /failed to register/)

  const thrown = registerComputerHostEmergencyShortcut({
    globalShortcut: {
      register() {
        throw new Error('boom')
      },
    },
    onEmergencyStop: () => {},
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
  })
  assert.equal(thrown.registered, false)
  assert.equal(thrown.reason, 'boom')
  assert.match(warnings.at(-1) ?? '', /boom/)
})
