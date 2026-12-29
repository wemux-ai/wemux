// [INPUT]: Raw bot status snapshots from the trusted desktop host, overlay renderer actions, and IPC sender ids.
// [OUTPUT]: Sanitized overlay snapshots (no messages, prompts, paths, tokens, approval codes, session ids, or stop keys; optional opaque stopVersion assigned by main), strict action validation (stop actions require stopVersion and a per-click actionId; no approval actions), main-chat target builder, and fixed notice codes.
// [POS]: Pure, Electron-free contract shared by the dynamic island, left agent dock, overlay preload, and desktop entrypoint.
// [PROTOCOL]: Update this header when the overlay snapshot/action contract changes, then check the overlay README and tests.

export const OVERLAY_CHANNELS = Object.freeze({
  state: 'wemux:overlay:state',
  layout: 'wemux:overlay:layout',
  notice: 'wemux:overlay:notice',
  action: 'wemux:overlay:action',
  interactive: 'wemux:overlay:interactive',
  ready: 'wemux:overlay:ready',
})

export const OVERLAY_KINDS = Object.freeze(['island', 'dock'])

export const BOT_STATUSES = Object.freeze(['running', 'waiting', 'completed', 'error', 'idle'])

export const ACTIVE_BOT_STATUSES = Object.freeze(['running', 'waiting', 'completed', 'error'])

export const BOT_STATUS_PRIORITY = Object.freeze({
  waiting: 0,
  error: 1,
  running: 2,
  completed: 3,
  idle: 4,
})

export const OVERLAY_ACTION_TYPES = Object.freeze([
  'open-chat',
  'stop-bot',
  'set-expanded',
  'collapse',
  'dismiss',
])

export const OVERLAY_NOTICES = Object.freeze([
  'stop_failed',
  'stop_unavailable',
  'action_unavailable',
  'host_error',
])

export const MAX_BOTS = 24
export const MAX_BOT_NAME_LENGTH = 40
export const MAX_BOT_ID_LENGTH = 128
export const TERMINAL_STATUS_TTL_MS = 15 * 60 * 1000

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g
const URL_PATTERN = /\b(?:https?:\/\/|www\.)\S+/gi
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const SECRET_PATTERN = /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|Bearer\s+[A-Za-z0-9._~+/-]{8,})\b/gi
const LONG_TOKEN_PATTERN = /\b(?=[A-Za-z0-9_-]{24,}\b)(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]+\b/g
const LOCAL_PATH_PATTERN = /(?:\/Users\/|\/home\/|\/private\/|\/var\/|\/tmp\/|[A-Za-z]:\\)\S+/g
const BOT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const STOP_ACTION_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const truncateCodePoints = (value, maxLength) => {
  const characters = Array.from(value)
  if (characters.length <= maxLength) return value
  return `${characters.slice(0, Math.max(0, maxLength - 1)).join('')}…`
}

export const sanitizeBotId = (value) => {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!BOT_ID_PATTERN.test(trimmed)) return ''
  return trimmed
}

/**
 * Bot names are display-only. Strip control/bidi characters, redact URLs,
 * emails, credentials, local paths and token-like strings, then bound length.
 * The overlay never receives message text, prompts, tool args, or titles.
 */
export const sanitizeBotName = (value, fallback = 'Bot') => {
  if (typeof value !== 'string') return fallback
  let text = value.replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return fallback
  text = text
    .replace(URL_PATTERN, '[link]')
    .replace(EMAIL_PATTERN, '[email]')
    .replace(SECRET_PATTERN, '[redacted]')
    .replace(LOCAL_PATH_PATTERN, '[path]')
    .replace(LONG_TOKEN_PATTERN, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return fallback
  return truncateCodePoints(text, MAX_BOT_NAME_LENGTH)
}

export const normalizeBotStatus = (value) => {
  if (typeof value !== 'string') return 'idle'
  switch (value.trim().toLowerCase()) {
    case 'running':
    case 'thinking':
    case 'executing':
      return 'running'
    case 'waiting':
    case 'pending_approval':
    case 'awaiting_approval':
      return 'waiting'
    case 'completed':
    case 'complete':
      return 'completed'
    case 'error':
    case 'failed':
      return 'error'
    case 'idle':
    default:
      return 'idle'
  }
}

export const normalizeTimestamp = (value) => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

const normalizeLocale = (value) => (value === 'en' ? 'en' : 'zh')

const normalizeRevision = (value) => (
  Number.isInteger(value) && value >= 0 ? value : 0
)

export const normalizeStopVersion = (value) => (
  Number.isSafeInteger(value) && value > 0 ? value : 0
)

export const normalizeStopActionId = (value) => (
  typeof value === 'string' && STOP_ACTION_ID_PATTERN.test(value) ? value : ''
)

/**
 * Build the only snapshot shape the overlay renderer can ever see.
 * Unknown fields are dropped; terminal statuses older than terminalTtlMs
 * decay to idle so stale completions/errors do not linger on screen.
 */
export const sanitizeOverlaySnapshot = (raw, {
  nowMs = Date.now(),
  terminalTtlMs = TERMINAL_STATUS_TTL_MS,
  maxBots = MAX_BOTS,
} = {}) => {
  const source = isPlainObject(raw) ? raw : {}
  const rawBots = Array.isArray(source.bots) ? source.bots : []
  const safeNow = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now()
  const safeTtl = Number.isFinite(terminalTtlMs) && terminalTtlMs >= 0 ? terminalTtlMs : TERMINAL_STATUS_TTL_MS
  const safeMaxBots = Number.isInteger(maxBots) && maxBots > 0 ? Math.min(maxBots, MAX_BOTS) : MAX_BOTS
  const byId = new Map()

  for (const rawBot of rawBots) {
    if (!isPlainObject(rawBot)) continue
    const id = sanitizeBotId(rawBot.id)
    if (!id) continue
    let status = normalizeBotStatus(rawBot.status)
    const updatedAt = normalizeTimestamp(rawBot.updatedAt)
    if ((status === 'completed' || status === 'error') && updatedAt > 0 && safeNow - updatedAt > safeTtl) {
      status = 'idle'
    }
    const canStop = rawBot.canStop === true && (status === 'running' || status === 'waiting')
    const stopVersion = canStop ? normalizeStopVersion(rawBot.stopVersion) : 0
    byId.set(id, Object.freeze({
      id,
      name: sanitizeBotName(rawBot.name, 'Bot'),
      status,
      updatedAt,
      canStop,
      ...(stopVersion ? { stopVersion } : {}),
    }))
  }

  const bots = Object.freeze(Array.from(byId.values()).slice(0, safeMaxBots))
  return Object.freeze({
    revision: normalizeRevision(source.revision),
    locale: normalizeLocale(source.locale),
    updatedAt: safeNow,
    bots,
  })
}

/**
 * Strict action allowlist. Approval, rejection, permission, and arbitrary
 * host commands are deliberately not representable.
 */
export const validateOverlayAction = (raw) => {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') {
    return { ok: false, reason: 'invalid_action' }
  }
  switch (raw.type) {
    case 'open-chat': {
      const botId = sanitizeBotId(raw.botId)
      if (!botId) return { ok: false, reason: 'invalid_bot_id' }
      return { ok: true, action: Object.freeze({ type: 'open-chat', botId }) }
    }
    case 'stop-bot': {
      const botId = sanitizeBotId(raw.botId)
      if (!botId) return { ok: false, reason: 'invalid_bot_id' }
      const stopVersion = normalizeStopVersion(raw.stopVersion)
      if (!stopVersion) return { ok: false, reason: 'invalid_stop_version' }
      const actionId = normalizeStopActionId(raw.actionId)
      if (!actionId) return { ok: false, reason: 'invalid_action_id' }
      return { ok: true, action: Object.freeze({ type: 'stop-bot', botId, stopVersion, actionId }) }
    }
    case 'set-expanded': {
      if (typeof raw.expanded !== 'boolean') return { ok: false, reason: 'invalid_expanded' }
      return { ok: true, action: Object.freeze({ type: 'set-expanded', expanded: raw.expanded }) }
    }
    case 'collapse':
      return { ok: true, action: Object.freeze({ type: 'collapse' }) }
    case 'dismiss':
      return { ok: true, action: Object.freeze({ type: 'dismiss' }) }
    default:
      return { ok: false, reason: 'unsupported_action' }
  }
}

/**
 * The dock and island always target the existing main chat page for a Bot.
 * No session id, workspace session id, or sub-session UI is ever requested.
 */
export const buildMainChatTarget = (botId) => {
  const id = sanitizeBotId(botId)
  if (!id) return null
  return Object.freeze({
    route: '/chat',
    query: Object.freeze({ agentId: id }),
  })
}

export const normalizeOverlayNotice = (code) => (
  typeof code === 'string' && OVERLAY_NOTICES.includes(code) ? code : null
)

export const isAllowedOverlaySender = (webContentsId, allowedIds) => {
  if (!Number.isInteger(webContentsId)) return false
  if (allowedIds instanceof Set) return allowedIds.has(webContentsId)
  if (Array.isArray(allowedIds)) return allowedIds.includes(webContentsId)
  return false
}

export const isPlainOverlayObject = isPlainObject
