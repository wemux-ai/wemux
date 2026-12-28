// [INPUT]: Desktop environment (`WEMUX_DESKTOP_WEB_URL`, dev URL, packaging state), navigation URLs, permission requests, and desktop IPC metadata.
// [OUTPUT]: Validated local/remote frontend target resolution, hashed remote session partition names, exact-origin navigation/origin policy with narrow verification subframe allowlist, progress-aware remote load timeout policy, permission matrix, and main-frame IPC authorization.
// [POS]: Pure, Electron-free desktop security policy module consumed by `main.mjs`; enforces opt-in remote web frontend, exact-origin trust, session isolation, and zero remote local privileges.
// [PROTOCOL]: Update this header when policy or exports change, then check apps/desktop/AGENTS.md.

import { createHash } from 'node:crypto'
import process from 'node:process'

export const DESKTOP_WEB_URL_ENV = 'WEMUX_DESKTOP_WEB_URL'
export const DESKTOP_SCHEME = 'wemux-app'
export const BUNDLED_LOCAL_URL = `${DESKTOP_SCHEME}://local/chat`
export const BUNDLED_LOCAL_ORIGIN = `${DESKTOP_SCHEME}://local`
export const DEFAULT_DEV_WEB_URL = 'http://127.0.0.1:15173/chat'
export const REMOTE_FALLBACK_HASH = '#desktop-remote-fallback'
export const REMOTE_PARTITION_PREFIX = 'persist:desktop-remote-'
export const REMOTE_LOAD_INACTIVITY_TIMEOUT_MS = 45_000
export const REMOTE_LOAD_MAX_TIMEOUT_MS = 120_000

// Exact HTTPS origins permitted only as embedded verification subframes (for
// example Cloudflare Turnstile on the login page). Never trusted as a main frame,
// never granted permissions, and never given preload/bridge/Node/IPC access.
export const TRUSTED_VERIFICATION_SUBFRAME_ORIGINS = Object.freeze([
  'https://challenges.cloudflare.com',
])

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])
const PERMISSION_ALLOWLIST = Object.freeze({
  local: Object.freeze(['media', 'notifications']),
  remote: Object.freeze(['media', 'notifications']),
})

// Remote web content intentionally receives no privileged desktop bridge.
// Keep this list empty unless a future non-sensitive capability is explicitly
// designed, reviewed, and documented.
export const REMOTE_ALLOWED_IPC_COMMANDS = Object.freeze([])

const normalizeUrlInput = (value) => {
  if (value instanceof URL) return value
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    return new URL(value.trim())
  } catch {
    return null
  }
}

/**
 * Return a canonical exact origin for http(s) and the bundled custom scheme.
 * Other schemes (file:, data:, javascript:, etc.) are never trusted.
 */
export const getUrlOrigin = (value) => {
  const url = normalizeUrlInput(value)
  if (!url) return null
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return url.hostname ? url.origin : null
  }
  if (url.protocol === `${DESKTOP_SCHEME}:`) {
    return url.host ? `${url.protocol}//${url.host.toLowerCase()}` : null
  }
  return null
}

export const isLoopbackHostname = (hostname) => (
  typeof hostname === 'string' && LOOPBACK_HOSTNAMES.has(hostname.toLowerCase())
)

/**
 * Validate an opt-in remote frontend URL. HTTPS is required for remote hosts;
 * plaintext HTTP is limited to loopback development targets.
 */
export const validateRemoteWebUrl = (rawValue) => {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return { ok: false, reason: 'missing_url' }
  }
  const raw = rawValue.trim()
  let url
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'invalid_url' }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported_protocol' }
  }
  if (!url.hostname) {
    return { ok: false, reason: 'missing_host' }
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'credentials_not_allowed' }
  }
  if (url.hash || raw.includes('#')) {
    return { ok: false, reason: 'fragment_not_allowed' }
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    return { ok: false, reason: 'insecure_http_non_loopback' }
  }
  const origin = getUrlOrigin(url)
  if (!origin) {
    return { ok: false, reason: 'invalid_origin' }
  }
  return {
    ok: true,
    url: url.toString(),
    origin,
    protocol: url.protocol,
    hostname: url.hostname.toLowerCase(),
    port: url.port,
    pathname: url.pathname,
  }
}

export const resolveLocalWebTarget = ({
  isPackaged = false,
  devUrl = DEFAULT_DEV_WEB_URL,
} = {}) => {
  if (isPackaged) {
    return {
      mode: 'local',
      source: 'bundled',
      url: BUNDLED_LOCAL_URL,
      origin: BUNDLED_LOCAL_ORIGIN,
      protocol: `${DESKTOP_SCHEME}:`,
    }
  }
  const rawDevUrl = typeof devUrl === 'string' && devUrl.trim() ? devUrl.trim() : DEFAULT_DEV_WEB_URL
  const origin = getUrlOrigin(rawDevUrl)
  if (!origin) {
    return {
      mode: 'local',
      source: 'dev',
      url: DEFAULT_DEV_WEB_URL,
      origin: getUrlOrigin(DEFAULT_DEV_WEB_URL),
      protocol: 'http:',
    }
  }
  return {
    mode: 'local',
    source: 'dev',
    url: rawDevUrl,
    origin,
    protocol: new URL(rawDevUrl).protocol,
  }
}

/**
 * Resolve the configured frontend for this launch.
 * - Unset/blank WEMUX_DESKTOP_WEB_URL keeps the existing bundled/dev local shell.
 * - Valid WEMUX_DESKTOP_WEB_URL selects the remote target.
 * - Invalid WEMUX_DESKTOP_WEB_URL logs via caller-provided reason and falls back local.
 */
export const resolveDesktopWebTarget = ({
  env = process.env,
  isPackaged = false,
  devUrl = DEFAULT_DEV_WEB_URL,
} = {}) => {
  const raw = typeof env?.[DESKTOP_WEB_URL_ENV] === 'string'
    ? env[DESKTOP_WEB_URL_ENV].trim()
    : ''
  const localTarget = resolveLocalWebTarget({ isPackaged, devUrl })
  if (!raw) {
    return localTarget
  }
  const validation = validateRemoteWebUrl(raw)
  if (!validation.ok) {
    return {
      ...localTarget,
      invalidRemoteConfigReason: validation.reason,
    }
  }
  return {
    mode: 'remote',
    source: 'env',
    url: validation.url,
    origin: validation.origin,
    protocol: validation.protocol,
    hostname: validation.hostname,
    port: validation.port,
    pathname: validation.pathname,
  }
}

export const getRemotePartitionName = (origin) => {
  const normalizedOrigin = getUrlOrigin(origin) ?? String(origin || '')
  const digest = createHash('sha256').update(normalizedOrigin).digest('hex').slice(0, 24)
  return `${REMOTE_PARTITION_PREFIX}${digest}`
}

export const buildLocalFallbackUrl = (localUrl) => {
  const raw = typeof localUrl === 'string' && localUrl.trim() ? localUrl.trim() : BUNDLED_LOCAL_URL
  try {
    const url = new URL(raw)
    url.hash = REMOTE_FALLBACK_HASH.slice(1)
    return url.toString()
  } catch {
    return `${raw}${REMOTE_FALLBACK_HASH}`
  }
}

export const resolveExternalHttpUrl = (value) => {
  const url = normalizeUrlInput(value)
  if (!url) return null
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!url.hostname) return null
  return url.toString()
}

/**
 * Exact-origin navigation policy for main frame and subframes.
 * Main frames must stay on the exact trusted origin (about:blank/srcdoc and
 * other non-trusted schemes are always denied). Subframes must stay on the same
 * trusted origin, except for an explicit exact-origin verification allowlist;
 * about:blank/srcdoc subframes inherit their parent origin and are allowed.
 */
export const evaluateNavigationPolicy = ({
  url,
  trustedOrigin,
  isMainFrame = true,
  verificationSubframeOrigins = TRUSTED_VERIFICATION_SUBFRAME_ORIGINS,
} = {}) => {
  if (typeof url !== 'string' || !url) {
    return { allowed: false, reason: 'invalid_url' }
  }
  if (!trustedOrigin) {
    return { allowed: false, reason: 'missing_trusted_origin' }
  }
  if (!isMainFrame) {
    if (url === 'about:blank' || url === 'about:srcdoc') {
      return { allowed: true, reason: 'inherited_about_blank' }
    }
    const origin = getUrlOrigin(url)
    if (!origin || origin !== trustedOrigin) {
      if (origin && verificationSubframeOrigins.includes(origin)) {
        return { allowed: true, origin, reason: 'trusted_verification_subframe' }
      }
      return { allowed: false, reason: 'untrusted_subframe_origin' }
    }
    return { allowed: true, origin }
  }
  const origin = getUrlOrigin(url)
  if (!origin) {
    return { allowed: false, reason: 'unsupported_scheme' }
  }
  if (origin !== trustedOrigin) {
    return { allowed: false, reason: 'untrusted_origin' }
  }
  return { allowed: true, origin }
}

/**
 * Progress-aware remote timestamp deadline. A slow but progressing cold load
 * stays alive while navigation activity continues; a stalled/blackholed load
 * still times out after the inactivity window, and an absolute cap bounds the
 * total wait. True offline/connection failures fall back immediately via
 * did-fail-load / did-fail-provisional-load rather than waiting for this timer.
 */
export const getRemoteLoadDeadline = ({
  startedAtMs,
  lastActivityAtMs = startedAtMs,
  inactivityTimeoutMs = REMOTE_LOAD_INACTIVITY_TIMEOUT_MS,
  maxTimeoutMs = REMOTE_LOAD_MAX_TIMEOUT_MS,
} = {}) => {
  if (!Number.isFinite(startedAtMs)) return Infinity
  const lastActivity = Number.isFinite(lastActivityAtMs) ? lastActivityAtMs : startedAtMs
  return Math.min(startedAtMs + maxTimeoutMs, lastActivity + inactivityTimeoutMs)
}

export const shouldTriggerRemoteLoadTimeout = ({
  nowMs,
  startedAtMs,
  lastActivityAtMs = startedAtMs,
  inactivityTimeoutMs = REMOTE_LOAD_INACTIVITY_TIMEOUT_MS,
  maxTimeoutMs = REMOTE_LOAD_MAX_TIMEOUT_MS,
} = {}) => {
  if (!Number.isFinite(nowMs)) return false
  return nowMs >= getRemoteLoadDeadline({
    startedAtMs,
    lastActivityAtMs,
    inactivityTimeoutMs,
    maxTimeoutMs,
  })
}

/**
 * Shared permission matrix for both permission request and permission check
 * handlers. Only trusted main-window, main-frame origins may request media or
 * notifications; every privileged/other permission is denied.
 */
export const evaluatePermissionDecision = ({
  mode,
  permission,
  webContentsIsMainWindow = false,
  isMainFrame = true,
  origin,
  trustedOrigin,
} = {}) => {
  if (!webContentsIsMainWindow) {
    return { allowed: false, reason: 'not_main_window' }
  }
  if (!isMainFrame) {
    return { allowed: false, reason: 'not_main_frame' }
  }
  if (mode !== 'local' && mode !== 'remote') {
    return { allowed: false, reason: 'invalid_window_mode' }
  }
  if (typeof permission !== 'string' || !permission) {
    return { allowed: false, reason: 'invalid_permission' }
  }
  if (!trustedOrigin || !origin || origin !== trustedOrigin) {
    return { allowed: false, reason: 'untrusted_origin' }
  }
  if (!PERMISSION_ALLOWLIST[mode].includes(permission)) {
    return { allowed: false, reason: 'permission_not_allowed' }
  }
  return { allowed: true, reason: 'trusted_main_frame' }
}

/**
 * Main-process `wemux:invoke` authorization. The sender must be the active
 * main window's main frame on the exact trusted origin; remote mode receives no
 * local privileged IPC commands (and no preload bridge at all).
 */
export const authorizeDesktopIpc = ({
  mode,
  command,
  senderIsMainWindow = false,
  senderIsMainFrame = false,
  senderOrigin,
  trustedOrigin,
  allowedRemoteCommands = REMOTE_ALLOWED_IPC_COMMANDS,
} = {}) => {
  if (!senderIsMainWindow) {
    return { allowed: false, reason: 'sender_not_main_window' }
  }
  if (!senderIsMainFrame) {
    return { allowed: false, reason: 'sender_not_main_frame' }
  }
  if (mode !== 'local' && mode !== 'remote') {
    return { allowed: false, reason: 'invalid_window_mode' }
  }
  if (typeof command !== 'string' || !command.trim()) {
    return { allowed: false, reason: 'invalid_command' }
  }
  if (!trustedOrigin || !senderOrigin || senderOrigin !== trustedOrigin) {
    return { allowed: false, reason: 'untrusted_origin' }
  }
  if (mode === 'remote' && !allowedRemoteCommands.includes(command)) {
    return { allowed: false, reason: 'remote_ipc_denied' }
  }
  return { allowed: true, reason: 'trusted_main_frame' }
}
