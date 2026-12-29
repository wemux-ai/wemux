// [INPUT]: Trusted renderer API origin, optional Turnstile token, injected fetch/openURL, and wemux:// callback URLs.
// [OUTPUT]: System-browser Google authorization start plus one-time handoff exchange returning user/token to the native shell.
// [POS]: Native mobile auth handoff orchestration; never spoofs WebView identity, never puts raw tokens in URLs, and only exchanges state+verifier-bound codes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  isMobileAuthCallbackUrl,
  parseMobileAuthCallbackUrl,
  parseMobileAuthInitResponse,
  resolveMobileAuthApiBaseUrl,
} from './auth-handoff.ts'

export type MobileAuthUser = {
  id: string
  email?: string
  onboardingCompletedAt?: string | null
  onboardingDismissedAt?: string | null
  [key: string]: unknown
}

export type MobileAuthSession = {
  user: MobileAuthUser
  token: string
}

export type CompleteSystemAuthResult =
  | { status: 'ignored' }
  | { status: 'pending_missing' }
  | { status: 'state_mismatch' }
  | { status: 'failed'; reason: string }
  | { status: 'completed'; session: MobileAuthSession }

export type PendingSystemAuth = {
  apiBaseUrl: string
  flowId: string
  verifier: string
}

export type PendingSystemAuthStore = {
  get: () => Promise<PendingSystemAuth | null>
  set: (value: PendingSystemAuth | null) => Promise<void>
}

export type SystemBrowserAuthDeps = {
  fetch: typeof fetch
  openUrl: (url: string) => Promise<unknown>
  pendingStore?: PendingSystemAuthStore
}

export const createMemoryPendingSystemAuthStore = (): PendingSystemAuthStore => {
  let pending: PendingSystemAuth | null = null
  return {
    get: async () => pending,
    set: async (value) => {
      pending = value
    },
  }
}

const readErrorMessage = async (response: Response) => {
  const fallback = `Request failed: ${response.status}`
  try {
    const payload = await response.json() as { message?: unknown }
    return typeof payload.message === 'string' && payload.message.trim() ? payload.message.trim() : fallback
  } catch {
    return fallback
  }
}

export const createSystemBrowserAuth = (deps: SystemBrowserAuthDeps) => {
  const pendingStore = deps.pendingStore ?? createMemoryPendingSystemAuthStore()

  const startSystemBrowserAuth = async (params: {
    apiBaseUrl: string
    turnstileToken?: string
    dev: boolean
    appUrl: string
  }): Promise<{ opened: true }> => {
    const apiBaseUrl = resolveMobileAuthApiBaseUrl(params.apiBaseUrl, {
      dev: params.dev,
      appUrl: params.appUrl,
    })
    await pendingStore.set(null)
    const response = await deps.fetch(`${apiBaseUrl}/api/auth/mobile/handoff/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.turnstileToken ? { turnstileToken: params.turnstileToken } : {}),
    })
    if (!response.ok) {
      throw new Error(await readErrorMessage(response))
    }
    const init = parseMobileAuthInitResponse(await response.json().catch(() => null))
    if (!init) {
      throw new Error('Sign-in service returned an invalid handoff response')
    }
    const authorizeUrl = new URL(init.authorizePath, apiBaseUrl)
    if (authorizeUrl.origin !== apiBaseUrl) {
      throw new Error('Sign-in authorization URL left the configured origin')
    }

    await pendingStore.set({
      apiBaseUrl,
      flowId: init.flowId,
      verifier: init.verifier,
    })
    try {
      await deps.openUrl(authorizeUrl.toString())
    } catch (error) {
      await pendingStore.set(null)
      throw error
    }
    return { opened: true }
  }

  const completeSystemBrowserAuth = async (rawUrl: string): Promise<CompleteSystemAuthResult> => {
    if (!isMobileAuthCallbackUrl(rawUrl)) {
      return { status: 'ignored' }
    }
    const callback = parseMobileAuthCallbackUrl(rawUrl)
    if (!callback) {
      return { status: 'failed', reason: 'invalid_callback' }
    }
    const pending = await pendingStore.get()
    if (!pending) {
      return { status: 'pending_missing' }
    }
    if (callback.state !== pending.flowId) {
      return { status: 'state_mismatch' }
    }

    await pendingStore.set(null)
    if (callback.kind === 'error') {
      return { status: 'failed', reason: callback.error }
    }

    let response: Response
    try {
      response = await deps.fetch(`${pending.apiBaseUrl}/api/auth/mobile/handoff/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flowId: pending.flowId,
          code: callback.code,
          verifier: pending.verifier,
        }),
      })
    } catch {
      await pendingStore.set(pending)
      return { status: 'failed', reason: 'network_error' }
    }
    if (!response.ok) {
      return { status: 'failed', reason: 'exchange_failed' }
    }

    const payload = await response.json().catch(() => null) as { user?: unknown; token?: unknown } | null
    if (
      !payload
      || !payload.user
      || typeof payload.user !== 'object'
      || typeof (payload.user as { id?: unknown }).id !== 'string'
      || typeof payload.token !== 'string'
      || !payload.token
    ) {
      return { status: 'failed', reason: 'invalid_exchange_response' }
    }
    return {
      status: 'completed',
      session: {
        user: payload.user as MobileAuthUser,
        token: payload.token,
      },
    }
  }

  return {
    startSystemBrowserAuth,
    completeSystemBrowserAuth,
  }
}
