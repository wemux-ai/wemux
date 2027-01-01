// [INPUT]: Expo notification permission/token APIs (injected), authenticated API base/token from the WebView bridge, notification responses.
// [OUTPUT]: Permission request, native device-token registration/unregistration against /api/device-tokens, validated deep-link route delivery.
// [POS]: Mobile shell push controller; keeps raw push tokens native-only and never sends them back to the renderer or logs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const MOBILE_PUSH_CHANNEL_ID = 'wemux_events'
export const MOBILE_PUSH_ROUTE_MAX_LENGTH = 512
export const MOBILE_PUSH_ID_MAX_LENGTH = 160

const SAFE_PATH = /^\/(?:chat|computers|execution|workspaces|workspace|dashboard|inbox|drive)(?:\/[A-Za-z0-9._~%-]+)*$/
const SAFE_QUERY = /^\?[A-Za-z0-9._~%&=+-]*$/
const ROUTE_PREFIXES = ['/chat', '/computers', '/execution', '/workspace', '/workspaces', '/dashboard', '/inbox', '/drive'] as const

/** Mirrors packages/shared/src/mobile-push.ts route validation; mobile bundle stays self-contained. */
export const normalizeMobilePushRoute = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null
  const route = raw.trim()
  if (!route || route.length > MOBILE_PUSH_ROUTE_MAX_LENGTH) return null
  if (!route.startsWith('/') || route.startsWith('//') || route.includes('\\') || route.includes('#') || route.startsWith('javascript:')) return null
  if (/[\u0000-\u001f\u007f\s]/.test(route)) return null
  const queryIndex = route.indexOf('?')
  const path = queryIndex >= 0 ? route.slice(0, queryIndex) : route
  const query = queryIndex >= 0 ? route.slice(queryIndex) : ''
  if (!SAFE_PATH.test(path)) return null
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  if (!ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return null
  if (query && !SAFE_QUERY.test(query)) return null
  return `${path}${query}`
}

export const parseMobilePushNotificationRoute = (data: unknown): string | null => {
  if (!data || typeof data !== 'object') return null
  return normalizeMobilePushRoute((data as Record<string, unknown>).route)
}

export const toMobilePushDeepLink = (route: string): string | null => {
  const normalized = normalizeMobilePushRoute(route)
  return normalized ? `wemux://${normalized}` : null
}

export const extractNotificationResponseRoute = (response: unknown): string | null => {
  if (!response || typeof response !== 'object') return null
  const notification = (response as { notification?: unknown }).notification
  if (!notification || typeof notification !== 'object') return null
  const request = (notification as { request?: unknown }).request
  if (!request || typeof request !== 'object') return null
  const content = (request as { content?: unknown }).content
  if (!content || typeof content !== 'object') return null
  return parseMobilePushNotificationRoute((content as { data?: unknown }).data)
}

const extractNotificationResponseId = (response: unknown): string => {
  if (!response || typeof response !== 'object') return ''
  const notification = (response as { notification?: unknown }).notification
  if (!notification || typeof notification !== 'object') return ''
  const request = (notification as { request?: unknown }).request
  if (!request || typeof request !== 'object') return ''
  const identifier = (request as { identifier?: unknown }).identifier
  return typeof identifier === 'string' ? identifier : ''
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const normalizeBaseUrl = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^\s/]+/i.test(trimmed)) return ''
  return trimmed
}

const normalizeAccessToken = (raw: unknown): string => (
  typeof raw === 'string' && raw.trim() && !/[\s\u0000-\u001f\u007f]/.test(raw.trim()) ? raw.trim() : ''
)

const isUsableDeviceToken = (raw: unknown): raw is string => (
  typeof raw === 'string'
  && raw.length >= 10
  && raw.length <= 1024
  && !/[\s\u0000-\u001f\u007f]/.test(raw)
)

const readJsonSafely = async (response: { json: () => Promise<unknown> }): Promise<unknown> => {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export type MobilePushRegistrationStatus =
  | { registered: true; platform: 'ios' | 'android'; id: string }
  | {
      registered: false
      reason:
        | 'missing_auth'
        | 'unsupported_platform'
        | 'permission_denied'
        | 'token_unavailable'
        | 'register_failed'
        | 'network_error'
      status?: number
    }

export type MobilePushNativeDeps = {
  platform: string
  getPermissionsAsync: () => Promise<{ granted: boolean; canAskAgain?: boolean }>
  requestPermissionsAsync: () => Promise<{ granted: boolean }>
  getDevicePushTokenAsync: () => Promise<{ data?: unknown }>
  ensureAndroidChannel?: () => Promise<void>
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>
  deliverRoute: (route: string) => void
}

export type MobilePushStatus = {
  platform: string
  permission: 'granted' | 'denied' | 'undetermined' | 'unknown'
  registered: boolean
}

type StoredRegistration = {
  apiBaseUrl: string
  accessToken: string
  token: string
  id: string
}

export type MobilePushController = {
  initialize: () => Promise<void>
  handleBridgeCommand: (command: string, args?: Record<string, unknown>) => Promise<unknown>
  handleNotificationResponse: (response: unknown) => boolean
  refreshRegistration: (newToken?: unknown) => Promise<void>
  getStatus: () => Promise<MobilePushStatus>
}

export const createMobilePushController = (deps: MobilePushNativeDeps): MobilePushController => {
  const platform = deps.platform === 'ios' || deps.platform === 'android' ? deps.platform : null
  let cachedToken: string | null = null
  let registration: StoredRegistration | null = null
  const handledResponseIds = new Set<string>()

  const ensureToken = async (forceRefresh: boolean): Promise<string | null> => {
    if (!forceRefresh && cachedToken) return cachedToken
    try {
      const result = await deps.getDevicePushTokenAsync()
      const token = result?.data
      if (!isUsableDeviceToken(token)) {
        return null
      }
      cachedToken = token
      return token
    } catch {
      // Simulators / emulators without APNs / Google Play services reject token retrieval.
      return null
    }
  }

  const unregisterRemote = async (stored: Pick<StoredRegistration, 'apiBaseUrl' | 'accessToken' | 'token' | 'id'>): Promise<void> => {
    const headers = { authorization: `Bearer ${stored.accessToken}`, 'content-type': 'application/json' }
    try {
      if (stored.id) {
        const response = await deps.fetch(`${stored.apiBaseUrl}/api/device-tokens/${encodeURIComponent(stored.id)}`, {
          method: 'DELETE',
          headers,
        })
        if (response.ok || response.status === 404) return
      }
      await deps.fetch(`${stored.apiBaseUrl}/api/device-tokens/unregister`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ token: stored.token }),
      })
    } catch {
      // Best-effort unbind: server also transfers token ownership on next registration.
    }
  }

  const register = async (rawArgs: Record<string, unknown>): Promise<MobilePushRegistrationStatus> => {
    const apiBaseUrl = normalizeBaseUrl(rawArgs.apiBaseUrl)
    const accessToken = normalizeAccessToken(rawArgs.accessToken)
    if (!apiBaseUrl || !accessToken) {
      return { registered: false, reason: 'missing_auth' }
    }
    if (!platform) {
      return { registered: false, reason: 'unsupported_platform' }
    }

    let permission: { granted: boolean; canAskAgain?: boolean }
    try {
      permission = await deps.getPermissionsAsync()
      if (!permission.granted && permission.canAskAgain !== false) {
        permission = await deps.requestPermissionsAsync()
      }
    } catch {
      return { registered: false, reason: 'permission_denied' }
    }
    if (!permission.granted) {
      return { registered: false, reason: 'permission_denied' }
    }

    const token = await ensureToken(false)
    if (!token) {
      return { registered: false, reason: 'token_unavailable' }
    }

    if (registration) {
      const unchanged = registration.token === token
        && registration.apiBaseUrl === apiBaseUrl
        && registration.accessToken === accessToken
      if (unchanged) {
        return { registered: true, platform, id: registration.id }
      }
      await unregisterRemote(registration)
      registration = null
    }

    try {
      const response = await deps.fetch(`${apiBaseUrl}/api/device-tokens`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ platform, token }),
      })
      if (!response.ok) {
        return { registered: false, reason: 'register_failed', status: response.status }
      }
      const payload = await readJsonSafely(response)
      const id = isRecord(payload) && isRecord(payload.token) && typeof payload.token.id === 'string'
        ? payload.token.id
        : ''
      registration = { apiBaseUrl, accessToken, token, id }
      return { registered: true, platform, id }
    } catch {
      return { registered: false, reason: 'network_error' }
    }
  }

  const unregister = async (rawArgs: Record<string, unknown> = {}): Promise<{ unregistered: true }> => {
    const apiBaseUrl = normalizeBaseUrl(rawArgs.apiBaseUrl)
    const accessToken = normalizeAccessToken(rawArgs.accessToken)
    const token = isUsableDeviceToken(rawArgs.token) ? rawArgs.token : (cachedToken ?? '')
    if (registration) {
      await unregisterRemote(registration)
    } else if (apiBaseUrl && accessToken && token) {
      await unregisterRemote({ apiBaseUrl, accessToken, token, id: '' })
    }
    registration = null
    return { unregistered: true }
  }

  const getStatus = async (): Promise<MobilePushStatus> => {
    if (!platform) {
      return { platform: deps.platform, permission: 'unknown', registered: false }
    }
    let permission: MobilePushStatus['permission'] = 'unknown'
    try {
      const current = await deps.getPermissionsAsync()
      permission = current.granted ? 'granted' : current.canAskAgain === false ? 'denied' : 'undetermined'
    } catch {
      permission = 'unknown'
    }
    return { platform, permission, registered: Boolean(registration) }
  }

  return {
    initialize: async () => {
      try {
        await deps.ensureAndroidChannel?.()
      } catch {
        // Channel setup is best-effort; permission/token requests surface real failures.
      }
    },

    handleBridgeCommand: async (command, args = {}) => {
      switch (command) {
        case 'push_register':
          return register(args)
        case 'push_unregister':
          return unregister(args)
        case 'push_status':
          return getStatus()
        default:
          throw new Error(`unsupported push command: ${command}`)
      }
    },

    handleNotificationResponse: (response) => {
      const responseId = extractNotificationResponseId(response)
      if (responseId) {
        if (handledResponseIds.has(responseId)) return false
        handledResponseIds.add(responseId)
        if (handledResponseIds.size > 32) {
          const oldest = handledResponseIds.values().next().value
          if (typeof oldest === 'string') handledResponseIds.delete(oldest)
        }
      }
      const route = extractNotificationResponseRoute(response) ?? '/chat'
      deps.deliverRoute(route)
      return true
    },

    refreshRegistration: async (newToken) => {
      if (isUsableDeviceToken(newToken)) {
        cachedToken = newToken
      } else {
        cachedToken = null
      }
      if (!registration) {
        return
      }
      const previous = registration
      await unregisterRemote(previous)
      registration = null
      const result = await register({
        apiBaseUrl: previous.apiBaseUrl,
        accessToken: previous.accessToken,
      })
      if (!result.registered) {
        registration = null
      }
    },

    getStatus,
  }
}

export const isMobilePushBridgeCommand = (command: string): boolean => (
  command === 'push_register' || command === 'push_unregister' || command === 'push_status'
)
