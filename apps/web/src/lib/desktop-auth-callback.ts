// [INPUT]: Desktop Google handoff callback URLs using the registered wemux:// scheme.
// [OUTPUT]: Strict callback detection and parsed state/code or error payloads.
// [POS]: Pure desktop auth callback contract shared by native-client deep links and desktop-system-auth; no network or storage.
// [PROTOCOL]: Update this header when desktop auth callback URL rules change, then check apps/web/AGENTS.md.

export const DESKTOP_AUTH_RETURN_URL = 'wemux://auth/callback'
export const DESKTOP_AUTH_CALLBACK_EVENT = 'wemux-desktop-auth'

const AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/
const AUTH_ERROR_PATTERN = /^[a-z0-9_]{1,64}$/

export type DesktopAuthCallback =
  | { kind: 'code'; state: string; code: string }
  | { kind: 'error'; state: string; error: string }

export const isValidDesktopAuthToken = (value: unknown): value is string => (
  typeof value === 'string' && AUTH_TOKEN_PATTERN.test(value)
)

export const isDesktopAuthCallbackUrl = (rawUrl: string): boolean => {
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'wemux:'
      && url.host === 'auth'
      && (url.pathname === '/callback' || url.pathname === '/callback/')
  } catch {
    return false
  }
}

export const parseDesktopAuthCallbackUrl = (rawUrl: string): DesktopAuthCallback | null => {
  if (!isDesktopAuthCallbackUrl(rawUrl)) return null
  try {
    const url = new URL(rawUrl)
    const state = url.searchParams.get('state') ?? ''
    if (!isValidDesktopAuthToken(state)) return null
    const error = url.searchParams.get('error')?.trim()
    if (error) {
      return {
        kind: 'error',
        state,
        error: AUTH_ERROR_PATTERN.test(error) ? error : 'auth_failed',
      }
    }
    const code = url.searchParams.get('code') ?? ''
    if (!isValidDesktopAuthToken(code)) return null
    return { kind: 'code', state, code }
  } catch {
    return null
  }
}
