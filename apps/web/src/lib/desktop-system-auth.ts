// [INPUT]: Desktop renderer API origin, handoff init/exchange responses, and wemux://auth/callback URLs.
// [OUTPUT]: System-browser Google sign-in start plus one-time handoff exchange for the bundled Electron shell.
// [POS]: Web-side desktop auth handoff; Google OAuth runs in the OS browser because Electron blocks accounts.google.com in the privileged window.
// [PROTOCOL]: Update this header when desktop Google handoff contracts change, then check apps/web/AGENTS.md.

import type { AuthUser, GoogleBridgeResponse } from './api/types'
import {
  isValidDesktopAuthToken,
  parseDesktopAuthCallbackUrl,
} from './desktop-auth-callback'
import { resolveAbsoluteApiUrl, resolveApiUrl } from './runtime-config'

export {
  DESKTOP_AUTH_CALLBACK_EVENT,
  DESKTOP_AUTH_RETURN_URL,
  isDesktopAuthCallbackUrl,
  parseDesktopAuthCallbackUrl,
} from './desktop-auth-callback'

const DESKTOP_AUTH_PENDING_KEY = 'wemux.desktopGoogleAuthPending'
const AUTHORIZE_PATH = '/api/auth/mobile/handoff/authorize'

type DesktopAuthPending = {
  flowId: string
  verifier: string
}

type DesktopAuthInitResponse = {
  flowId: string
  verifier: string
  authorizePath: string
}

const parseInitResponse = (value: unknown): DesktopAuthInitResponse | null => {
  if (!value || typeof value !== 'object') return null
  const payload = value as Record<string, unknown>
  if (!isValidDesktopAuthToken(payload.flowId) || !isValidDesktopAuthToken(payload.verifier)) return null
  if (typeof payload.authorizePath !== 'string') return null
  try {
    const parsed = new URL(payload.authorizePath, 'https://desktop-auth.invalid')
    if (parsed.origin !== 'https://desktop-auth.invalid') return null
    if (parsed.pathname !== AUTHORIZE_PATH) return null
    if (parsed.hash) return null
    const keys = [...parsed.searchParams.keys()]
    if (keys.length !== 1 || keys[0] !== 'flow') return null
    if (parsed.searchParams.get('flow') !== payload.flowId) return null
  } catch {
    return null
  }
  return {
    flowId: payload.flowId,
    verifier: payload.verifier,
    authorizePath: payload.authorizePath,
  }
}

const readPending = (): DesktopAuthPending | null => {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(DESKTOP_AUTH_PENDING_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<DesktopAuthPending>
    if (!isValidDesktopAuthToken(parsed.flowId) || !isValidDesktopAuthToken(parsed.verifier)) return null
    return { flowId: parsed.flowId, verifier: parsed.verifier }
  } catch {
    return null
  }
}

const writePending = (pending: DesktopAuthPending | null) => {
  if (typeof window === 'undefined') return
  try {
    if (!pending) window.localStorage.removeItem(DESKTOP_AUTH_PENDING_KEY)
    else window.localStorage.setItem(DESKTOP_AUTH_PENDING_KEY, JSON.stringify(pending))
  } catch {
    // Ignore storage failures; in-memory login can still retry.
  }
}

const readErrorMessage = async (response: Response, fallback: string) => {
  try {
    const payload = await response.json() as { message?: unknown }
    return typeof payload.message === 'string' && payload.message.trim() ? payload.message.trim() : fallback
  } catch {
    return fallback
  }
}

export const startDesktopSystemGoogleLogin = async () => {
  const response = await fetch(resolveApiUrl('/api/auth/mobile/handoff/init'), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `Request failed: ${response.status}`))
  }

  const init = parseInitResponse(await response.json())
  if (!init) {
    throw new Error('Google 登录入口返回了无效交接数据。')
  }

  writePending({ flowId: init.flowId, verifier: init.verifier })
  window.location.assign(resolveAbsoluteApiUrl(init.authorizePath))
}

export const completeDesktopSystemGoogleLogin = async (rawUrl: string): Promise<GoogleBridgeResponse> => {
  const callback = parseDesktopAuthCallbackUrl(rawUrl)
  if (!callback) {
    throw new Error('系统浏览器登录回调无效。')
  }

  const pending = readPending()
  if (!pending) {
    throw new Error('系统浏览器登录未完成，请重试。')
  }
  if (callback.state !== pending.flowId) {
    writePending(null)
    throw new Error('系统浏览器登录状态不匹配，请重试。')
  }
  if (callback.kind === 'error') {
    writePending(null)
    throw new Error('系统浏览器登录未完成，请重试。')
  }

  const response = await fetch(resolveApiUrl('/api/auth/mobile/handoff/exchange'), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      flowId: pending.flowId,
      code: callback.code,
      verifier: pending.verifier,
    }),
  })
  writePending(null)
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, `Request failed: ${response.status}`))
  }

  const payload = await response.json() as { user?: AuthUser; token?: string; message?: string }
  if (!payload.user || !payload.token) {
    throw new Error(payload.message || '登录结果无效。')
  }
  return payload
}
