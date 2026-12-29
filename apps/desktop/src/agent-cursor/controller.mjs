// [INPUT]: Authorized local worker events via attachSource(), Electron screen/BrowserWindow/session, clock and timers.
// [OUTPUT]: Per-display transparent click-through agent cursor windows; immediate hide on stop/disconnect/window expiry/app quit.
// [POS]: Desktop main-process Agent cursor overlay controller (macOS only; other platforms report unsupported and draw nothing).
// [PROTOCOL]: No worker/host code here. Workers feed parseAgentCursorEvent-compatible events through attachSource().

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AGENT_CURSOR_CHANNEL,
  AGENT_CURSOR_DEFAULTS,
  parseAgentCursorEvent,
} from './protocol.mjs'
import { normalizeDisplays } from './geometry.mjs'
import { createAgentCursorState } from './state.mjs'
import { createAgentCursorWindow, hardenOverlaySession } from './window.mjs'

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PRELOAD_PATH = path.join(moduleDirectory, 'preload.cjs')
const DEFAULT_RENDERER_PATH = path.join(moduleDirectory, 'renderer', 'index.html')
const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed']

const unsupportedOverlay = (platform) => Object.freeze({
  attachSource: () => false,
  detachSource: () => false,
  handleEvent: () => ({ accepted: false, outcome: 'unsupported-platform' }),
  start: () => false,
  stop: () => false,
  dispose: () => false,
  getFrames: () => [],
  getStatus: () => ({ supported: false, platform, started: false, attached: false, overlays: [], frames: [] }),
})

const sameDisplayGeometry = (left, right) => (
  Boolean(left && right)
  && left.id === right.id
  && left.scaleFactor === right.scaleFactor
  && left.bounds.x === right.bounds.x
  && left.bounds.y === right.bounds.y
  && left.bounds.width === right.bounds.width
  && left.bounds.height === right.bounds.height
)

const serialize = (value) => JSON.stringify(value)

export const createAgentCursorOverlay = (options = {}) => {
  const platform = options.platform ?? process.platform
  const supported = platform === 'darwin'
  if (!supported) return unsupportedOverlay(platform)

  const {
    app,
    screen,
    BrowserWindow,
    overlaySession = null,
    preloadPath = DEFAULT_PRELOAD_PATH,
    rendererPath = DEFAULT_RENDERER_PATH,
    logger = console,
  } = options
  if (!screen || typeof screen.getAllDisplays !== 'function' || typeof BrowserWindow !== 'function') {
    return unsupportedOverlay(platform)
  }
  const clock = typeof options.now === 'function' ? options.now : () => Date.now()
  const schedule = typeof options.schedule === 'function'
    ? options.schedule
    : (callback, delay) => {
        const handle = setTimeout(callback, delay)
        handle.unref?.()
        return handle
      }
  const cancelSchedule = typeof options.cancelSchedule === 'function'
    ? options.cancelSchedule
    : (handle) => clearTimeout(handle)
  const overlayIdleMs = Number.isFinite(options.overlayIdleMs) && options.overlayIdleMs > 0
    ? options.overlayIdleMs
    : AGENT_CURSOR_DEFAULTS.overlayIdleMs
  const stateOptions = options.stateOptions ?? {}
  const rippleMs = stateOptions.rippleMs ?? options.rippleMs ?? AGENT_CURSOR_DEFAULTS.rippleMs

  const readDisplays = () => {
    try {
      return normalizeDisplays(screen.getAllDisplays())
    } catch (error) {
      logger.warn?.('[agent-cursor] could not read display layout', error)
      return []
    }
  }

  let displays = readDisplays()
  const state = createAgentCursorState({ ...stateOptions, displays })
  const overlays = new Map()
  let started = false
  let disposed = false
  let attached = false
  let source = null
  let unsubscribe = null
  let tickHandle = null
  let idleHandle = null
  let sessionHardened = false
  let sessionHardenFailed = false

  const overlayForWindow = (win) => {
    for (const [displayId, entry] of overlays) {
      if (entry.win === win) return { displayId, entry }
    }
    return null
  }

  const cancelTick = () => {
    if (tickHandle !== null) {
      cancelSchedule(tickHandle)
      tickHandle = null
    }
  }

  const cancelIdle = () => {
    if (idleHandle !== null) {
      cancelSchedule(idleHandle)
      idleHandle = null
    }
  }

  const destroyOverlay = (displayId) => {
    const entry = overlays.get(displayId)
    if (!entry) return
    overlays.delete(displayId)
    entry.visible = false
    entry.pendingFrame = null
    const win = entry.win
    if (!win) return
    try {
      win.hide?.()
    } catch {
      // Window may already be gone.
    }
    try {
      if (!win.isDestroyed?.()) win.destroy?.()
    } catch {
      // Best effort teardown.
    }
  }

  const destroyAllOverlays = () => {
    for (const displayId of [...overlays.keys()]) destroyOverlay(displayId)
  }

  const buildClearFrame = (display) => ({
    displayId: display.id,
    width: display.bounds.width,
    height: display.bounds.height,
    revision: state.getRevision(),
    visible: false,
    phase: 'idle',
    cursor: null,
    ripples: [],
    rippleMs,
  })

  const failClosedFromOverlay = (displayId, error, reason) => {
    logger.warn?.(`[agent-cursor] overlay ${reason}`, error)
    destroyOverlay(displayId)
    state.failClosed('overlay-error')
  }

  const handleDidFinishLoad = (win) => {
    if (disposed) return
    const found = overlayForWindow(win)
    if (!found) return
    const { displayId, entry } = found
    if (entry.win.isDestroyed?.()) return
    entry.loaded = true
    const frame = entry.pendingFrame
    if (!frame) return
    try {
      entry.win.webContents.send(AGENT_CURSOR_CHANNEL, frame)
      entry.lastSent = serialize(frame)
      if (!entry.visible) {
        entry.win.showInactive()
        entry.visible = true
      }
    } catch (error) {
      failClosedFromOverlay(displayId, error, 'send failed on load')
      sync(clock())
    }
  }

  const handleWindowFailure = (win, error) => {
    if (disposed) return
    const found = overlayForWindow(win)
    if (!found) return
    failClosedFromOverlay(found.displayId, error, 'load failed')
    sync(clock())
  }

  const handleWindowGone = (win, reason) => {
    if (disposed) return
    const found = overlayForWindow(win)
    if (!found) return
    failClosedFromOverlay(found.displayId, new Error(String(reason)), 'renderer gone')
    sync(clock())
  }

  const createOverlay = (display) => {
    const entry = {
      display,
      win: null,
      loaded: false,
      visible: false,
      lastSent: null,
      pendingFrame: null,
    }
    try {
      entry.win = createAgentCursorWindow({
        BrowserWindow,
        display,
        preloadPath,
        rendererPath,
        overlaySession,
        onDidFinishLoad: handleDidFinishLoad,
        onFailed: handleWindowFailure,
        onGone: handleWindowGone,
      })
      overlays.set(display.id, entry)
      return entry
    } catch (error) {
      logger.warn?.('[agent-cursor] could not create overlay window', error)
      state.failClosed('overlay-create-failed')
      return null
    }
  }

  const reconcileDisplays = () => {
    const next = readDisplays()
    if (serialize(next) === serialize(displays)) return false
    for (const [displayId, entry] of [...overlays.entries()]) {
      const nextDisplay = next.find((display) => display.id === displayId)
      if (!nextDisplay || !sameDisplayGeometry(entry.display, nextDisplay)) {
        destroyOverlay(displayId)
      }
    }
    displays = next
    state.setDisplays(next)
    return true
  }

  const onTick = () => {
    tickHandle = null
    if (disposed) return
    const at = clock()
    state.tick(at)
    sync(at)
  }

  const scheduleTick = (now) => {
    cancelTick()
    const next = state.nextTickAt(now)
    if (next === null) return
    const delay = Math.max(0, next - now)
    tickHandle = schedule(onTick, delay)
  }

  const scheduleIdleCleanup = () => {
    if (idleHandle !== null || overlays.size === 0) return
    idleHandle = schedule(() => {
      idleHandle = null
      if (disposed) return
      if (state.getFrames(clock()).length > 0) return
      destroyAllOverlays()
    }, overlayIdleMs)
  }

  function sync(now) {
    if (disposed) return
    reconcileDisplays()
    const frames = state.getFrames(now)
    const active = new Map(frames.map((frame) => [frame.displayId, frame]))

    for (const [displayId, frame] of active) {
      const display = displays.find((candidate) => candidate.id === displayId)
      if (!display) continue
      let entry = overlays.get(displayId)
      if (entry && (entry.win?.isDestroyed?.() || !sameDisplayGeometry(entry.display, display))) {
        destroyOverlay(displayId)
        entry = undefined
      }
      if (!entry) entry = createOverlay(display)
      if (!entry) continue
      entry.pendingFrame = frame
      if (!entry.loaded || entry.win?.isDestroyed?.()) continue
      try {
        const sent = serialize(frame)
        if (entry.lastSent !== sent) {
          entry.win.webContents.send(AGENT_CURSOR_CHANNEL, frame)
          entry.lastSent = sent
        }
        if (!entry.visible) {
          entry.win.showInactive()
          entry.visible = true
        }
      } catch (error) {
        failClosedFromOverlay(displayId, error, 'send failed')
        break
      }
    }

    for (const [displayId, entry] of [...overlays.entries()]) {
      if (active.has(displayId)) continue
      entry.pendingFrame = null
      if (!entry.loaded || entry.win?.isDestroyed?.()) continue
      try {
        if (entry.visible) {
          const clearFrame = buildClearFrame(entry.display)
          entry.win.webContents.send(AGENT_CURSOR_CHANNEL, clearFrame)
          entry.lastSent = serialize(clearFrame)
          entry.win.hide()
        }
        entry.visible = false
      } catch (error) {
        failClosedFromOverlay(displayId, error, 'hide failed')
      }
    }

    if (state.getFrames(now).length > 0) cancelIdle()
    else scheduleIdleCleanup()
    scheduleTick(now)
  }

  const onScreenChanged = () => {
    if (disposed) return
    sync(clock())
  }

  const onBeforeQuit = () => {
    if (disposed) return
    // Hide immediately even if the quit gets cancelled; reset lets a later real event draw again.
    state.disconnect('app-quit')
    state.resetConnection()
    for (const entry of overlays.values()) {
      try {
        entry.win?.hide?.()
      } catch {
        // App is quitting.
      }
      entry.visible = false
      entry.pendingFrame = null
    }
  }

  function ensureStarted() {
    if (started || disposed) return
    started = true
    for (const eventName of DISPLAY_EVENTS) {
      screen.on?.(eventName, onScreenChanged)
    }
    app?.on?.('before-quit', onBeforeQuit)
    if (overlaySession && !sessionHardened && !sessionHardenFailed) {
      try {
        hardenOverlaySession(overlaySession)
        sessionHardened = true
      } catch (error) {
        sessionHardenFailed = true
        logger.warn?.('[agent-cursor] could not harden overlay session', error)
        state.failClosed('overlay-session-failed')
      }
    }
  }

  const detachSource = (reason = 'detached') => {
    if (!attached && !source) return false
    const pendingUnsubscribe = unsubscribe
    unsubscribe = null
    attached = false
    source = null
    try {
      pendingUnsubscribe?.()
    } catch (error) {
      logger.warn?.('[agent-cursor] event source unsubscribe failed', error)
    }
    if (!disposed) {
      state.disconnect(reason)
      sync(clock())
    }
    return true
  }

  const attachSource = (nextSource) => {
    if (disposed) return false
    if (!nextSource || typeof nextSource.subscribe !== 'function') {
      logger.warn?.('[agent-cursor] event source must expose subscribe(listener)')
      return false
    }
    ensureStarted()
    if (attached || source) detachSource('replaced')
    state.resetConnection()
    attached = true
    source = nextSource
    try {
      const result = nextSource.subscribe((event) => {
        handleEvent(event)
      })
      if (typeof result !== 'function') throw new Error('subscribe(listener) must return an unsubscribe function')
      unsubscribe = result
    } catch (error) {
      logger.warn?.('[agent-cursor] event source subscribe failed', error)
      unsubscribe = null
      attached = false
      source = null
      state.disconnect('source-error')
      sync(clock())
      return false
    }
    sync(clock())
    return true
  }

  function handleEvent(raw) {
    if (disposed) return { accepted: false, outcome: 'disposed' }
    if (!attached) return { accepted: false, outcome: 'unauthorized-source' }
    ensureStarted()
    const at = clock()
    const parsed = parseAgentCursorEvent(raw, { ...stateOptions, now: at })
    if (!parsed.ok) {
      if (parsed.failClosed) {
        state.failClosed(parsed.reason)
        sync(at)
      }
      return { accepted: false, outcome: parsed.reason, failClosed: parsed.failClosed }
    }
    const result = state.ingest(parsed.event, at)
    sync(at)
    return result
  }

  const start = () => {
    if (disposed) return false
    ensureStarted()
    sync(clock())
    return true
  }

  const stop = (reason = 'stopped') => {
    if (disposed) return false
    state.forceStop(reason)
    sync(clock())
    return true
  }

  const dispose = () => {
    if (disposed) return false
    disposed = true
    cancelTick()
    cancelIdle()
    const pendingUnsubscribe = unsubscribe
    unsubscribe = null
    attached = false
    source = null
    try {
      pendingUnsubscribe?.()
    } catch {
      // Best effort source teardown.
    }
    for (const eventName of DISPLAY_EVENTS) {
      if (typeof screen.removeListener === 'function') screen.removeListener(eventName, onScreenChanged)
      else screen.off?.(eventName, onScreenChanged)
    }
    if (typeof app?.removeListener === 'function') app.removeListener('before-quit', onBeforeQuit)
    else app?.off?.('before-quit', onBeforeQuit)
    state.disconnect('disposed')
    destroyAllOverlays()
    return true
  }

  const getStatus = (now = clock()) => ({
    supported: true,
    platform,
    started,
    attached,
    disposed,
    displayCount: displays.length,
    preloadPath,
    rendererPath,
    overlayIdleMs,
    overlays: [...overlays.values()].map((entry) => ({
      displayId: entry.display.id,
      bounds: { ...entry.display.bounds },
      loaded: entry.loaded,
      visible: entry.visible,
    })),
    state: state.getDiagnostics(now),
    frames: state.getFrames(now),
  })

  return {
    attachSource,
    detachSource,
    handleEvent,
    start,
    stop,
    dispose,
    getStatus,
    getFrames: (now = clock()) => state.getFrames(now),
  }
}
