import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearAllPendingInteractionsForTest,
  clearPromptInteractions,
  resolveDecision,
  waitForDecision,
} from './pending-interaction-wait'

test('waitForDecision resolves approved after control-plane approve', async () => {
  clearAllPendingInteractionsForTest()
  const pending = waitForDecision({ requestId: 'request-1', interactionId: 'interaction-1' })

  assert.equal(resolveDecision({
    requestId: 'request-1',
    interactionId: 'interaction-1',
    decision: 'approve',
  }), true)
  assert.equal(await pending, 'approved')
})

test('waitForDecision resolves rejected after control-plane reject', async () => {
  clearAllPendingInteractionsForTest()
  const pending = waitForDecision({ requestId: 'request-2', interactionId: 'interaction-2' })

  assert.equal(resolveDecision({
    requestId: 'request-2',
    interactionId: 'interaction-2',
    decision: 'reject',
  }), true)
  assert.equal(await pending, 'rejected')
})

test('waitForDecision rejects when the prompt is aborted', async () => {
  clearAllPendingInteractionsForTest()
  const controller = new AbortController()
  const pending = waitForDecision({
    requestId: 'request-3',
    interactionId: 'interaction-3',
    signal: controller.signal,
  })

  controller.abort()
  await assert.rejects(pending, (error) => {
    assert.equal(error instanceof Error, true)
    assert.equal((error as Error).name, 'AbortError')
    return true
  })
})

test('clearPromptInteractions releases waiters when the prompt ends', async () => {
  clearAllPendingInteractionsForTest()
  const pending = waitForDecision({ requestId: 'request-4', interactionId: 'interaction-4' })

  clearPromptInteractions('request-4')
  await assert.rejects(pending, /会话已结束/)
  assert.equal(resolveDecision({
    requestId: 'request-4',
    interactionId: 'interaction-4',
    decision: 'approve',
  }), false)
})
