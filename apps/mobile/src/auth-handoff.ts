// [INPUT]: Mobile auth callback URLs, handoff init payloads, and API base URLs supplied by the trusted renderer.
// [OUTPUT]: Validated callback state/code, validated init response, and normalized auth API origin.
// [POS]: Pure mobile system-browser auth contract shared by App.tsx, system-auth.ts, and mobile unit tests; no native or network side effects.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const MOBILE_AUTH_RETURN_URL = 'wemux://auth/callback'

const MOBILE_AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/
const MOBILE_AUTH_ERROR_PATTERN = /^[a-z0-9_]{1,64}$/
const AUTHORIZE_PATH = '/api/auth/mobile/handoff/authorize'

export const isValidMobileAuthToken = (value: unknown): value is string =>
  typeof value === 'string' && MOBILE_AUTH_TOKEN_PATTERN.test(value)

export type MobileAuthCallback =
  | { kind: 'code'; state: string; code: string }
  | { kind: 'error'; state: string; error: string }

export type MobileAuthInitResponse = {
  flowId: string
  verifier: string
  authorizePath: string
  expiresAt?: string
}

export const isMobileAuthCallbackUrl = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'wemux:'
      && url.host === 'auth'
      && (url.pathname === '/callback' || url.pathname === '/callback/')
  } catch {
    return false
  }
}

export const parseMobileAuthCallbackUrl = (rawUrl: string): MobileAuthCallback | null => {
  try {
    const url = new URL(rawUrl)
    if (!isMobileAuthCallbackUrl(rawUrl)) {
      return null
    }
    const state = url.searchParams.get('state') ?? ''
    if (!isValidMobileAuthToken(state)) {
      return null
    }
    const error = url.searchParams.get('error')?.trim()
    if (error) {
      return {
        kind: 'error',
        state,
        error: MOBILE_AUTH_ERROR_PATTERN.test(error) ? error : 'auth_failed',
      }
    }
    const code = url.searchParams.get('code') ?? ''
    if (!isValidMobileAuthToken(code)) {
      return null
    }
    return { kind: 'code', state, code }
  } catch {
    return null
  }
}

export const parseMobileAuthInitResponse = (value: unknown): MobileAuthInitResponse | null => {
  if (!value || typeof value !== 'object') return null
  const payload = value as Record<string, unknown>
  const { flowId, verifier, authorizePath, expiresAt } = payload
  if (!isValidMobileAuthToken(flowId) || !isValidMobileAuthToken(verifier)) return null
  if (typeof authorizePath !== 'string') return null
  if (expiresAt !== undefined && typeof expiresAt !== 'string') return null

  try {
    const parsed = new URL(authorizePath, 'https://mobile-auth.invalid')
    if (parsed.origin !== 'https://mobile-auth.invalid') return null
    if (parsed.pathname !== AUTHORIZE_PATH) return null
    if (parsed.hash) return null
    const keys = [...parsed.searchParams.keys()]
    if (keys.length !== 1 || keys[0] !== 'flow') return null
    if (parsed.searchParams.get('flow') !== flowId) return null
  } catch {
    return null
  }

  return {
    flowId,
    verifier,
    authorizePath,
    ...(expiresAt ? { expiresAt } : {}),
  }
}

export const resolveMobileAuthApiBaseUrl = (rawBaseUrl: string, options: { dev: boolean; appUrl: string }): string => {
  const trimmed = rawBaseUrl.trim()
  if (!trimmed) {
    throw new Error('auth API base URL is missing')
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('auth API base URL is invalid')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('auth API base URL must be a plain origin')
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('auth API base URL must be a plain origin')
  }
  if (url.protocol !== 'https:' && !(options.dev && url.protocol === 'http:')) {
    throw new Error('auth API base URL must use HTTPS')
  }
  if (!options.dev) {
    let appOrigin = ''
    try {
      appOrigin = new URL(options.appUrl).origin
    } catch {
      throw new Error('mobile app URL is invalid')
    }
    if (url.origin !== appOrigin) {
      throw new Error('auth API origin must match the app origin')
    }
  }
  return url.origin
}
