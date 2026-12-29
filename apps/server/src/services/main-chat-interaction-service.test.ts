import assert from 'node:assert/strict'
import test from 'node:test'
import {
  beginMainChatInteractionRequest,
  clearMainChatInteractionRegistryForTests,
  registerMainChatPendingInteraction,
  resolveMainChatInteractionTarget,
} from './main-chat-interaction-registry'
import { respondToMainChatInteraction } from './main-chat-interaction-service'

test('workspace session interaction responds and forwards to the waiting worker request', async () => {
  clearMainChatInteractionRegistryForTests()
  beginMainChatInteractionRequest({
    sessionId: 'workspace-session-1',
    executorId: 'executor-workspace-1',
    requestId: 'request-workspace-1',
  })
  registerMainChatPendingInteraction({
    sessionId: 'workspace-session-1',
    interaction: {
      id: 'interaction-workspace-1',
      type: 'permission',
      status: 'pending',
      title: '执行 npm install',
    },
  })

  const forwarded: Array<{
    executorId: string
    requestId: string
    interactionId: string
    decision: 'approve' | 'reject'
  }> = []
  const result = await respondToMainChatInteraction({
    sessionId: 'workspace-session-1',
    interactionId: 'interaction-workspace-1',
    decision: 'approve',
    publishInteractionEvent: false,
    sendInteractionResponse: (executorId, payload) => {
      forwarded.push({ executorId, ...payload })
      return true
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.interaction?.status, 'answered')
  assert.deepEqual(forwarded, [{
    executorId: 'executor-workspace-1',
    requestId: 'request-workspace-1',
    interactionId: 'interaction-workspace-1',
    decision: 'approve',
  }])
  assert.equal(resolveMainChatInteractionTarget({
    sessionId: 'workspace-session-1',
    interactionId: 'interaction-workspace-1',
  })?.interaction.status, 'answered')
})

test('workspace session interaction reject marks the pending interaction cancelled', async () => {
  clearMainChatInteractionRegistryForTests()
  beginMainChatInteractionRequest({
    sessionId: 'workspace-session-2',
    executorId: 'executor-workspace-2',
    requestId: 'request-workspace-2',
  })
  registerMainChatPendingInteraction({
    sessionId: 'workspace-session-2',
    interaction: {
      id: 'interaction-workspace-2',
      type: 'approval',
      status: 'pending',
      title: '修改工作区文件',
    },
  })

  let forwardedDecision = ''
  const result = await respondToMainChatInteraction({
    sessionId: 'workspace-session-2',
    interactionId: 'interaction-workspace-2',
    decision: 'reject',
    publishInteractionEvent: false,
    sendInteractionResponse: (_executorId, payload) => {
      forwardedDecision = payload.decision
      return true
    },
  })

  assert.equal(result.ok, true)
  assert.equal(forwardedDecision, 'reject')
  assert.equal(result.interaction?.status, 'cancelled')
})
