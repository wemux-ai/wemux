import assert from 'node:assert/strict'
import test from 'node:test'
import {
  beginMainChatInteractionRequest,
  clearMainChatInteractionRegistryForTests,
  clearMainChatInteractionRequest,
  registerMainChatPendingInteraction,
  resolveMainChatInteractionDecisionStatus,
  resolveMainChatInteractionTarget,
  updateMainChatInteractionStatus,
} from './main-chat-interaction-registry'

test('main chat interaction registry resolves the current prompt target', () => {
  clearMainChatInteractionRegistryForTests()
  beginMainChatInteractionRequest({
    sessionId: 'session-1',
    executorId: 'executor-1',
    requestId: 'request-1',
  })
  registerMainChatPendingInteraction({
    sessionId: 'session-1',
    interaction: {
      id: 'interaction-1',
      type: 'permission',
      status: 'pending',
      title: '执行命令',
    },
  })

  assert.deepEqual(resolveMainChatInteractionTarget({
    sessionId: 'session-1',
    interactionId: 'interaction-1',
  }), {
    executorId: 'executor-1',
    requestId: 'request-1',
    interaction: {
      id: 'interaction-1',
      type: 'permission',
      status: 'pending',
      title: '执行命令',
    },
  })
})

test('main chat interaction status follows approve/reject semantics', () => {
  clearMainChatInteractionRegistryForTests()
  beginMainChatInteractionRequest({
    sessionId: 'session-2',
    executorId: 'executor-2',
    requestId: 'request-2',
  })
  registerMainChatPendingInteraction({
    sessionId: 'session-2',
    interaction: {
      id: 'interaction-2',
      type: 'permission',
      status: 'pending',
      title: '修改文件',
    },
  })

  assert.equal(resolveMainChatInteractionDecisionStatus('approve'), 'answered')
  assert.equal(resolveMainChatInteractionDecisionStatus('reject'), 'cancelled')
  assert.equal(updateMainChatInteractionStatus({
    sessionId: 'session-2',
    interactionId: 'interaction-2',
    status: 'answered',
  })?.status, 'answered')
})

test('main chat interaction registry clears only the matching prompt request', () => {
  clearMainChatInteractionRegistryForTests()
  beginMainChatInteractionRequest({
    sessionId: 'session-3',
    executorId: 'executor-3',
    requestId: 'request-3',
  })
  registerMainChatPendingInteraction({
    sessionId: 'session-3',
    interaction: {
      id: 'interaction-3',
      type: 'permission',
      status: 'pending',
      title: '执行命令',
    },
  })

  clearMainChatInteractionRequest({ sessionId: 'session-3', requestId: 'other-request' })
  assert.notEqual(resolveMainChatInteractionTarget({
    sessionId: 'session-3',
    interactionId: 'interaction-3',
  }), null)

  clearMainChatInteractionRequest({ sessionId: 'session-3', requestId: 'request-3' })
  assert.equal(resolveMainChatInteractionTarget({
    sessionId: 'session-3',
    interactionId: 'interaction-3',
  }), null)
})
