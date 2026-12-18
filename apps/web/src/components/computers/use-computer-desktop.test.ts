import assert from 'node:assert/strict'
import test from 'node:test'
import { detectWebCodecsH264Support } from './computer-desktop-protocol'
import { isTerminalJoinError } from './use-computer-desktop'

const errorWith = (props: Record<string, unknown>) => Object.assign(new Error('failed'), props)

test('hook join error classification stops on auth/owner/approval/not-implemented failures', () => {
  assert.equal(isTerminalJoinError(errorWith({ status: 403, code: 'computer_not_approved' })), true)
  assert.equal(isTerminalJoinError(errorWith({ status: 404, code: 'computer_not_found' })), true)
  assert.equal(isTerminalJoinError(errorWith({ status: 501, code: 'computer_desktop_not_implemented' })), true)
  assert.equal(isTerminalJoinError(errorWith({ status: 409, code: 'computer_offline' })), false)
  assert.equal(isTerminalJoinError(new Error('network unreachable')), false)
})

test('hook reconnect error classification keeps retrying transient host/offline states', () => {
  assert.equal(isTerminalJoinError(errorWith({ status: 409, code: 'computer_offline' })), false)
  assert.equal(isTerminalJoinError(errorWith({ code: 'remote_desktop_disabled' })), true)
  assert.equal(isTerminalJoinError(errorWith({ code: 'computer_gate_denied' })), true)
})

test('WebCodecs capability probe degrades safely when VideoDecoder is unavailable', async () => {
  const globals = globalThis as Record<string, unknown>
  const previous = globals.VideoDecoder
  try {
    delete globals.VideoDecoder
    assert.equal(await detectWebCodecsH264Support(), false)

    globals.VideoDecoder = {
      isConfigSupported: async (config: { codec: string }) => ({
        supported: config.codec === 'avc1.42E01E',
      }),
    }
    assert.equal(await detectWebCodecsH264Support(), true)
  } finally {
    if (previous === undefined) {
      delete globals.VideoDecoder
    } else {
      globals.VideoDecoder = previous
    }
  }
})
