import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createMobilePushController,
  extractNotificationResponseRoute,
  normalizeMobilePushRoute,
  parseMobilePushNotificationRoute,
  toMobilePushDeepLink,
  type MobilePushNativeDeps,
} from '../src/push-notifications.ts'

type FetchCall = { url: string; init: { method: string; headers: Record<string, string>; body?: string } }

const createDeps = (overrides: Partial<MobilePushNativeDeps> = {}) => {
  const calls: FetchCall[] = []
  const delivered: string[] = []
  const responses: Array<{ ok: boolean; status: number; json: () => Promise<unknown> }> = []
  const deps: MobilePushNativeDeps = {
    platform: 'ios',
    getPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
    requestPermissionsAsync: async () => ({ granted: true }),
    getDevicePushTokenAsync: async () => ({ data: 'abcdef1234567890abcdef' }),
    fetch: async (url, init) => {
      calls.push({ url, init })
      return responses.shift() ?? { ok: true, status: 201, json: async () => ({ token: { id: 'dt-1', platform: 'ios' } }) }
    },
    deliverRoute: (route) => { delivered.push(route) },
    ...overrides,
  }
  return { deps, calls, delivered, responses }
}

const registerArgs = { apiBaseUrl: 'https://wemux.ai/', accessToken: 'session-token-1' }

test('route validation and deep-link conversion only allow internal allow-listed routes', () => {
  assert.equal(normalizeMobilePushRoute('/chat?sessionId=s-1'), '/chat?sessionId=s-1')
  assert.equal(normalizeMobilePushRoute('/computers/c-1?approvalId=a-1'), '/computers/c-1?approvalId=a-1')
  assert.equal(normalizeMobilePushRoute('/execution?nodeId=n-1'), '/execution?nodeId=n-1')
  assert.equal(normalizeMobilePushRoute('/drive?approvals=1'), '/drive?approvals=1')
  assert.equal(normalizeMobilePushRoute('https://evil.example/chat'), null)
  assert.equal(normalizeMobilePushRoute('javascript:alert(1)'), null)
  assert.equal(normalizeMobilePushRoute('//evil.example/chat'), null)
  assert.equal(normalizeMobilePushRoute('/chat/../settings'), null)
  assert.equal(normalizeMobilePushRoute('/admin'), null)
  assert.equal(normalizeMobilePushRoute('/chat?sessionId=a b'), null)
  assert.equal(toMobilePushDeepLink('/chat?sessionId=s-1'), 'wemux:///chat?sessionId=s-1')
  assert.equal(toMobilePushDeepLink('/admin'), null)
  assert.equal(parseMobilePushNotificationRoute({ route: '/execution?nodeId=n-1' }), '/execution?nodeId=n-1')
  assert.equal(parseMobilePushNotificationRoute({ route: 'https://evil.example' }), null)
})

test('push_register requests permission when needed and posts the native token with bearer auth', async () => {
  const h = createDeps({
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
    requestPermissionsAsync: async () => ({ granted: true }),
  })
  const controller = createMobilePushController(h.deps)
  const result = await controller.handleBridgeCommand('push_register', registerArgs)
  assert.deepEqual(result, { registered: true, platform: 'ios', id: 'dt-1' })
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0]!.url, 'https://wemux.ai/api/device-tokens')
  assert.equal(h.calls[0]!.init.method, 'POST')
  assert.equal(h.calls[0]!.init.headers.authorization, 'Bearer session-token-1')
  assert.deepEqual(JSON.parse(h.calls[0]!.init.body ?? '{}'), { platform: 'ios', token: 'abcdef1234567890abcdef' })

  const again = await controller.handleBridgeCommand('push_register', registerArgs)
  assert.deepEqual(again, { registered: true, platform: 'ios', id: 'dt-1' })
  assert.equal(h.calls.length, 1)
})

test('push_register degrades gracefully when permission is denied or token retrieval fails', async () => {
  const denied = createDeps({
    getPermissionsAsync: async () => ({ granted: false, canAskAgain: false }),
    requestPermissionsAsync: async () => ({ granted: true }),
  })
  const deniedController = createMobilePushController(denied.deps)
  assert.deepEqual(await deniedController.handleBridgeCommand('push_register', registerArgs), { registered: false, reason: 'permission_denied' })
  assert.equal(denied.calls.length, 0)

  const noToken = createDeps({
    getDevicePushTokenAsync: async () => { throw new Error('no APNs token on simulator') },
  })
  const noTokenController = createMobilePushController(noToken.deps)
  assert.deepEqual(await noTokenController.handleBridgeCommand('push_register', registerArgs), { registered: false, reason: 'token_unavailable' })
  assert.equal(noToken.calls.length, 0)

  const missingAuth = createDeps()
  const missingAuthController = createMobilePushController(missingAuth.deps)
  assert.deepEqual(await missingAuthController.handleBridgeCommand('push_register', { apiBaseUrl: 'https://wemux.ai' }), { registered: false, reason: 'missing_auth' })
})

test('push_register reports server/network failures without leaking the token', async () => {
  const h = createDeps()
  h.responses.push({ ok: false, status: 401, json: async () => ({ message: '未登录' }) })
  const controller = createMobilePushController(h.deps)
  const failed = await controller.handleBridgeCommand('push_register', registerArgs)
  assert.deepEqual(failed, { registered: false, reason: 'register_failed', status: 401 })
  assert.equal(JSON.stringify(failed).includes('abcdef1234567890abcdef'), false)

  const network = createDeps({ fetch: async () => { throw new Error('offline') } })
  const networkController = createMobilePushController(network.deps)
  assert.deepEqual(await networkController.handleBridgeCommand('push_register', registerArgs), { registered: false, reason: 'network_error' })
})

test('switching accounts or logging out unregisters the previous owner binding before registering', async () => {
  const h = createDeps()
  const controller = createMobilePushController(h.deps)
  await controller.handleBridgeCommand('push_register', registerArgs)
  assert.equal(h.calls.length, 1)

  await controller.handleBridgeCommand('push_register', { ...registerArgs, accessToken: 'session-token-2' })
  assert.equal(h.calls.length, 3)
  assert.equal(h.calls[1]!.init.method, 'DELETE')
  assert.equal(h.calls[1]!.url, 'https://wemux.ai/api/device-tokens/dt-1')
  assert.equal(h.calls[1]!.init.headers.authorization, 'Bearer session-token-1')
  assert.equal(h.calls[2]!.init.method, 'POST')
  assert.equal(h.calls[2]!.init.headers.authorization, 'Bearer session-token-2')

  await controller.handleBridgeCommand('push_unregister')
  assert.equal(h.calls.length, 4)
  assert.equal(h.calls[3]!.init.method, 'DELETE')
  assert.deepEqual(await controller.getStatus(), { platform: 'ios', permission: 'granted', registered: false })
})

test('push_unregister falls back to POST /unregister when no row id was returned', async () => {
  const h = createDeps()
  h.responses.push({ ok: true, status: 200, json: async () => ({ token: { platform: 'ios' } }) })
  h.responses.push({ ok: true, status: 200, json: async () => ({ removed: true }) })
  const controller = createMobilePushController({ ...h.deps, platform: 'android' })
  const registered = await controller.handleBridgeCommand('push_register', registerArgs)
  assert.deepEqual(registered, { registered: true, platform: 'android', id: '' })
  await controller.handleBridgeCommand('push_unregister')
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[1]!.url, 'https://wemux.ai/api/device-tokens/unregister')
  assert.equal(h.calls[1]!.init.method, 'POST')
  assert.deepEqual(JSON.parse(h.calls[1]!.init.body ?? '{}'), { token: 'abcdef1234567890abcdef' })
})

test('notification response clicks deliver validated routes once and fall back to /chat for invalid data', async () => {
  const h = createDeps()
  const controller = createMobilePushController(h.deps)
  const response = {
    notification: {
      request: {
        identifier: 'n-1',
        content: { data: { route: '/computers/computer-1?approvalId=approval-2' } },
      },
    },
  }
  assert.equal(controller.handleNotificationResponse(response), true)
  assert.equal(controller.handleNotificationResponse(response), false)
  assert.deepEqual(h.delivered, ['/computers/computer-1?approvalId=approval-2'])

  const invalid = {
    notification: { request: { identifier: 'n-2', content: { data: { route: 'https://evil.example' } } } },
  }
  assert.equal(controller.handleNotificationResponse(invalid), true)
  assert.equal(h.delivered[1], '/chat')
  assert.equal(extractNotificationResponseRoute(response), '/computers/computer-1?approvalId=approval-2')
  assert.equal(extractNotificationResponseRoute(invalid), null)
  assert.equal(extractNotificationResponseRoute(null), null)
})

test('token refresh re-registers with cached credentials and the new token', async () => {
  const h = createDeps()
  const controller = createMobilePushController(h.deps)
  await controller.handleBridgeCommand('push_register', registerArgs)
  await controller.refreshRegistration('zyxwvu9876543210zyxwvu')
  assert.equal(h.calls.length, 3)
  assert.equal(h.calls[1]!.init.method, 'DELETE')
  assert.deepEqual(JSON.parse(h.calls[2]!.init.body ?? '{}'), { platform: 'ios', token: 'zyxwvu9876543210zyxwvu' })
  assert.equal(h.calls[2]!.init.headers.authorization, 'Bearer session-token-1')
})

test('initialize creates the Android channel when provided and status reports unknown permission safely', async () => {
  let channelCalls = 0
  const h = createDeps({
    platform: 'android',
    ensureAndroidChannel: async () => { channelCalls += 1 },
    getPermissionsAsync: async () => { throw new Error('native unavailable') },
  })
  const controller = createMobilePushController(h.deps)
  await controller.initialize()
  assert.equal(channelCalls, 1)
  assert.deepEqual(await controller.getStatus(), { platform: 'android', permission: 'unknown', registered: false })
})
