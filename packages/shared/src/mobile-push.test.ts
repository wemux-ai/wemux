import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MOBILE_PUSH_COPY,
  MOBILE_PUSH_EVENT_TYPES,
  buildApprovalRoute,
  buildChatRoute,
  buildMobilePushNotification,
  buildNodeRoute,
  normalizeMobilePushRoute,
  parseMobilePushNotificationRoute,
  sanitizeMobilePushText,
  toMobilePushDeepLink,
} from './mobile-push'

test('builds fixed non-sensitive copy and deep links for all three mobile push events', () => {
  const bot = buildMobilePushNotification({
    eventType: 'bot.completed',
    userId: 'user-1',
    sessionId: 'session-abc',
    eventId: 'turn-1',
  })
  assert.equal(bot.eventType, 'bot.completed')
  assert.equal(bot.title, MOBILE_PUSH_COPY['bot.completed'].title)
  assert.equal(bot.body, MOBILE_PUSH_COPY['bot.completed'].body)
  assert.equal(bot.route, '/chat?sessionId=session-abc')
  assert.equal(bot.collapseId, 'wemux.bot.completed')
  assert.ok(bot.collapseId.length <= 64)

  const approval = buildMobilePushNotification({
    eventType: 'approval.pending',
    userId: 'user-1',
    computerId: 'computer-9',
    approvalId: 'approval-7',
  })
  assert.equal(approval.route, '/computers/computer-9?approvalId=approval-7')
  assert.equal(approval.title, '有待确认的操作')
  assert.equal(approval.idempotencyKey, 'mobile-push:approval.pending:approval-7')

  const driveApproval = buildMobilePushNotification({
    eventType: 'approval.pending',
    userId: 'user-1',
    target: 'drive',
    confirmationId: 'confirmation-5',
  })
  assert.equal(driveApproval.route, '/drive?approvals=1')
  assert.equal(driveApproval.title, '有待确认的操作')
  assert.equal(driveApproval.idempotencyKey, 'mobile-push:approval.pending:confirmation-5')

  const node = buildMobilePushNotification({
    eventType: 'node.offline',
    userId: 'user-1',
    nodeId: 'executor-3',
  })
  assert.equal(node.route, '/execution?nodeId=executor-3')
  assert.equal(node.idempotencyKey, 'mobile-push:node.offline:executor-3')
})

test('event types stay in sync with copy templates', () => {
  assert.deepEqual([...MOBILE_PUSH_EVENT_TYPES], ['bot.completed', 'approval.pending', 'node.offline'])
  for (const eventType of MOBILE_PUSH_EVENT_TYPES) {
    assert.ok(MOBILE_PUSH_COPY[eventType].title)
    assert.ok(MOBILE_PUSH_COPY[eventType].body)
  }
})

test('builders encode identifiers and fall back to safe routes when ids are missing or malformed', () => {
  assert.equal(buildChatRoute('a?b'), '/chat?sessionId=a%3Fb')
  assert.equal(buildChatRoute(''), '/chat')
  assert.equal(buildApprovalRoute('..', 'a'), '/computers')
  assert.equal(buildApprovalRoute('computer 1', 'approval-1'), '/computers')
  assert.equal(buildApprovalRoute('computer-1', 'approval-1'), '/computers/computer-1?approvalId=approval-1')
  assert.equal(buildNodeRoute(''), '/execution')

  const malformedApproval = buildMobilePushNotification({
    eventType: 'approval.pending',
    userId: 'user-1',
    computerId: '..',
    approvalId: 'approval-1',
  })
  assert.equal(malformedApproval.route, '/computers')
})

test('route validation only accepts allow-listed internal paths and safe queries', () => {
  assert.equal(normalizeMobilePushRoute('/chat?sessionId=s-1'), '/chat?sessionId=s-1')
  assert.equal(normalizeMobilePushRoute('/computers/c-1?approvalId=a-1'), '/computers/c-1?approvalId=a-1')
  assert.equal(normalizeMobilePushRoute('/execution?nodeId=n-1'), '/execution?nodeId=n-1')
  assert.equal(normalizeMobilePushRoute('/drive?approvals=1'), '/drive?approvals=1')
  assert.equal(normalizeMobilePushRoute('/workspace?workspaceId=w-1&workspaceSessionId=s-1'), '/workspace?workspaceId=w-1&workspaceSessionId=s-1')

  assert.equal(normalizeMobilePushRoute('https://evil.example/chat'), null)
  assert.equal(normalizeMobilePushRoute('//evil.example/chat'), null)
  assert.equal(normalizeMobilePushRoute('/chat/../settings'), null)
  assert.equal(normalizeMobilePushRoute('/admin'), null)
  assert.equal(normalizeMobilePushRoute('/chat\\evil'), null)
  assert.equal(normalizeMobilePushRoute('/chat?sessionId=a b'), null)
  assert.equal(normalizeMobilePushRoute('/chat?sessionId=a#frag'), null)
  assert.equal(normalizeMobilePushRoute('/chat/<script>'), null)
  assert.equal(normalizeMobilePushRoute(null), null)
  assert.equal(normalizeMobilePushRoute('x'.repeat(600)), null)
})

test('deep link conversion and notification data parsing round-trip internal routes', () => {
  assert.equal(toMobilePushDeepLink('/chat?sessionId=s-1'), 'wemux:///chat?sessionId=s-1')
  assert.equal(toMobilePushDeepLink('/computers/c-1?approvalId=a-1'), 'wemux:///computers/c-1?approvalId=a-1')
  assert.equal(toMobilePushDeepLink('/execution?nodeId=n-1'), 'wemux:///execution?nodeId=n-1')
  assert.equal(toMobilePushDeepLink('https://evil.example'), null)

  assert.equal(parseMobilePushNotificationRoute({ route: '/chat?sessionId=s-1' }), '/chat?sessionId=s-1')
  assert.equal(parseMobilePushNotificationRoute({ route: 'wemux:///chat' }), null)
  assert.equal(parseMobilePushNotificationRoute({ route: 42 }), null)
  assert.equal(parseMobilePushNotificationRoute(null), null)
})

test('sanitizeMobilePushText redacts credentials and control characters within bounds', () => {
  const result = sanitizeMobilePushText('token=sk-abcdefghijklmnop\nBearer secretvalue123456 <script>', 120)
  assert.equal(result.includes('sk-abcdefghijklmnop'), false)
  assert.equal(result.includes('secretvalue123456'), false)
  assert.equal(result.includes('\n'), false)
  assert.ok(result.length <= 120)
})
