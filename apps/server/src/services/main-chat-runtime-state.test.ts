import assert from 'node:assert/strict'
import test from 'node:test'
import {
  bindMainChatExecutionAbortSignal,
  isMainChatExecutionActive,
  stopMainChatExecution,
} from './main-chat-runtime-state'

test('stopMainChatExecution aborts the bound signal with user_stop', () => {
  const binding = bindMainChatExecutionAbortSignal({
    userId: 'user-1',
    sessionId: 'session-1',
  })

  assert.equal(stopMainChatExecution({ userId: 'user-1', sessionId: 'session-1' }), true)
  assert.equal(binding.signal.aborted, true)
  assert.equal(binding.signal.reason, 'user_stop')

  binding.cleanup()
  assert.equal(stopMainChatExecution({ userId: 'user-1', sessionId: 'session-1' }), false)
})

test('isMainChatExecutionActive tracks active execution lifecycle per session', () => {
  assert.equal(isMainChatExecutionActive('session-active'), false)

  const first = bindMainChatExecutionAbortSignal({
    userId: 'user-a',
    sessionId: 'session-active',
  })
  assert.equal(isMainChatExecutionActive('session-active'), true)
  assert.equal(isMainChatExecutionActive('session-other'), false)

  const second = bindMainChatExecutionAbortSignal({
    userId: 'user-b',
    sessionId: 'session-active',
  })
  first.cleanup()
  assert.equal(isMainChatExecutionActive('session-active'), true)

  second.cleanup()
  assert.equal(isMainChatExecutionActive('session-active'), false)

  // Cleanup is idempotent and never decrements another execution's count.
  first.cleanup()
  assert.equal(isMainChatExecutionActive('session-active'), false)
})

test('upstream abort does not mark execution inactive until cleanup', () => {
  const upstream = new AbortController()
  const binding = bindMainChatExecutionAbortSignal({
    userId: 'user-upstream',
    sessionId: 'session-upstream',
    upstreamSignal: upstream.signal,
  })

  upstream.abort('network')
  assert.equal(binding.signal.aborted, true)
  assert.equal(isMainChatExecutionActive('session-upstream'), true)

  binding.cleanup()
  assert.equal(isMainChatExecutionActive('session-upstream'), false)
})
