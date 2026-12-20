import assert from 'node:assert/strict'
import test from 'node:test'

import { computerApprovalService } from './computer-approval-service'
import { respondToMainChatInteraction } from './main-chat-interaction-service'

test('existing interaction respond fallback resolves pending computer-tool approvals with owner check', async () => {
  computerApprovalService.clearForTests()
  const created = await computerApprovalService.createApproval({
    computerId: 'computer-1',
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari', args: undefined },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  // Wrong user cannot resolve the computer approval through the chat interaction route.
  const forbidden = respondToMainChatInteraction({
    sessionId: 'session-1',
    interactionId: created.record.interactionId,
    decision: 'approve',
    userId: 'user-b',
  })
  assert.equal(forbidden.ok, false)
  if (!forbidden.ok) assert.equal(forbidden.status, 403)

  const wait = created.wait()
  const resolved = respondToMainChatInteraction({
    sessionId: 'session-1',
    interactionId: created.record.interactionId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.interaction?.status, 'answered')
    assert.match(resolved.interaction?.title ?? '', /Safari/)
  }
  const waited = await wait
  assert.equal(waited.decision, 'approve')
  computerApprovalService.clearForTests()
})
