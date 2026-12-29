// [INPUT]: Normalized native events (or explicit demo events fed only by the offline demo), display layout, monotonic clock.
// [OUTPUT]: In-memory cursor/ripple state, expiry deadlines and sanitized per-display frames; never touches input devices or storage.
// [POS]: Pure Agent cursor state machine behind the Mac overlay controller.
// [PROTOCOL]: Update this header and README.md when frame or event semantics change.

import {
  AGENT_CURSOR_DEFAULTS,
  AGENT_CURSOR_PROTOCOL_VERSION,
} from './protocol.mjs'
import {
  containsPoint,
  findDisplay,
  mapWindowScreenshotPoint,
  normalizeDisplays,
  sameRectangle,
  toDisplayLocal,
} from './geometry.mjs'

const RETIRED_SESSION_LIMIT = 64

export const createAgentCursorState = (options = {}) => {
  const cfg = { ...AGENT_CURSOR_DEFAULTS, ...options }
  const demo = options.demo === true
  let displays = normalizeDisplays(options.displays ?? [])
  let currentSession = null
  let lastSeq = -1
  let terminal = false
  let disconnected = false
  const retiredSessions = new Set()
  let windows = new Map()
  let cursor = null
  let ripples = []
  let lastMoveAt = -Infinity
  let lastClickAt = -Infinity
  let lastSeenAt = -Infinity
  let outcome = 'idle'
  let revision = 0
  let phaseCache = 'idle'

  const bump = () => {
    revision += 1
    return revision
  }

  const phaseAt = (now) => {
    if (now - lastClickAt < cfg.pressingMs) return 'clicking'
    if (now - lastMoveAt < cfg.movingMs) return 'moving'
    return 'resting'
  }

  const updatePhase = (now) => {
    const next = cursor ? phaseAt(now) : 'idle'
    if (next === phaseCache) return false
    phaseCache = next
    return true
  }

  const clearVisuals = (reason) => {
    const hadVisuals = Boolean(cursor || ripples.length || windows.size)
    cursor = null
    ripples = []
    windows.clear()
    phaseCache = 'idle'
    outcome = reason
    if (hadVisuals || reason) bump()
    return hadVisuals
  }

  const readRevision = (value) => (typeof value === 'number' ? String(value) : value)

  const displayForLogicalPoint = (point) => {
    let target = null
    if (point.displayId !== undefined) {
      target = displays.find((display) => String(display.id) === point.displayId) ?? null
      if (!target) return { display: null, reason: 'display-unknown' }
      if (!containsPoint(target.bounds, point.x, point.y)) return { display: null, reason: 'outside-display' }
      return { display: target, reason: null }
    }
    target = findDisplay(displays, point.x, point.y)
    return target ? { display: target, reason: null } : { display: null, reason: 'outside-display' }
  }

  const upsertWindow = (windowId, snapshot) => {
    const previous = windows.get(windowId)
    windows.set(windowId, {
      bounds: { ...snapshot.bounds },
      revision: snapshot.revision,
      observedAt: snapshot.observedAt,
    })
    if (!previous) return false
    const invalidated = previous.revision !== snapshot.revision || !sameRectangle(previous.bounds, snapshot.bounds)
    if (!invalidated) return false
    let changed = false
    if (cursor?.windowId === windowId) {
      cursor = null
      phaseCache = 'idle'
      changed = true
    }
    const remainingRipples = ripples.filter((ripple) => ripple.windowId !== windowId)
    if (remainingRipples.length !== ripples.length) {
      ripples = remainingRipples
      changed = true
    }
    return changed
  }

  const removeWindow = (windowId) => {
    windows.delete(windowId)
    let changed = false
    if (cursor?.windowId === windowId) {
      cursor = null
      phaseCache = 'idle'
      changed = true
    }
    const remainingRipples = ripples.filter((ripple) => ripple.windowId !== windowId)
    if (remainingRipples.length !== ripples.length) {
      ripples = remainingRipples
      changed = true
    }
    return changed
  }

  const resolvePoint = (point, now) => {
    if (point.space === 'desktop-logical') {
      const { display, reason } = displayForLogicalPoint(point)
      if (!display) return { ok: false, reason }
      return { ok: true, value: { x: point.x, y: point.y, displayId: display.id } }
    }
    if (point.space === 'window-screenshot') {
      const record = windows.get(point.windowId)
      if (!record) return { ok: false, reason: 'window-unknown' }
      const age = now - record.observedAt
      if (age > cfg.windowTtlMs || age < -cfg.windowTtlMs) {
        windows.delete(point.windowId)
        return { ok: false, reason: 'window-stale' }
      }
      if (record.revision !== point.windowRevision) return { ok: false, reason: 'window-revision-mismatch' }
      const global = mapWindowScreenshotPoint({
        x: point.x,
        y: point.y,
        screenshotWidth: point.screenshotWidth,
        screenshotHeight: point.screenshotHeight,
        windowBounds: record.bounds,
      })
      if (!global) return { ok: false, reason: 'invalid-window-bounds' }
      const display = findDisplay(displays, global.x, global.y)
      if (!display) return { ok: false, reason: 'outside-display' }
      return {
        ok: true,
        value: {
          x: global.x,
          y: global.y,
          displayId: display.id,
          windowId: point.windowId,
          windowRevision: record.revision,
        },
      }
    }
    return { ok: false, reason: 'unknown-coordinate-space' }
  }

  const reject = (reason) => ({ accepted: false, outcome: reason, revision })

  const ingest = (event, now = Date.now()) => {
    if (!event || typeof event !== 'object' || typeof event.sessionId !== 'string' || !event.sessionId) {
      return reject('invalid-event')
    }
    if (disconnected) return reject('disconnected')

    if (retiredSessions.has(event.sessionId)) return reject('retired-session')
    if (currentSession === null) {
      currentSession = event.sessionId
      lastSeq = -1
      terminal = false
    } else if (event.sessionId !== currentSession) {
      retiredSessions.add(currentSession)
      if (retiredSessions.size > RETIRED_SESSION_LIMIT) {
        const oldest = retiredSessions.values().next().value
        if (oldest !== undefined) retiredSessions.delete(oldest)
      }
      currentSession = event.sessionId
      lastSeq = -1
      terminal = false
      windows.clear()
      cursor = null
      ripples = []
      phaseCache = 'idle'
      lastMoveAt = -Infinity
      lastClickAt = -Infinity
      bump()
    }
    if (terminal) return reject('session-terminal')
    if (!Number.isInteger(event.seq) || event.seq <= lastSeq) return reject('stale-seq')
    lastSeq = event.seq
    lastSeenAt = now

    if (event.kind === 'heartbeat') {
      outcome = 'heartbeat'
      return { accepted: true, outcome, revision }
    }
    if (event.kind === 'idle') {
      lastMoveAt = -Infinity
      lastClickAt = -Infinity
      if (updatePhase(now)) bump()
      outcome = 'idle'
      return { accepted: true, outcome, revision }
    }
    if (event.kind === 'stop') {
      terminal = true
      clearVisuals('stopped')
      return { accepted: true, outcome: 'stopped', revision }
    }
    if (event.kind === 'disconnect') {
      disconnected = true
      terminal = true
      clearVisuals('disconnected')
      return { accepted: true, outcome: 'disconnected', revision }
    }
    if (event.kind === 'window') {
      let changed = false
      outcome = 'window'
      if (event.present) {
        changed = upsertWindow(event.windowId, {
          bounds: event.bounds,
          revision: event.revision,
          observedAt: event.observedAt,
        })
      } else {
        changed = removeWindow(event.windowId)
      }
      if (updatePhase(now)) changed = true
      if (changed) bump()
      return { accepted: true, outcome, revision }
    }
    if (event.kind !== 'cursor' && event.kind !== 'click') return reject('unknown-kind')
    if (!event.actor || event.actor.actorType !== 'bot') return reject('invalid-actor')

    const point = event.point
    if (!point || typeof point !== 'object') return reject('missing-point')
    if (point.space === 'window-screenshot' && point.window) {
      upsertWindow(point.windowId, {
        bounds: point.window.bounds,
        revision: readRevision(point.windowRevision),
        observedAt: point.window.observedAt,
      })
    }

    const resolved = resolvePoint(point, now)
    if (!resolved.ok) {
      const hid = Boolean(cursor)
      cursor = null
      phaseCache = 'idle'
      if (hid) bump()
      outcome = resolved.reason
      return { accepted: false, outcome, reason: resolved.reason, revision }
    }

    const label = event.actor.name || 'Wemux'
    const placed = resolved.value
    if (event.kind === 'click') {
      ripples.push({
        id: `${event.sessionId}:${event.seq}`,
        x: placed.x,
        y: placed.y,
        startedAt: now,
        windowId: placed.windowId ?? null,
      })
      while (ripples.length > cfg.maxRipples) ripples.shift()
      lastClickAt = now
      lastMoveAt = -Infinity
      cursor = { ...placed, label, snap: true }
      outcome = 'click'
    } else {
      lastMoveAt = now
      lastClickAt = -Infinity
      cursor = { ...placed, label, snap: false }
      outcome = 'cursor'
    }
    phaseCache = phaseAt(now)
    bump()
    return { accepted: true, outcome, revision, displayId: placed.displayId }
  }

  const tick = (now = Date.now()) => {
    let changed = false
    for (const [windowId, record] of [...windows.entries()]) {
      const age = now - record.observedAt
      if (age > cfg.windowTtlMs || age < -cfg.windowTtlMs) {
        windows.delete(windowId)
        if (cursor?.windowId === windowId) {
          cursor = null
          phaseCache = 'idle'
          outcome = 'window-stale'
          changed = true
        }
        const remainingRipples = ripples.filter((ripple) => ripple.windowId !== windowId)
        if (remainingRipples.length !== ripples.length) {
          ripples = remainingRipples
          changed = true
        }
      }
    }
    const activeRipples = ripples.filter((ripple) => now - ripple.startedAt < cfg.rippleMs)
    if (activeRipples.length !== ripples.length) {
      ripples = activeRipples
      changed = true
    }
    if ((cursor || ripples.length > 0) && currentSession !== null && lastSeenAt !== -Infinity
      && now - lastSeenAt > cfg.livenessTimeoutMs) {
      cursor = null
      ripples = []
      windows.clear()
      phaseCache = 'idle'
      outcome = 'liveness-lost'
      changed = true
    }
    if (updatePhase(now)) changed = true
    if (changed) bump()
    return { changed, outcome }
  }

  const nextTickAt = (now = Date.now()) => {
    let next = Infinity
    for (const ripple of ripples) {
      next = Math.min(next, Math.max(now, ripple.startedAt + cfg.rippleMs + 1))
    }
    if (cursor) {
      const pressDeadline = lastClickAt + cfg.pressingMs
      if (lastClickAt !== -Infinity && pressDeadline > now) next = Math.min(next, pressDeadline + 1)
      const moveDeadline = lastMoveAt + cfg.movingMs
      if (lastMoveAt !== -Infinity && moveDeadline > now) next = Math.min(next, moveDeadline + 1)
      if (cursor.windowId) {
        const record = windows.get(cursor.windowId)
        const windowDeadline = record ? record.observedAt + cfg.windowTtlMs : -Infinity
        if (record && windowDeadline >= now) next = Math.min(next, windowDeadline + 1)
      }
    }
    if ((cursor || ripples.length > 0) && currentSession !== null && lastSeenAt !== -Infinity) {
      next = Math.min(next, lastSeenAt + cfg.livenessTimeoutMs + 1)
    }
    return next === Infinity ? null : next
  }

  const getFrames = (now = Date.now()) => {
    const activeRipples = ripples.filter((ripple) => now - ripple.startedAt < cfg.rippleMs)
    const frames = []
    for (const display of displays) {
      const bounds = display.bounds
      let localCursor = null
      if (cursor && cursor.displayId === display.id) {
        const local = toDisplayLocal(cursor, display)
        if (local) {
          localCursor = {
            x: local.x,
            y: local.y,
            label: cursor.label,
            snap: cursor.snap === true,
          }
        }
      }
      const localRipples = []
      for (const ripple of activeRipples) {
        const local = toDisplayLocal(ripple, display)
        if (!local) continue
        localRipples.push({
          id: ripple.id,
          x: local.x,
          y: local.y,
          elapsed: Math.max(0, now - ripple.startedAt),
        })
      }
      if (!localCursor && localRipples.length === 0) continue
      frames.push({
        displayId: display.id,
        width: bounds.width,
        height: bounds.height,
        revision,
        visible: true,
        phase: localCursor ? phaseCache : 'idle',
        cursor: localCursor,
        ripples: localRipples,
        rippleMs: cfg.rippleMs,
        ...(demo ? { demo: true } : {}),
      })
    }
    return frames
  }

  const setDisplays = (nextDisplays) => {
    const normalized = normalizeDisplays(nextDisplays)
    if (JSON.stringify(normalized) === JSON.stringify(displays)) return false
    displays = normalized
    let changed = false
    if (cursor) {
      const hit = findDisplay(displays, cursor.x, cursor.y)
      if (!hit) {
        cursor = null
        phaseCache = 'idle'
        changed = true
      } else if (hit.id !== cursor.displayId) {
        cursor = { ...cursor, displayId: hit.id }
        changed = true
      }
    }
    const survivingRipples = ripples.filter((ripple) => Boolean(findDisplay(displays, ripple.x, ripple.y)))
    if (survivingRipples.length !== ripples.length) {
      ripples = survivingRipples
      changed = true
    }
    return changed
  }

  const resetConnection = () => {
    disconnected = false
    terminal = false
    currentSession = null
    lastSeq = -1
    windows.clear()
    cursor = null
    ripples = []
    lastMoveAt = -Infinity
    lastClickAt = -Infinity
    lastSeenAt = -Infinity
    phaseCache = 'idle'
    outcome = 'reset'
    bump()
  }

  /** Reject a corrupt/invalid stream and remove everything currently drawn. A new session is required. */
  const failClosed = (reason = 'invalid-event') => {
    terminal = currentSession !== null
    clearVisuals(reason)
  }

  /** Host-initiated stop (app quit, emergency stop): clear immediately; a fresh session can draw again. */
  const forceStop = (reason = 'stopped') => {
    terminal = currentSession !== null
    clearVisuals(reason)
  }

  /** Source disappeared: clear and stay closed until resetConnection() on a new attach. */
  const disconnect = (reason = 'disconnected') => {
    disconnected = true
    terminal = true
    clearVisuals(reason)
  }

  const getDiagnostics = (now = Date.now()) => ({
    protocolVersion: AGENT_CURSOR_PROTOCOL_VERSION,
    sessionId: currentSession,
    revision,
    terminal,
    disconnected,
    outcome,
    phase: phaseCache,
    windows: windows.size,
    cursor: cursor ? { ...cursor } : null,
    ripples: ripples.map((ripple) => ({ ...ripple })),
    frames: getFrames(now),
    nextTickAt: nextTickAt(now),
    ...(demo ? { demo: true } : {}),
  })

  const getDisplays = () => displays.map((display) => ({ ...display, bounds: { ...display.bounds } }))

  return {
    ingest,
    tick,
    nextTickAt,
    getFrames,
    setDisplays,
    getDisplays,
    resetConnection,
    failClosed,
    forceStop,
    disconnect,
    getDiagnostics,
    getRevision: () => revision,
  }
}
