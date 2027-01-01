import assert from 'node:assert/strict'
import test from 'node:test'
import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from 'node:crypto'
import { MOBILE_PUSH_COPY, type MobilePushNotificationPayload } from '@shared/mobile-push'
import {
  ApnsPushProvider,
  FcmPushProvider,
  resetMobilePushAuthCachesForTests,
  resolveApnsConfig,
  resolveDefaultMobilePushProviders,
  resolveFcmConfig,
  signApnsProviderJwt,
  signGoogleServiceAccountJwt,
  type ApnsTransportRequest,
  type FcmFetch,
} from './mobile-push-providers'

const decodeJwtPart = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>

const verifyJwtSignature = (token: string, publicKeyPem: string, algorithm: 'sha256' | 'RSA-SHA256') => {
  const [header, payload, signature] = token.split('.')
  assert.ok(header && payload && signature)
  const verified = cryptoVerify(
    algorithm,
    Buffer.from(`${header}.${payload}`),
    { key: publicKeyPem, ...(algorithm === 'sha256' ? { dsaEncoding: 'ieee-p1363' as const } : {}) },
    Buffer.from(signature, 'base64url'),
  )
  assert.equal(verified, true)
  return { header: decodeJwtPart(header), payload: decodeJwtPart(payload) }
}

const sampleNotification: MobilePushNotificationPayload = {
  eventType: 'approval.pending',
  title: MOBILE_PUSH_COPY['approval.pending'].title,
  body: MOBILE_PUSH_COPY['approval.pending'].body,
  route: '/computers/computer-1?approvalId=approval-2',
  idempotencyKey: 'mobile-push:approval.pending:approval-2',
  collapseId: 'wemux.approval.pending',
}

const sampleDevice = {
  id: 'dt-1',
  userId: 'user-1',
  platform: 'ios' as const,
  token: 'abc123devicetoken',
}

test('resolveApnsConfig returns null for missing or invalid credentials and parses escaped PEM newlines', () => {
  assert.equal(resolveApnsConfig({}), null)
  assert.equal(resolveApnsConfig({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: 'not-a-key',
  }), null)

  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const config = resolveApnsConfig({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
    WEMUX_APNS_ENVIRONMENT: 'sandbox',
  })
  assert.ok(config)
  assert.equal(config?.bundleId, 'ai.wemux.app')
  assert.equal(config?.environment, 'sandbox')
  assert.equal(config?.host, 'api.sandbox.push.apple.com')
  assert.equal(resolveApnsConfig({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: pem,
    WEMUX_APNS_BUNDLE_ID: 'ai.wemux.app.custom',
  })?.bundleId, 'ai.wemux.app.custom')
})

test('resolveFcmConfig parses raw/base64 service account JSON and falls back to individual env vars', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const serviceAccount = JSON.stringify({
    project_id: 'wemux-prod',
    client_email: 'push@wemux-prod.iam.gserviceaccount.com',
    private_key: pem,
  })
  const fromRaw = resolveFcmConfig({ WEMUX_FCM_SERVICE_ACCOUNT_JSON: serviceAccount })
  assert.equal(fromRaw?.projectId, 'wemux-prod')
  assert.equal(fromRaw?.tokenUri, 'https://oauth2.googleapis.com/token')

  const fromBase64 = resolveFcmConfig({
    WEMUX_FCM_SERVICE_ACCOUNT_JSON: Buffer.from(serviceAccount).toString('base64'),
  })
  assert.equal(fromBase64?.clientEmail, 'push@wemux-prod.iam.gserviceaccount.com')

  const fromParts = resolveFcmConfig({
    WEMUX_FCM_PROJECT_ID: 'wemux-prod',
    WEMUX_FCM_CLIENT_EMAIL: 'push@wemux-prod.iam.gserviceaccount.com',
    WEMUX_FCM_PRIVATE_KEY: pem,
  })
  assert.equal(fromParts?.projectId, 'wemux-prod')

  assert.equal(resolveFcmConfig({ WEMUX_FCM_SERVICE_ACCOUNT_JSON: '{broken' }), null)
  assert.equal(resolveFcmConfig({ WEMUX_FCM_PROJECT_ID: 'wemux-prod' }), null)
})

test('APNs provider signs an ES256 provider JWT and sends only fixed alert copy plus route metadata', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const config = resolveApnsConfig({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: privateKeyPem,
  })
  assert.ok(config)

  const requests: ApnsTransportRequest[] = []
  const provider = new ApnsPushProvider(config!, {
    now: () => 1_800_000_000_000,
    transport: async (request) => {
      requests.push(request)
      return { status: 200 }
    },
  })
  const result = await provider.send(sampleDevice, sampleNotification)
  assert.deepEqual(result, { ok: true })
  assert.equal(requests.length, 1)
  const request = requests[0]!
  assert.equal(request.host, 'api.push.apple.com')
  assert.equal(request.path, '/3/device/abc123devicetoken')
  assert.equal(request.headers['apns-topic'], 'ai.wemux.app')
  assert.equal(request.headers['apns-push-type'], 'alert')
  assert.equal(request.headers['apns-priority'], '10')
  assert.equal(request.headers['apns-collapse-id'], 'wemux.approval.pending')
  assert.equal(request.timeoutMs, 10_000)

  const jwt = request.headers.authorization?.replace(/^bearer /, '') ?? ''
  const verified = verifyJwtSignature(jwt, publicKeyPem, 'sha256')
  assert.equal(verified.header.alg, 'ES256')
  assert.equal(verified.header.kid, 'KEY1234567')
  assert.equal(verified.payload.iss, 'TEAM123456')

  const body = JSON.parse(request.body) as Record<string, unknown>
  assert.deepEqual(Object.keys(body).sort(), ['aps', 'eventType', 'idempotencyKey', 'route'])
  assert.deepEqual(body.aps, {
    alert: { title: MOBILE_PUSH_COPY['approval.pending'].title, body: MOBILE_PUSH_COPY['approval.pending'].body },
    sound: 'default',
    'thread-id': 'wemux.approval.pending',
  })
  assert.equal(body.route, sampleNotification.route)
  assert.equal(body.eventType, 'approval.pending')
})

test('APNs provider maps 410/Unregistered to invalidToken and omits response bodies/tokens from errors', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const config = resolveApnsConfig({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  })
  assert.ok(config)

  const expired = new ApnsPushProvider(config!, { transport: async () => ({ status: 410, body: JSON.stringify({ reason: 'Unregistered' }) }) })
  const expiredResult = await expired.send(sampleDevice, sampleNotification)
  assert.equal(expiredResult.ok, false)
  assert.equal(expiredResult.invalidToken, true)
  assert.equal(expiredResult.error, 'invalid-token')

  const failed = new ApnsPushProvider(config!, { transport: async () => ({ status: 503, body: 'internal detail with token abc123devicetoken' }) })
  const failedResult = await failed.send(sampleDevice, sampleNotification)
  assert.equal(failedResult.ok, false)
  assert.ok(!failedResult.invalidToken)
  assert.equal(failedResult.error, 'apns-503')
  assert.equal(JSON.stringify(failedResult).includes('abc123devicetoken'), false)

  const throwing = new ApnsPushProvider(config!, { transport: async () => { throw new Error('socket hang up') } })
  assert.deepEqual(await throwing.send(sampleDevice, sampleNotification), { ok: false, error: 'apns-request-failed' })
})

test('FCM provider exchanges a service-account JWT for an OAuth token and sends HTTP v1 payload without secrets', async () => {
  resetMobilePushAuthCachesForTests()
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const config = resolveFcmConfig({
    WEMUX_FCM_PROJECT_ID: 'wemux-prod',
    WEMUX_FCM_CLIENT_EMAIL: 'push@wemux-prod.iam.gserviceaccount.com',
    WEMUX_FCM_PRIVATE_KEY: privateKeyPem,
  })
  assert.ok(config)

  const calls: Array<{ url: string; init: { method: string; headers: Record<string, string>; body: string } }> = []
  const fakeFetch: FcmFetch = async (url, init) => {
    calls.push({ url, init })
    if (url === config!.tokenUri) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'oauth-access-token', expires_in: 3600 }) }
    }
    return { ok: true, status: 200, json: async () => ({ name: 'projects/wemux-prod/messages/1' }) }
  }
  const provider = new FcmPushProvider(config!, { fetch: fakeFetch, now: () => 1_800_000_000_000 })
  const result = await provider.send({ ...sampleDevice, platform: 'android' }, sampleNotification)
  assert.deepEqual(result, { ok: true })
  assert.equal(calls.length, 2)

  const tokenCall = calls[0]!
  assert.equal(tokenCall.url, 'https://oauth2.googleapis.com/token')
  assert.match(tokenCall.init.body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/)
  const assertion = decodeURIComponent(tokenCall.init.body.split('assertion=')[1] ?? '')
  const verified = verifyJwtSignature(assertion, publicKeyPem, 'RSA-SHA256')
  assert.equal(verified.header.alg, 'RS256')
  assert.equal(verified.payload.iss, 'push@wemux-prod.iam.gserviceaccount.com')
  assert.equal(verified.payload.scope, 'https://www.googleapis.com/auth/firebase.messaging')

  const sendCall = calls[1]!
  assert.equal(sendCall.url, 'https://fcm.googleapis.com/v1/projects/wemux-prod/messages:send')
  assert.equal(sendCall.init.headers.authorization, 'Bearer oauth-access-token')
  const body = JSON.parse(sendCall.init.body) as { message: Record<string, unknown> }
  assert.deepEqual(Object.keys(body.message).sort(), ['android', 'data', 'notification', 'token'])
  assert.deepEqual(body.message.notification, {
    title: MOBILE_PUSH_COPY['approval.pending'].title,
    body: MOBILE_PUSH_COPY['approval.pending'].body,
  })
  assert.deepEqual(body.message.data, {
    route: sampleNotification.route,
    eventType: 'approval.pending',
    idempotencyKey: sampleNotification.idempotencyKey,
  })
  assert.equal(body.message.token, 'abc123devicetoken')
  assert.equal(JSON.stringify(body).includes('oauth-access-token'), false)
  assert.equal(JSON.stringify(body).includes('PRIVATE KEY'), false)
  assert.deepEqual((body.message.android as Record<string, unknown>).notification, {
    channel_id: 'wemux_events',
    tag: 'wemux.approval.pending',
    sound: 'default',
  })
})

test('FCM provider marks 404/UNREGISTERED as invalidToken and refreshes once on 401', async () => {
  resetMobilePushAuthCachesForTests()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const config = resolveFcmConfig({
    WEMUX_FCM_PROJECT_ID: 'wemux-prod',
    WEMUX_FCM_CLIENT_EMAIL: 'push@wemux-prod.iam.gserviceaccount.com',
    WEMUX_FCM_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  })
  assert.ok(config)

  let tokenCalls = 0
  let sendCalls = 0
  const unregisteredFetch: FcmFetch = async (url) => {
    if (url === config!.tokenUri) {
      tokenCalls += 1
      return { ok: true, status: 200, json: async () => ({ access_token: `token-${tokenCalls}`, expires_in: 3600 }) }
    }
    sendCalls += 1
    if (sendCalls === 1) {
      return { ok: false, status: 401, json: async () => ({ error: { status: 'UNAUTHENTICATED' } }) }
    }
    return { ok: false, status: 404, json: async () => ({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }) }
  }
  const provider = new FcmPushProvider(config!, { fetch: unregisteredFetch, now: () => 1_800_000_000_000 })
  const result = await provider.send({ ...sampleDevice, platform: 'android' }, sampleNotification)
  assert.equal(result.ok, false)
  assert.equal(result.invalidToken, true)
  assert.equal(result.error, 'invalid-token')
  assert.equal(tokenCalls, 2)
  assert.equal(sendCalls, 2)

  resetMobilePushAuthCachesForTests()
  const oauthFailed = new FcmPushProvider(config!, {
    fetch: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    now: () => 1_800_000_000_000,
  })
  const unauthorized = await oauthFailed.send({ ...sampleDevice, platform: 'android' }, sampleNotification)
  assert.equal(unauthorized.ok, false)
  assert.equal(unauthorized.error, 'fcm-oauth-403')
})

test('resolveDefaultMobilePushProviders only includes platforms with complete credentials', () => {
  assert.deepEqual(resolveDefaultMobilePushProviders({}), [])
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const providers = resolveDefaultMobilePushProviders({
    WEMUX_APNS_TEAM_ID: 'TEAM123456',
    WEMUX_APNS_KEY_ID: 'KEY1234567',
    WEMUX_APNS_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  })
  assert.deepEqual(providers.map((provider) => provider.platform), ['ios'])
})

test('JWT signing helpers produce verifiable tokens with the expected claims', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ecToken = signApnsProviderJwt({
    teamId: 'TEAM123456',
    keyId: 'KEY1234567',
    privateKeyPem: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }, 1_800_000_000)
  const ecVerified = verifyJwtSignature(ecToken, ec.publicKey.export({ type: 'spki', format: 'pem' }).toString(), 'sha256')
  assert.equal(ecVerified.payload.iat, 1_800_000_000)

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const rsaToken = signGoogleServiceAccountJwt({
    clientEmail: 'push@example.test',
    privateKeyPem: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    tokenUri: 'https://oauth2.googleapis.com/token',
  }, 1_800_000_000)
  const rsaVerified = verifyJwtSignature(rsaToken, rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(), 'RSA-SHA256')
  assert.equal(rsaVerified.payload.exp, 1_800_003_600)
})
