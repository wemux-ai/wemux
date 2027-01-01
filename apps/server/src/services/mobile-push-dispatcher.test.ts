import assert from 'node:assert/strict'
import test from 'node:test'
import type { MobilePushNotificationPayload } from '@shared/mobile-push'
import {
  dispatchMobilePushEvent,
  dispatchMobilePushTest,
  notifyMobilePushEvent,
} from './mobile-push-dispatcher'
import type { MobilePushDevice, MobilePushProvider, MobilePushSendResult } from './mobile-push-providers'

class FakeMobileProvider implements MobilePushProvider {
  readonly platform: 'ios' | 'android'
  readonly received: Array<{ device: MobilePushDevice; notification: MobilePushNotificationPayload }> = []
  result: MobilePushSendResult = { ok: true }
  throwOnSend = false

  constructor(platform: 'ios' | 'android') {
    this.platform = platform
  }

  async send(device: MobilePushDevice, notification: MobilePushNotificationPayload): Promise<MobilePushSendResult> {
    this.received.push({ device, notification })
    if (this.throwOnSend) throw new Error('boom')
    return this.result
  }
}

const iosDevice: MobilePushDevice = { id: 'dt-ios', userId: 'user-1', platform: 'ios', token: 'ios-token-123' }
const androidDevice: MobilePushDevice = { id: 'dt-android', userId: 'user-1', platform: 'android', token: 'android-token-123' }

test('dispatchMobilePushEvent routes each device to its platform provider and never includes message content', async () => {
  const ios = new FakeMobileProvider('ios')
  const android = new FakeMobileProvider('android')
  const result = await dispatchMobilePushEvent({
    eventType: 'bot.completed',
    userId: 'user-1',
    sessionId: 'session-1',
    eventId: 'turn-9',
  }, {
    listDevices: async () => [iosDevice, androidDevice],
    providers: [ios, android],
  })
  assert.equal(result.total, 2)
  assert.equal(result.delivered, 2)
  assert.equal(result.failed, 0)
  assert.equal(result.pruned, 0)
  assert.deepEqual(result.errors, [])
  assert.equal(ios.received.length, 1)
  assert.equal(android.received.length, 1)
  const notification = ios.received[0]!.notification
  assert.deepEqual(Object.keys(notification).sort(), ['body', 'collapseId', 'eventType', 'idempotencyKey', 'route', 'title'])
  assert.equal(notification.route, '/chat?sessionId=session-1')
  assert.equal(notification.title, 'Bot 已完成')
  assert.equal('userId' in notification, false)
})

test('dispatchMobilePushEvent reports provider-not-configured without throwing when one platform has no credentials', async () => {
  const ios = new FakeMobileProvider('ios')
  const result = await dispatchMobilePushEvent({
    eventType: 'node.offline',
    userId: 'user-1',
    nodeId: 'executor-1',
  }, {
    listDevices: async () => [iosDevice, androidDevice],
    providers: [ios],
  })
  assert.equal(result.delivered, 1)
  assert.equal(result.failed, 1)
  assert.deepEqual(result.errors, ['android:provider-not-configured'])
})

test('dispatchMobilePushEvent skips silently when the user has no registered devices', async () => {
  const ios = new FakeMobileProvider('ios')
  const result = await dispatchMobilePushEvent({
    eventType: 'approval.pending',
    userId: 'user-1',
    computerId: 'computer-1',
    approvalId: 'approval-1',
  }, {
    listDevices: async () => [],
    providers: [ios],
  })
  assert.equal(result.total, 0)
  assert.equal(result.delivered, 0)
  assert.equal(ios.received.length, 0)
})

test('dispatchMobilePushEvent prunes permanently invalid tokens through the owner-scoped delete hook', async () => {
  const ios = new FakeMobileProvider('ios')
  ios.result = { ok: false, error: 'invalid-token', invalidToken: true }
  const deleted: Array<{ userId: string; deviceId: string }> = []
  const result = await dispatchMobilePushEvent({
    eventType: 'approval.pending',
    userId: 'user-1',
    computerId: 'computer-1',
    approvalId: 'approval-1',
  }, {
    listDevices: async () => [iosDevice],
    providers: [ios],
    deleteDevice: async (userId, deviceId) => {
      deleted.push({ userId, deviceId })
      return true
    },
  })
  assert.equal(result.failed, 1)
  assert.equal(result.pruned, 1)
  assert.deepEqual(result.errors, ['ios:invalid-token'])
  assert.deepEqual(deleted, [{ userId: 'user-1', deviceId: 'dt-ios' }])
})

test('dispatchMobilePushEvent continues on provider failures and throwing providers', async () => {
  const ios = new FakeMobileProvider('ios')
  ios.throwOnSend = true
  const android = new FakeMobileProvider('android')
  android.result = { ok: false, error: 'fcm-503' }
  const result = await dispatchMobilePushEvent({
    eventType: 'node.offline',
    userId: 'user-1',
    nodeId: 'executor-1',
  }, {
    listDevices: async () => [iosDevice, androidDevice],
    providers: [ios, android],
  })
  assert.equal(result.delivered, 0)
  assert.equal(result.failed, 2)
  assert.deepEqual(result.errors, ['ios:send-failed', 'android:fcm-503'])
})

test('dispatchMobilePushEvent degrades to an error summary when device lookup or dispatch throws', async () => {
  const warnings: string[] = []
  const lookupFailed = await dispatchMobilePushEvent({
    eventType: 'node.offline',
    userId: 'user-1',
    nodeId: 'executor-1',
  }, {
    listDevices: async () => { throw new Error('db down') },
    warn: (code) => warnings.push(code),
  })
  assert.equal(lookupFailed.delivered, 0)
  assert.equal(lookupFailed.skipped, 1)
  assert.deepEqual(lookupFailed.errors, ['device-lookup-failed'])
  assert.deepEqual(warnings, ['device-lookup-failed'])

  const emptyUser = await dispatchMobilePushEvent({
    eventType: 'node.offline',
    userId: '  ',
    nodeId: 'executor-1',
  }, { listDevices: async () => [iosDevice], providers: [] })
  assert.equal(emptyUser.skipped, 1)
})

test('dispatchMobilePushTest sends a fixed connectivity notification through configured providers', async () => {
  const ios = new FakeMobileProvider('ios')
  const result = await dispatchMobilePushTest('user-1', {
    listDevices: async () => [iosDevice],
    providers: [ios],
  })
  assert.equal(result.delivered, 1)
  assert.equal(ios.received[0]!.notification.title, 'Wemux 测试通知')
  assert.equal(ios.received[0]!.notification.route, '/dashboard')
})

test('notifyMobilePushEvent is fire-and-forget and swallows lookup failures', async () => {
  notifyMobilePushEvent({
    eventType: 'bot.completed',
    userId: 'user-1',
    sessionId: 'session-1',
  }, {
    listDevices: async () => { throw new Error('db down') },
    warn: () => {},
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
})
