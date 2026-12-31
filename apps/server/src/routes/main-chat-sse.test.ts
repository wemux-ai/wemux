import assert from 'node:assert/strict'
import test from 'node:test'
import { createDetachedMainChatSseResponse } from './main-chat-sse'
import {
  bindMainChatExecutionAbortSignal,
  stopMainChatExecution,
} from '../services/main-chat-runtime-state'

test('disconnecting the SSE client detaches output without aborting the background runner or skipping onFinally', async () => {
  const requestController = new AbortController()
  let releaseRunner!: () => void
  const runnerGate = new Promise<void>((resolve) => {
    releaseRunner = resolve
  })
  let runnerStarted = false
  let runnerFinished = false
  let sendAfterDetachError: unknown = null
  let finallyCalled = false

  const response = createDetachedMainChatSseResponse({
    requestSignal: requestController.signal,
    run: async (sendEvent) => {
      runnerStarted = true
      sendEvent({ type: 'status', content: 'started' })
      await runnerGate
      try {
        sendEvent({ type: 'delta', content: 'after-detach' })
      } catch (error) {
        sendAfterDetachError = error
      }
      runnerFinished = true
    },
    onFinally: () => {
      finallyCalled = true
    },
  })

  // The runner starts immediately, independent of whether anyone reads the stream.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(runnerStarted, true)

  // Simulate both server request abort and HTTP stream cancellation from a client disconnect.
  requestController.abort('client_disconnected')
  await response.body?.cancel()

  // Subsequent sendEvent calls from the still-running background job must be silent no-ops.
  releaseRunner()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(sendAfterDetachError, null)
  assert.equal(runnerFinished, true)
  assert.equal(finallyCalled, true)
})

test('explicit stopMainChatExecution still aborts the bound run with user_stop', async () => {
  const binding = bindMainChatExecutionAbortSignal({
    userId: 'user-stop',
    sessionId: 'session-stop',
  })
  let abortReason: unknown = null
  let finallyCalled = false
  const stopped = new Promise<void>((resolve) => {
    binding.signal.addEventListener('abort', () => {
      abortReason = binding.signal.reason
      resolve()
    }, { once: true })
  })

  createDetachedMainChatSseResponse({
    run: async (sendEvent) => {
      await stopped
      sendEvent({ type: 'error', content: 'stopped' })
    },
    onFinally: () => {
      finallyCalled = true
    },
  })

  assert.equal(stopMainChatExecution({ userId: 'user-stop', sessionId: 'session-stop' }), true)
  await stopped
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(abortReason, 'user_stop')
  assert.equal(finallyCalled, true)
  binding.cleanup()
})
