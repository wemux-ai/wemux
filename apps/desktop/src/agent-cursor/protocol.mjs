// [INPUT]: Raw local events posted by the trusted worker event bridge (never renderer/remote input).
// [OUTPUT]: Strictly validated, normalized AgentCursorEvent values; demo/synthetic/human events fail closed.
// [POS]: Agent cursor overlay protocol v1 and wire contract shared by the desktop control plane and offline tests.
// [PROTOCOL]: Update this header and README.md when the event contract changes.

export const AGENT_CURSOR_PROTOCOL_VERSION = 1
export const AGENT_CURSOR_CHANNEL = 'wemux:agent-cursor:frame'
export const AGENT_CURSOR_PARTITION = 'wemux-agent-cursor'

export const AGENT_CURSOR_DEFAULTS = Object.freeze({
  eventTtlMs: 2_000,
  windowTtlMs: 1_500,
  futureSkewMs: 500,
  rippleMs: 520,
  movingMs: 160,
  pressingMs: 140,
  livenessTimeoutMs: 3_000,
  maxRipples: 8,
  maxLabelLength: 24,
  overlayIdleMs: 30_000,
})

const EVENT_KINDS = new Set(['cursor', 'click', 'window', 'idle', 'stop', 'disconnect', 'heartbeat'])
const CLICK_BUTTONS = new Set(['left', 'right', 'middle'])
const ACTOR_ID_MAX = 128
const SESSION_ID_MAX = 128
const WINDOW_ID_MAX = 256
const REVISION_MAX = 256

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const readString = (value, maxLength) => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength) return null
  return trimmed
}
const readRevision = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return readString(value, REVISION_MAX)
}
const readRectangle = (value) => {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (![x, y, width, height].every(isFiniteNumber) || width <= 0 || height <= 0) return null
  return { x, y, width, height }
}
const sanitizeLabel = (value, maxLength) => {
  if (typeof value !== 'string') return undefined
  // Keep one line of printable text; the renderer only assigns this via textContent.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
  return cleaned || undefined
}

const fail = (reason, failClosed = true) => ({ ok: false, reason, failClosed })

const parseActor = (raw, maxLabelLength) => {
  if (!isRecord(raw)) return null
  if (raw.actorType !== 'bot') return null
  const id = readString(raw.id, ACTOR_ID_MAX)
  if (!id) return null
  const name = sanitizeLabel(raw.name, maxLabelLength)
  return { actorType: 'bot', id, ...(name ? { name } : {}) }
}

const parseWindowSnapshot = (rawWindow) => {
  if (rawWindow !== undefined) {
    if (!isRecord(rawWindow)) return null
    const bounds = readRectangle(rawWindow.bounds)
    if (!bounds || !isFiniteNumber(rawWindow.observedAt)) return null
    return { bounds, observedAt: rawWindow.observedAt }
  }
  return undefined
}

/**
 * Production gate: accepts only authoritative native worker events. Offline demos never call this
 * function with simulated events; they feed the state reducer directly and are marked demo: true.
 */
export const parseAgentCursorEvent = (raw, options = {}) => {
  const cfg = { ...AGENT_CURSOR_DEFAULTS, ...options }
  const now = isFiniteNumber(options.now) ? options.now : Date.now()
  if (!isRecord(raw)) return fail('not-an-object')
  if (raw.v !== AGENT_CURSOR_PROTOCOL_VERSION) return fail('unsupported-version')
  if (!EVENT_KINDS.has(raw.kind)) return fail('unknown-kind')
  if (raw.origin !== 'native-action' || raw.authoritative !== true || raw.demo === true) {
    return fail('not-authoritative')
  }
  const sessionId = readString(raw.sessionId, SESSION_ID_MAX)
  if (!sessionId) return fail('invalid-session')
  if (!Number.isInteger(raw.seq) || raw.seq < 1) return fail('invalid-seq')
  if (!isFiniteNumber(raw.emittedAt) || raw.emittedAt <= 0) return fail('invalid-emitted-at')
  if (now - raw.emittedAt > cfg.eventTtlMs) return fail('event-stale', false)
  if (raw.emittedAt - now > cfg.futureSkewMs) return fail('event-from-future')

  const base = { kind: raw.kind, sessionId, seq: raw.seq, emittedAt: raw.emittedAt }

  if (raw.kind === 'heartbeat' || raw.kind === 'idle' || raw.kind === 'stop' || raw.kind === 'disconnect') {
    return { ok: true, event: base }
  }

  if (raw.kind === 'window') {
    const windowId = readString(raw.windowId, WINDOW_ID_MAX)
    if (!windowId || typeof raw.present !== 'boolean') return fail('invalid-window')
    if (!raw.present) return { ok: true, event: { ...base, windowId, present: false } }
    const bounds = readRectangle(raw.bounds)
    const revision = readRevision(raw.revision)
    if (!bounds || !revision || !isFiniteNumber(raw.observedAt)) return fail('invalid-window')
    return { ok: true, event: { ...base, windowId, present: true, bounds, revision, observedAt: raw.observedAt } }
  }

  const actor = parseActor(raw.actor, cfg.maxLabelLength)
  if (!actor) return fail('invalid-actor')
  if (!isRecord(raw.point)) return fail('missing-point')
  const rawPoint = raw.point

  if (rawPoint.space === 'desktop-logical') {
    if (!isFiniteNumber(rawPoint.x) || !isFiniteNumber(rawPoint.y)) return fail('invalid-coordinates')
    const displayId = rawPoint.displayId === undefined ? undefined : readString(rawPoint.displayId, SESSION_ID_MAX)
    if (rawPoint.displayId !== undefined && !displayId) return fail('invalid-display-id')
    const event = {
      ...base,
      actor,
      point: { space: 'desktop-logical', x: rawPoint.x, y: rawPoint.y, ...(displayId ? { displayId } : {}) },
    }
    if (raw.kind === 'click') {
      const button = raw.click?.button ?? 'left'
      const count = raw.click?.count ?? 1
      if (!CLICK_BUTTONS.has(button) || !Number.isInteger(count) || count < 1 || count > 3) return fail('invalid-click')
      event.click = { button, count }
    }
    return { ok: true, event }
  }

  if (rawPoint.space === 'window-screenshot') {
    const windowId = readString(rawPoint.windowId, WINDOW_ID_MAX)
    const windowRevision = readRevision(rawPoint.windowRevision)
    const { x, y, screenshotWidth, screenshotHeight } = rawPoint
    if (!windowId || !windowRevision) return fail('invalid-window-reference')
    if (![x, y, screenshotWidth, screenshotHeight].every(isFiniteNumber)) return fail('invalid-coordinates')
    if (screenshotWidth <= 0 || screenshotHeight <= 0) return fail('invalid-screenshot-size')
    if (x < 0 || y < 0 || x > screenshotWidth || y > screenshotHeight) return fail('point-outside-screenshot')
    const window = parseWindowSnapshot(rawPoint.window)
    if (rawPoint.window !== undefined && !window) return fail('invalid-window-snapshot')
    const event = {
      ...base,
      actor,
      point: {
        space: 'window-screenshot',
        x,
        y,
        screenshotWidth,
        screenshotHeight,
        windowId,
        windowRevision,
        ...(window ? { window } : {}),
      },
    }
    if (raw.kind === 'click') {
      const button = raw.click?.button ?? 'left'
      const count = raw.click?.count ?? 1
      if (!CLICK_BUTTONS.has(button) || !Number.isInteger(count) || count < 1 || count > 3) return fail('invalid-click')
      event.click = { button, count }
    }
    return { ok: true, event }
  }

  return fail('unknown-coordinate-space')
}
