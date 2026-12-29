// [INPUT]: Mobile auth handoff storage adapter, clock, and one-time flow/code requests.
// [OUTPUT]: Short-lived state+verifier-bound mobile sign-in flows and one-time handoff codes.
// [POS]: Pure mobile auth handoff core; owns token validation, hashing, expiry, and one-time semantics without DB or HTTP dependencies.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createHash, randomBytes } from 'node:crypto'

export const MOBILE_AUTH_FLOW_TTL_MS = 10 * 60 * 1000
export const MOBILE_AUTH_CODE_TTL_MS = 60 * 1000
export const MOBILE_AUTH_RETURN_URL = 'wemux://auth/callback'

const MOBILE_AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/
const MOBILE_AUTH_ERROR_PATTERN = /^[a-z0-9_]{1,64}$/

export type MobileAuthFlowRecord = {
  verifierHash: string
  turnstileVerified: boolean
}

export type MobileAuthCodeRecord = {
  userId: string
  flowId: string
  verifierHash: string
}

export type StoredMobileAuthValue<T> = {
  value: T
  expiresAt: Date
}

export interface MobileAuthHandoffStore {
  putFlow: (flowId: string, value: MobileAuthFlowRecord, expiresAt: Date) => Promise<void>
  readFlow: (flowId: string, now: Date) => Promise<StoredMobileAuthValue<MobileAuthFlowRecord> | null>
  consumeFlow: (flowId: string, now: Date) => Promise<StoredMobileAuthValue<MobileAuthFlowRecord> | null>
  putCode: (codeHash: string, value: MobileAuthCodeRecord, expiresAt: Date) => Promise<void>
  consumeCode: (codeHash: string, now: Date) => Promise<StoredMobileAuthValue<MobileAuthCodeRecord> | null>
}

export type MobileAuthReturnParams = {
  state: string
  code?: string
  error?: string
}

export const isValidMobileAuthToken = (value: unknown): value is string =>
  typeof value === 'string' && MOBILE_AUTH_TOKEN_PATTERN.test(value)

export const createMobileAuthRandomToken = () => randomBytes(32).toString('base64url')

export const hashMobileAuthSecret = (value: string) => createHash('sha256').update(value).digest('hex')

const safeEqual = (left: string, right: string) => {
  if (left.length !== right.length) return false
  let mismatch = 0
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return mismatch === 0
}

/** Build the fixed app return URL; callers cannot supply a redirect target. */
export const buildMobileAuthReturnUrl = (params: MobileAuthReturnParams) => {
  if (!isValidMobileAuthToken(params.state)) {
    throw new Error('invalid mobile auth state')
  }

  const url = new URL(MOBILE_AUTH_RETURN_URL)
  url.searchParams.set('state', params.state)
  if (params.code) {
    if (!isValidMobileAuthToken(params.code)) {
      throw new Error('invalid mobile auth handoff code')
    }
    url.searchParams.set('code', params.code)
  }
  if (params.error) {
    url.searchParams.set('error', MOBILE_AUTH_ERROR_PATTERN.test(params.error) ? params.error : 'auth_failed')
  }
  return url.toString()
}

const isExpired = (expiresAt: Date, now: Date) => expiresAt.getTime() <= now.getTime()

export const createMobileAuthHandoffService = (
  store: MobileAuthHandoffStore,
  now: () => Date = () => new Date(),
) => ({
  startFlow: async (params: { turnstileVerified: boolean }) => {
    const createdAt = now()
    const flowId = createMobileAuthRandomToken()
    const verifier = createMobileAuthRandomToken()
    const expiresAt = new Date(createdAt.getTime() + MOBILE_AUTH_FLOW_TTL_MS)
    await store.putFlow(flowId, {
      verifierHash: hashMobileAuthSecret(verifier),
      turnstileVerified: params.turnstileVerified,
    }, expiresAt)
    return { flowId, verifier, expiresAt }
  },

  readFlow: async (flowId: string) => {
    if (!isValidMobileAuthToken(flowId)) return null
    const current = now()
    const stored = await store.readFlow(flowId, current)
    if (!stored || isExpired(stored.expiresAt, current)) return null
    return stored.value
  },

  consumeFlow: async (flowId: string) => {
    if (!isValidMobileAuthToken(flowId)) return null
    const current = now()
    const stored = await store.consumeFlow(flowId, current)
    if (!stored || isExpired(stored.expiresAt, current)) return null
    return stored.value
  },

  issueCode: async (params: { flowId: string; userId: string; verifierHash: string }) => {
    if (!isValidMobileAuthToken(params.flowId) || !params.userId || !params.verifierHash) {
      throw new Error('invalid mobile auth handoff input')
    }
    const createdAt = now()
    const code = createMobileAuthRandomToken()
    const expiresAt = new Date(createdAt.getTime() + MOBILE_AUTH_CODE_TTL_MS)
    await store.putCode(hashMobileAuthSecret(code), {
      userId: params.userId,
      flowId: params.flowId,
      verifierHash: params.verifierHash,
    }, expiresAt)
    return { code, expiresAt }
  },

  exchange: async (params: { flowId: string; code: string; verifier: string }) => {
    if (
      !isValidMobileAuthToken(params.flowId)
      || !isValidMobileAuthToken(params.code)
      || !isValidMobileAuthToken(params.verifier)
    ) {
      return null
    }
    const current = now()
    const stored = await store.consumeCode(hashMobileAuthSecret(params.code), current)
    if (!stored || isExpired(stored.expiresAt, current)) return null
    const verifierHash = hashMobileAuthSecret(params.verifier)
    if (!safeEqual(stored.value.flowId, params.flowId)) return null
    if (!safeEqual(stored.value.verifierHash, verifierHash)) return null
    return { userId: stored.value.userId, flowId: stored.value.flowId }
  },
})

export type MobileAuthHandoffService = ReturnType<typeof createMobileAuthHandoffService>
