// [INPUT]: Push device rows, fixed mobile push notification payloads, and optional APNs/FCM credentials from environment.
// [OUTPUT]: MobilePushProvider implementations for APNs (HTTP/2 + ES256 provider JWT) and FCM HTTP v1 (RS256 OAuth), plus config resolvers.
// [POS]: Server-side provider boundary for mobile push; missing credentials degrade to "provider-not-configured" without network calls.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createHash, createPrivateKey, sign as cryptoSign } from 'node:crypto'
import http2 from 'node:http2'
import type { MobilePushNotificationPayload, MobilePushPlatform } from '@shared/mobile-push'

export type MobilePushDevice = {
  id: string
  userId: string
  platform: MobilePushPlatform
  token: string
}

export type MobilePushSendResult = {
  ok: boolean
  error?: string
  /** True only for permanent token failures (APNs 410/BadDeviceToken, FCM UNREGISTERED/NOT_FOUND). */
  invalidToken?: boolean
}

export interface MobilePushProvider {
  readonly platform: MobilePushPlatform
  send(device: MobilePushDevice, notification: MobilePushNotificationPayload): Promise<MobilePushSendResult>
}

export type ApnsConfig = {
  teamId: string
  keyId: string
  privateKeyPem: string
  bundleId: string
  environment: 'production' | 'sandbox'
  host: string
}

export type FcmConfig = {
  projectId: string
  clientEmail: string
  privateKeyPem: string
  tokenUri: string
  endpoint: string
}

const APNS_PRODUCTION_HOST = 'api.push.apple.com'
const APNS_SANDBOX_HOST = 'api.sandbox.push.apple.com'
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const FCM_DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token'
const FCM_DEFAULT_ENDPOINT = 'https://fcm.googleapis.com'
const PROVIDER_TIMEOUT_MS = 10_000

const normalizePem = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.includes('-----BEGIN')) {
    return trimmed.replace(/\\n/g, '\n')
  }
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8')
    if (decoded.includes('-----BEGIN')) {
      return decoded
    }
  } catch {
    // fall through
  }
  return ''
}

/** Resolve APNs token-auth config from env. Returns null when incomplete; never exposes key material. */
export const resolveApnsConfig = (env: NodeJS.ProcessEnv = process.env): ApnsConfig | null => {
  const teamId = env.WEMUX_APNS_TEAM_ID?.trim() || ''
  const keyId = env.WEMUX_APNS_KEY_ID?.trim() || ''
  const privateKeyPem = normalizePem(env.WEMUX_APNS_PRIVATE_KEY || '')
  const bundleId = env.WEMUX_APNS_BUNDLE_ID?.trim() || 'com.wemux.app'
  const environment = env.WEMUX_APNS_ENVIRONMENT?.trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production'
  if (!teamId || !keyId || !privateKeyPem) {
    return null
  }
  try {
    createPrivateKey(privateKeyPem)
  } catch {
    return null
  }
  return {
    teamId,
    keyId,
    privateKeyPem,
    bundleId,
    environment,
    host: environment === 'sandbox' ? APNS_SANDBOX_HOST : APNS_PRODUCTION_HOST,
  }
}

type ParsedFcmServiceAccount = {
  project_id?: unknown
  client_email?: unknown
  private_key?: unknown
  token_uri?: unknown
}

/** Resolve FCM HTTP v1 service-account config from env. Returns null when incomplete or invalid. */
export const resolveFcmConfig = (env: NodeJS.ProcessEnv = process.env): FcmConfig | null => {
  let projectId = env.WEMUX_FCM_PROJECT_ID?.trim() || ''
  let clientEmail = env.WEMUX_FCM_CLIENT_EMAIL?.trim() || ''
  let privateKeyPem = normalizePem(env.WEMUX_FCM_PRIVATE_KEY || '')
  let tokenUri = env.WEMUX_FCM_TOKEN_URI?.trim() || FCM_DEFAULT_TOKEN_URI
  const rawAccount = env.WEMUX_FCM_SERVICE_ACCOUNT_JSON?.trim() || ''
  if (rawAccount) {
    try {
      const jsonText = rawAccount.startsWith('{') ? rawAccount : Buffer.from(rawAccount, 'base64').toString('utf8')
      const parsed = JSON.parse(jsonText) as ParsedFcmServiceAccount
      if (typeof parsed.project_id === 'string') projectId = parsed.project_id.trim()
      if (typeof parsed.client_email === 'string') clientEmail = parsed.client_email.trim()
      if (typeof parsed.private_key === 'string') privateKeyPem = normalizePem(parsed.private_key)
      if (typeof parsed.token_uri === 'string' && parsed.token_uri.trim()) tokenUri = parsed.token_uri.trim()
    } catch {
      return null
    }
  }
  if (!projectId || !clientEmail || !privateKeyPem) {
    return null
  }
  try {
    createPrivateKey(privateKeyPem)
  } catch {
    return null
  }
  const endpoint = env.WEMUX_FCM_ENDPOINT?.trim().replace(/\/+$/, '') || FCM_DEFAULT_ENDPOINT
  return {
    projectId,
    clientEmail,
    privateKeyPem,
    tokenUri,
    endpoint,
  }
}

const base64Url = (value: string | Buffer): string => Buffer.from(value)
  .toString('base64')
  .replace(/=/g, '')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')

export const signApnsProviderJwt = (config: Pick<ApnsConfig, 'teamId' | 'keyId' | 'privateKeyPem'>, nowSeconds: number): string => {
  const header = base64Url(JSON.stringify({ alg: 'ES256', kid: config.keyId }))
  const claims = base64Url(JSON.stringify({ iss: config.teamId, iat: nowSeconds }))
  const signingInput = `${header}.${claims}`
  const signature = cryptoSign('sha256', Buffer.from(signingInput), {
    key: createPrivateKey(config.privateKeyPem),
    dsaEncoding: 'ieee-p1363',
  })
  return `${signingInput}.${base64Url(signature)}`
}

export const signGoogleServiceAccountJwt = (
  config: Pick<FcmConfig, 'clientEmail' | 'privateKeyPem' | 'tokenUri'>,
  nowSeconds: number,
): string => {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64Url(JSON.stringify({
    iss: config.clientEmail,
    scope: FCM_SCOPE,
    aud: config.tokenUri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }))
  const signingInput = `${header}.${claims}`
  const signature = cryptoSign('RSA-SHA256', Buffer.from(signingInput), createPrivateKey(config.privateKeyPem))
  return `${signingInput}.${base64Url(signature)}`
}

type CachedJwt = { token: string; expiresAtMs: number }
const apnsJwtCache = new Map<string, CachedJwt>()

const getApnsProviderJwt = (config: ApnsConfig, nowMs: number): string => {
  const cacheKey = createHash('sha256')
    .update(`${config.teamId}:${config.keyId}:${config.bundleId}:${config.privateKeyPem}`)
    .digest('hex')
  const cached = apnsJwtCache.get(cacheKey)
  if (cached && cached.expiresAtMs - 60_000 > nowMs) {
    return cached.token
  }
  const issuedAt = Math.floor(nowMs / 1000)
  const token = signApnsProviderJwt(config, issuedAt)
  apnsJwtCache.set(cacheKey, { token, expiresAtMs: nowMs + 50 * 60_000 })
  return token
}

export type ApnsTransportRequest = {
  host: string
  path: string
  headers: Record<string, string>
  body: string
  timeoutMs: number
}

export type ApnsTransport = (request: ApnsTransportRequest) => Promise<{ status: number; body?: string }>

export const createDefaultApnsTransport = (): ApnsTransport => async ({ host, path, headers, body, timeoutMs }) => new Promise((resolve, reject) => {
  const client = http2.connect(`https://${host}:443`)
  let settled = false
  const finish = (handler: () => void) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try { client.close() } catch { /* best-effort */ }
    handler()
  }
  const timer = setTimeout(() => finish(() => reject(new Error('apns-timeout'))), timeoutMs)
  client.on('error', (error) => finish(() => reject(error)))
  const request = client.request({
    ':method': 'POST',
    ':path': path,
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    ...headers,
  })
  let status = 0
  let responseBody = ''
  request.setEncoding('utf8')
  request.on('response', (responseHeaders) => {
    status = Number(responseHeaders[':status'] ?? 0)
  })
  request.on('data', (chunk: string) => {
    if (responseBody.length < 2048) responseBody += chunk
  })
  request.on('end', () => finish(() => resolve({ status, body: responseBody })))
  request.on('error', (error) => finish(() => reject(error)))
  request.end(body)
})

const APNS_INVALID_TOKEN_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'])

const readApnsReason = (body: string | undefined): string => {
  if (!body) return ''
  try {
    const parsed = JSON.parse(body) as { reason?: unknown }
    if (typeof parsed.reason === 'string') {
      const safe = parsed.reason.replace(/[^A-Za-z0-9_]/g, '').slice(0, 48)
      return safe
    }
  } catch {
    // ignore malformed body
  }
  return ''
}

export class ApnsPushProvider implements MobilePushProvider {
  readonly platform = 'ios' as const
  private readonly config: ApnsConfig
  private readonly transport: ApnsTransport
  private readonly now: () => number

  constructor(config: ApnsConfig, deps: { transport?: ApnsTransport; now?: () => number } = {}) {
    this.config = config
    this.transport = deps.transport ?? createDefaultApnsTransport()
    this.now = deps.now ?? (() => Date.now())
  }

  async send(device: MobilePushDevice, notification: MobilePushNotificationPayload): Promise<MobilePushSendResult> {
    try {
      const jwt = getApnsProviderJwt(this.config, this.now())
      const body = JSON.stringify({
        aps: {
          alert: { title: notification.title, body: notification.body },
          sound: 'default',
          'thread-id': notification.collapseId,
        },
        route: notification.route,
        eventType: notification.eventType,
        idempotencyKey: notification.idempotencyKey,
      })
      const response = await this.transport({
        host: this.config.host,
        path: `/3/device/${encodeURIComponent(device.token)}`,
        headers: {
          authorization: `bearer ${jwt}`,
          'apns-topic': this.config.bundleId,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-collapse-id': notification.collapseId,
        },
        body,
        timeoutMs: PROVIDER_TIMEOUT_MS,
      })
      if (response.status === 200) {
        return { ok: true }
      }
      const reason = readApnsReason(response.body)
      const invalidToken = response.status === 410 || APNS_INVALID_TOKEN_REASONS.has(reason)
      return {
        ok: false,
        error: invalidToken ? 'invalid-token' : `apns-${response.status}${reason ? `:${reason}` : ''}`,
        invalidToken,
      }
    } catch (error) {
      const code = error instanceof Error && /^[a-z0-9-]+$/i.test(error.message) ? error.message : 'apns-request-failed'
      return { ok: false, error: code.slice(0, 64) }
    }
  }
}

export type FcmFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

const defaultFcmFetch: FcmFetch = (url, init) => fetch(url, init)

type CachedAccessToken = { token: string; expiresAtMs: number }
const fcmAccessTokenCache = new Map<string, CachedAccessToken>()

export const resetMobilePushAuthCachesForTests = () => {
  apnsJwtCache.clear()
  fcmAccessTokenCache.clear()
}

const fcmAccessTokenCacheKey = (config: FcmConfig): string => {
  const keyHash = createHash('sha256').update(config.privateKeyPem).digest('hex').slice(0, 16)
  return `${config.endpoint}:${config.projectId}:${config.clientEmail}:${config.tokenUri}:${keyHash}`
}

const readFcmAccessToken = async (config: FcmConfig, fetchImpl: FcmFetch, nowMs: number): Promise<string> => {
  const cacheKey = fcmAccessTokenCacheKey(config)
  const cached = fcmAccessTokenCache.get(cacheKey)
  if (cached && cached.expiresAtMs - 60_000 > nowMs) {
    return cached.token
  }
  const assertion = signGoogleServiceAccountJwt(config, Math.floor(nowMs / 1000))
  const response = await fetchImpl(config.tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`,
  })
  if (!response.ok) {
    throw new Error(`fcm-oauth-${response.status}`)
  }
  const payload = await response.json() as { access_token?: unknown; expires_in?: unknown }
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new Error('fcm-oauth-invalid-response')
  }
  const expiresInSec = typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
    ? payload.expires_in
    : 3600
  fcmAccessTokenCache.set(cacheKey, {
    token: payload.access_token,
    expiresAtMs: nowMs + expiresInSec * 1000,
  })
  return payload.access_token
}

const readFcmErrorCode = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') return ''
  const error = (payload as { error?: unknown }).error
  if (!error || typeof error !== 'object') return ''
  const record = error as { status?: unknown; details?: unknown }
  const details = Array.isArray(record.details) ? record.details : []
  for (const detail of details) {
    if (detail && typeof detail === 'object') {
      const code = (detail as { errorCode?: unknown }).errorCode
      if (typeof code === 'string' && code) return code.replace(/[^A-Z_]/g, '').slice(0, 48)
    }
  }
  if (typeof record.status === 'string') return record.status.replace(/[^A-Z_]/g, '').slice(0, 48)
  return ''
}

export class FcmPushProvider implements MobilePushProvider {
  readonly platform = 'android' as const
  private readonly config: FcmConfig
  private readonly fetchImpl: FcmFetch
  private readonly now: () => number

  constructor(config: FcmConfig, deps: { fetch?: FcmFetch; now?: () => number } = {}) {
    this.config = config
    this.fetchImpl = deps.fetch ?? defaultFcmFetch
    this.now = deps.now ?? (() => Date.now())
  }

  async send(device: MobilePushDevice, notification: MobilePushNotificationPayload): Promise<MobilePushSendResult> {
    const endpoint = `${this.config.endpoint}/v1/projects/${encodeURIComponent(this.config.projectId)}/messages:send`
    const body = JSON.stringify({
      message: {
        token: device.token,
        notification: { title: notification.title, body: notification.body },
        data: {
          route: notification.route,
          eventType: notification.eventType,
          idempotencyKey: notification.idempotencyKey,
        },
        android: {
          priority: 'HIGH',
          collapse_key: notification.collapseId,
          notification: {
            channel_id: 'wemux_events',
            tag: notification.collapseId,
            sound: 'default',
          },
        },
      },
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const accessToken = await readFcmAccessToken(this.config, this.fetchImpl, this.now())
        const response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body,
        })
        if (response.ok) {
          return { ok: true }
        }
        if (response.status === 401 && attempt === 0) {
          fcmAccessTokenCache.delete(fcmAccessTokenCacheKey(this.config))
          continue
        }
        let errorCode = ''
        try {
          errorCode = readFcmErrorCode(await response.json())
        } catch {
          // error body is optional
        }
        const invalidToken = response.status === 404
          || errorCode === 'UNREGISTERED'
          || errorCode === 'NOT_FOUND'
        return {
          ok: false,
          error: invalidToken ? 'invalid-token' : `fcm-${response.status}${errorCode ? `:${errorCode}` : ''}`,
          invalidToken,
        }
      } catch (error) {
        const code = error instanceof Error && /^[a-z0-9-]+$/i.test(error.message) ? error.message : 'fcm-request-failed'
        return { ok: false, error: code.slice(0, 64) }
      }
    }
    return { ok: false, error: 'fcm-oauth-unavailable' }
  }
}

/** Build the configured provider set; missing credentials simply omit that platform provider. */
export const resolveDefaultMobilePushProviders = (env: NodeJS.ProcessEnv = process.env): MobilePushProvider[] => {
  const providers: MobilePushProvider[] = []
  const apns = resolveApnsConfig(env)
  if (apns) providers.push(new ApnsPushProvider(apns))
  const fcm = resolveFcmConfig(env)
  if (fcm) providers.push(new FcmPushProvider(fcm))
  return providers
}
