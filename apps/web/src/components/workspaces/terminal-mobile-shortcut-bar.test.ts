import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TERMINAL_MOBILE_SHORTCUT_KEYS,
  TERMINAL_MOBILE_SHORTCUT_SEQUENCES,
  resolveTerminalMobileShortcutSequence,
  submitTerminalMobileShortcut,
} from './terminal-mobile-shortcut-bar'

test('terminal mobile shortcut sequences match raw terminal control codes', () => {
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES['ctrl-c'], '\x03')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES.tab, '\t')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES.escape, '\x1b')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-up'], '\x1b[A')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-down'], '\x1b[B')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-left'], '\x1b[D')
  assert.equal(TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-right'], '\x1b[C')

  assert.equal(resolveTerminalMobileShortcutSequence('ctrl-c'), '\x03')
  assert.equal(resolveTerminalMobileShortcutSequence('tab'), '\t')
  assert.equal(resolveTerminalMobileShortcutSequence('escape'), '\x1b')
  assert.equal(resolveTerminalMobileShortcutSequence('arrow-up'), '\x1b[A')
  assert.equal(resolveTerminalMobileShortcutSequence('arrow-down'), '\x1b[B')
  assert.equal(resolveTerminalMobileShortcutSequence('arrow-left'), '\x1b[D')
  assert.equal(resolveTerminalMobileShortcutSequence('arrow-right'), '\x1b[C')
})

test('terminal mobile shortcut keys expose every non-paste sequence action', () => {
  assert.deepEqual(
    TERMINAL_MOBILE_SHORTCUT_KEYS.map((key) => key.action),
    ['ctrl-c', 'tab', 'escape', 'arrow-up', 'arrow-down', 'arrow-left', 'arrow-right'],
  )
  for (const key of TERMINAL_MOBILE_SHORTCUT_KEYS) {
    assert.equal(key.sequence, TERMINAL_MOBILE_SHORTCUT_SEQUENCES[key.action])
    assert.ok(key.labelZh)
    assert.ok(key.labelEn)
    assert.ok(key.ariaLabelZh)
    assert.ok(key.ariaLabelEn)
  }
})

test('submitTerminalMobileShortcut sends raw sequences for non-paste actions', async () => {
  const sent: string[] = []
  const result = await submitTerminalMobileShortcut({
    action: 'arrow-up',
    sendInput: (input) => {
      sent.push(input)
    },
  })
  assert.equal(result, true)
  assert.deepEqual(sent, ['\x1b[A'])

  const failed = await submitTerminalMobileShortcut({
    action: 'ctrl-c',
    sendInput: () => false,
  })
  assert.equal(failed, false)
})

test('submitTerminalMobileShortcut paste reads clipboard and sends its contents', async () => {
  const sent: string[] = []
  let clipboardCalls = 0
  const result = await submitTerminalMobileShortcut({
    action: 'paste',
    sendInput: (input) => {
      sent.push(input)
      return true
    },
    readClipboardText: async () => {
      clipboardCalls += 1
      return 'echo hello\n'
    },
  })
  assert.equal(result, true)
  assert.equal(clipboardCalls, 1)
  assert.deepEqual(sent, ['echo hello\n'])

  const sendFailed = await submitTerminalMobileShortcut({
    action: 'paste',
    sendInput: () => false,
    readClipboardText: async () => 'ignored',
  })
  assert.equal(sendFailed, false)
})

test('submitTerminalMobileShortcut paste handles empty clipboard and clipboard errors gracefully', async () => {
  const sent: string[] = []
  let emptyCalls = 0
  let errorCalls = 0

  const emptyResult = await submitTerminalMobileShortcut({
    action: 'paste',
    sendInput: (input) => {
      sent.push(input)
    },
    readClipboardText: async () => '',
    onClipboardEmpty: () => {
      emptyCalls += 1
    },
    onClipboardError: () => {
      errorCalls += 1
    },
  })
  assert.equal(emptyResult, false)
  assert.equal(emptyCalls, 1)
  assert.equal(errorCalls, 0)
  assert.deepEqual(sent, [])

  const failure = new Error('permission denied')
  const errorSent: string[] = []
  let capturedError: unknown
  const errorResult = await submitTerminalMobileShortcut({
    action: 'paste',
    sendInput: (input) => {
      errorSent.push(input)
    },
    readClipboardText: async () => {
      throw failure
    },
    onClipboardEmpty: () => {
      emptyCalls += 1
    },
    onClipboardError: (error) => {
      errorCalls += 1
      capturedError = error
    },
  })
  assert.equal(errorResult, false)
  assert.equal(emptyCalls, 1)
  assert.equal(errorCalls, 1)
  assert.equal(capturedError, failure)
  assert.deepEqual(errorSent, [])
})
