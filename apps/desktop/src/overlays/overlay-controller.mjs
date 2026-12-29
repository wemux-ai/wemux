// [INPUT]: Injected Electron window/screen callbacks, shared preference store, trusted host callbacks, and sanitized bot snapshots.
// [OUTPUT]: Shared overlay window lifecycle: display reconciliation, collapsed/expanded bounds, click-through + keyboard focus, strict action routing, trusted stop/open-chat delegation, and closable persistence.
// [POS]: Electron-free base controller for DynamicIslandController and AgentDockController; real Electron objects are injected by desktop-overlays.mjs.
// [PROTOCOL]: Never call network/stop/approval APIs here; only host.openMainChat(botId) and host.stopBot(botId, clickedState, stopVersion) are delegated. The clicked display version and state bind stop to the rendered active target without carrying session ids, stop keys, or content. Stop action ids are consumed once so replaying the same button event after a response cannot issue a second stop; a failed stop is retried only by a new click with a fresh action id.

import {
  OVERLAY_CHANNELS,
  normalizeOverlayNotice,
  normalizeStopActionId,
  sanitizeOverlaySnapshot,
  validateOverlayAction,
} from './overlay-contract.mjs'
import { rectsEqual, resolveTargetDisplays } from './overlay-geometry.mjs'

const MAX_SEEN_STOP_ACTIONS = 256

export class OverlayWindowController {
  constructor(options = {}) {
    const {
      kind,
      createWindow,
      loadWindow,
      getDisplays,
      getPrimaryDisplay,
      getMainWindow = () => null,
      getFocusedWindow = () => null,
      host = {},
      store,
      logger = console,
      now = Date.now,
      terminalTtlMs,
      allowStop = false,
    } = options
    if (kind !== 'island' && kind !== 'dock') throw new Error('overlay kind must be island or dock')
    if (typeof createWindow !== 'function') throw new Error('createWindow is required')
    if (typeof loadWindow !== 'function') throw new Error('loadWindow is required')
    if (typeof getDisplays !== 'function') throw new Error('getDisplays is required')
    if (typeof getPrimaryDisplay !== 'function') throw new Error('getPrimaryDisplay is required')
    if (!store || typeof store.get !== 'function' || typeof store.update !== 'function') {
      throw new Error('overlay preference store is required')
    }

    this.kind = kind
    this.allowStop = allowStop === true
    this.createWindow = createWindow
    this.loadWindow = loadWindow
    this.getDisplays = getDisplays
    this.getPrimaryDisplay = getPrimaryDisplay
    this.getMainWindow = getMainWindow
    this.getFocusedWindow = getFocusedWindow
    this.host = host && typeof host === 'object' ? host : {}
    this.store = store
    this.logger = logger
    this.now = typeof now === 'function' ? now : Date.now
    this.terminalTtlMs = terminalTtlMs

    this.window = null
    this.loadedWindow = null
    this.layout = null
    this.mode = 'collapsed'
    this.snapshot = sanitizeOverlaySnapshot({ bots: [] }, { nowMs: this.now() })
    this.pendingStops = new Set()
    this.seenStopActionIds = new Set()
    this.interactive = false
    this.keyboard = false
    this.previousFocus = null
    this.disposed = false
    this.destroying = false
    this.applyingBounds = false
    this.loadGeneration = 0
  }

  getPreferences() {
    return this.store.get()[this.kind]
  }

  isEnabled() {
    return this.getPreferences().enabled === true
  }

  getSnapshot() {
    return this.snapshot
  }

  getMode() {
    return this.mode
  }

  getLayout() {
    if (!this.layout) return null
    return { ...this.layout, pendingStopIds: [...this.pendingStops] }
  }

  getWindow() {
    return this.window
  }

  getRendererId() {
    const win = this.window
    if (!win || win.isDestroyed?.()) return null
    return win.webContents?.id ?? null
  }

  isRenderer(webContentsId) {
    const expected = this.getRendererId()
    return expected !== null && webContentsId === expected
  }

  computeLayout(_display, _context) {
    throw new Error('computeLayout must be implemented by an overlay controller')
  }

  enable() {
    if (this.disposed) return
    this.store.update(this.kind, { enabled: true })
    this.reconcile()
  }

  disable() {
    if (this.disposed) return
    this.store.update(this.kind, { enabled: false })
    this.destroyWindow()
    this.mode = 'collapsed'
    this.pendingStops.clear()
    this.restoreFocus()
  }

  toggle() {
    if (this.isEnabled()) this.disable()
    else this.enable()
  }

  updatePreferences(patch) {
    if (this.disposed) return this.getPreferences()
    this.store.update(this.kind, patch)
    this.reconcile()
    this.sendLayout()
    return this.getPreferences()
  }

  setSnapshot(raw) {
    if (this.disposed) return this.snapshot
    const snapshot = sanitizeOverlaySnapshot(raw, {
      nowMs: this.now(),
      ...(this.terminalTtlMs !== undefined ? { terminalTtlMs: this.terminalTtlMs } : {}),
    })
    this.snapshot = snapshot
    for (const botId of [...this.pendingStops]) {
      const bot = this.findBot(botId)
      if (!bot || !bot.canStop || (bot.status !== 'running' && bot.status !== 'waiting')) {
        this.pendingStops.delete(botId)
      }
    }
    this.sendState()
    if (this.isEnabled()) {
      if (this.mode === 'expanded' || !this.window) this.reconcile()
      else this.sendLayout()
    }
    return snapshot
  }

  reconcile() {
    if (this.disposed) return
    if (!this.isEnabled()) {
      this.destroyWindow()
      return
    }
    const preferences = this.getPreferences()
    const mainWindow = this.getMainWindow()
    const mainWindowBounds = mainWindow && !mainWindow.isDestroyed?.() ? mainWindow.getBounds?.() ?? null : null
    const targets = resolveTargetDisplays({
      displays: this.getDisplays(),
      primaryDisplay: this.getPrimaryDisplay(),
      mainWindowBounds,
      policy: preferences.displayPolicy,
      displayId: preferences.displayId,
      allowAll: false,
    })
    const display = targets[0]
    if (!display) {
      this.destroyWindow()
      return
    }
    const layout = this.computeLayout(display, {
      expanded: this.mode === 'expanded',
      botCount: this.snapshot.bots.length,
      zoom: preferences.zoom,
      preferences,
    })
    this.layout = layout

    let win = this.window
    if (!win || win.isDestroyed?.()) {
      win = this.createWindow(layout.bounds)
      this.window = win
      this.loadedWindow = null
      this.setupWindow(win)
      const generation = ++this.loadGeneration
      Promise.resolve()
        .then(() => this.loadWindow(win))
        .then(() => {
          if (this.disposed || this.window !== win || win.isDestroyed?.() || generation !== this.loadGeneration) return
          this.loadedWindow = win
          if (this.layout) this.applyZoom(win, this.layout.zoom)
          this.sendState()
          this.sendLayout()
          if (this.isEnabled() && !win.isVisible?.()) win.showInactive?.()
        })
        .catch((error) => {
          if (this.window !== win) return
          this.logWarn('failed to load overlay window', error)
          this.destroyWindow()
          if (this.isEnabled()) this.store.update(this.kind, { enabled: false })
        })
    }

    this.applyBounds(win, layout.bounds)
    this.applyZoom(win, layout.zoom)
    if (this.loadedWindow === win && this.isEnabled() && !win.isVisible?.()) win.showInactive?.()
    this.sendLayout()
  }

  setupWindow(win) {
    win.setHasShadow?.(false)
    win.setFocusable?.(false)
    win.setIgnoreMouseEvents?.(true, { forward: true })
    win.on?.('blur', () => {
      if (this.window === win && this.mode === 'expanded') this.collapse()
    })
    win.on?.('closed', () => this.handleWindowClosed(win))
    win.on?.('move', () => this.enforceBounds(win))
    win.on?.('resize', () => this.enforceBounds(win))
    win.once?.('ready-to-show', () => {
      if (this.window === win && this.isEnabled() && !win.isDestroyed?.()) win.showInactive?.()
    })
    win.webContents?.on?.('did-finish-load', () => {
      if (this.window !== win) return
      if (this.layout) this.applyZoom(win, this.layout.zoom)
      this.sendState()
      this.sendLayout()
    })
    win.webContents?.on?.('did-navigate', () => {
      if (this.window !== win || !this.layout) return
      this.applyZoom(win, this.layout.zoom)
    })
    win.webContents?.on?.('render-process-gone', () => {
      if (this.window !== win) return
      this.destroyWindow()
      if (this.isEnabled()) this.store.update(this.kind, { enabled: false })
    })
    win.webContents?.on?.('will-navigate', (event) => {
      event?.preventDefault?.()
    })
    win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }))
    win.webContents?.on?.('will-attach-webview', (event) => {
      event?.preventDefault?.()
    })
  }

  applyBounds(win, bounds) {
    if (!win || win.isDestroyed?.() || !bounds) return
    const current = win.getBounds?.()
    if (current && rectsEqual(current, bounds)) return
    this.applyingBounds = true
    try {
      win.setBounds?.(bounds, false)
    } finally {
      this.applyingBounds = false
    }
  }

  enforceBounds(win) {
    if (this.applyingBounds || this.window !== win || !this.layout || win.isDestroyed?.()) return
    const current = win.getBounds?.()
    if (current && !rectsEqual(current, this.layout.bounds)) this.applyBounds(win, this.layout.bounds)
  }

  applyZoom(win, zoom) {
    const webContents = win?.webContents
    if (!webContents || typeof webContents.setZoomFactor !== 'function') return
    const current = typeof webContents.getZoomFactor === 'function' ? webContents.getZoomFactor() : null
    if (current !== zoom) webContents.setZoomFactor(zoom)
  }

  destroyWindow() {
    const win = this.window
    this.window = null
    this.loadedWindow = null
    this.layout = null
    this.interactive = false
    this.keyboard = false
    this.loadGeneration += 1
    if (!win) return
    this.destroying = true
    try {
      if (!win.isDestroyed?.()) win.destroy?.()
    } finally {
      this.destroying = false
    }
  }

  handleWindowClosed(win) {
    if (this.window !== win) return
    this.window = null
    this.loadedWindow = null
    this.layout = null
    this.interactive = false
    this.keyboard = false
    if (this.destroying || this.disposed) return
    if (this.isEnabled()) this.store.update(this.kind, { enabled: false })
    this.mode = 'collapsed'
    this.pendingStops.clear()
    this.restoreFocus()
  }

  applyInteractive(interactive, keyboard) {
    this.interactive = interactive === true
    this.keyboard = keyboard === true
    const win = this.window
    if (!win || win.isDestroyed?.()) return
    win.setIgnoreMouseEvents?.(!this.interactive, { forward: true })
    win.setFocusable?.(this.keyboard)
  }

  expand() {
    if (this.disposed || !this.isEnabled() || this.mode === 'expanded') return
    const focused = this.getFocusedWindow?.()
    if (focused && focused !== this.window && !focused.isDestroyed?.()) this.previousFocus = focused
    this.mode = 'expanded'
    this.reconcile()
    this.applyInteractive(true, true)
    const win = this.window
    if (win && !win.isDestroyed?.()) {
      win.setFocusable?.(true)
      win.focus?.()
    }
    this.sendLayout()
  }

  collapse() {
    if (this.mode === 'collapsed') {
      this.applyInteractive(false, false)
      return
    }
    this.mode = 'collapsed'
    this.applyInteractive(false, false)
    this.reconcile()
    this.sendLayout()
    this.restoreFocus()
  }

  restoreFocus() {
    const previous = this.previousFocus
    this.previousFocus = null
    if (!previous || previous === this.window || previous.isDestroyed?.()) return
    const focusPrevious = () => {
      if (previous.isDestroyed?.()) return
      // Do not steal focus from another window the user has since activated
      // (for example the other overlay panel or a different app window).
      const focused = this.getFocusedWindow?.()
      if (focused && focused !== this.window && focused !== previous && !focused.isDestroyed?.()) return
      try {
        previous.focus?.()
      } catch {}
    }
    if (typeof queueMicrotask === 'function') queueMicrotask(focusPrevious)
    else focusPrevious()
  }

  sendState() {
    const win = this.window
    if (!win || win.isDestroyed?.() || !win.webContents) return
    win.webContents.send?.(OVERLAY_CHANNELS.state, this.snapshot)
  }

  sendLayout() {
    const win = this.window
    if (!win || win.isDestroyed?.() || !win.webContents || !this.layout) return
    win.webContents.send?.(OVERLAY_CHANNELS.layout, {
      ...this.layout,
      pendingStopIds: [...this.pendingStops],
    })
  }

  sendNotice(code) {
    const notice = normalizeOverlayNotice(code)
    if (!notice) return
    const win = this.window
    if (!win || win.isDestroyed?.() || !win.webContents) return
    win.webContents.send?.(OVERLAY_CHANNELS.notice, { code: notice })
  }

  handleInteractive(rendererId, payload) {
    if (!this.isRenderer(rendererId)) return { ok: false, reason: 'unauthorized_sender' }
    if (this.mode === 'expanded') {
      this.applyInteractive(true, true)
      return { ok: true }
    }
    const interactive = Boolean(payload && payload.interactive === true)
    this.applyInteractive(interactive, false)
    return { ok: true }
  }

  handleReady(rendererId) {
    if (!this.isRenderer(rendererId)) return { ok: false, reason: 'unauthorized_sender' }
    this.sendState()
    this.sendLayout()
    return { ok: true }
  }

  async handleAction(rendererId, rawAction) {
    if (!this.isRenderer(rendererId)) return { ok: false, reason: 'unauthorized_sender' }
    const validated = validateOverlayAction(rawAction)
    if (!validated.ok) return validated
    const action = validated.action
    switch (action.type) {
      case 'set-expanded':
        if (action.expanded) this.expand()
        else this.collapse()
        return { ok: true }
      case 'collapse':
        this.collapse()
        return { ok: true }
      case 'dismiss':
        this.disable()
        return { ok: true }
      case 'open-chat':
        return this.handleOpenChat(action.botId)
      case 'stop-bot':
        return this.handleStopBot(action.botId, action.stopVersion, action.actionId)
      default:
        return { ok: false, reason: 'unsupported_action' }
    }
  }

  findBot(botId) {
    return this.snapshot.bots.find((bot) => bot.id === botId) ?? null
  }

  async handleOpenChat(botId) {
    const bot = this.findBot(botId)
    if (!bot) return { ok: false, reason: 'unknown_bot' }
    const openMainChat = this.host?.openMainChat
    if (typeof openMainChat !== 'function') {
      this.sendNotice('action_unavailable')
      return { ok: false, reason: 'action_unavailable' }
    }
    try {
      const result = await openMainChat(botId)
      if (result && result.ok === false) {
        this.sendNotice('action_unavailable')
        return { ok: false, reason: 'action_unavailable' }
      }
      this.collapse()
      return { ok: true }
    } catch (error) {
      this.logWarn('open main chat failed', error)
      this.sendNotice('host_error')
      return { ok: false, reason: 'host_error' }
    }
  }

  async handleStopBot(botId, stopVersion, actionId) {
    if (!this.allowStop) return { ok: false, reason: 'unsupported_action' }
    const normalizedActionId = normalizeStopActionId(actionId)
    if (!normalizedActionId) return { ok: false, reason: 'invalid_action_id' }
    if (this.seenStopActionIds.has(normalizedActionId)) {
      return { ok: false, reason: 'duplicate_action' }
    }
    this.seenStopActionIds.add(normalizedActionId)
    if (this.seenStopActionIds.size > MAX_SEEN_STOP_ACTIONS) {
      const oldest = this.seenStopActionIds.values().next().value
      this.seenStopActionIds.delete(oldest)
    }
    const bot = this.findBot(botId)
    if (!bot) return { ok: false, reason: 'unknown_bot' }
    if (!bot.canStop || (bot.status !== 'running' && bot.status !== 'waiting')) {
      this.sendNotice('stop_unavailable')
      return { ok: false, reason: 'stop_unavailable' }
    }
    if (!Number.isSafeInteger(stopVersion) || stopVersion <= 0) {
      return { ok: false, reason: 'invalid_stop_version' }
    }
    if (bot.stopVersion !== stopVersion) {
      this.sendNotice('stop_unavailable')
      return { ok: false, reason: 'stop_target_changed' }
    }
    if (this.pendingStops.has(botId)) return { ok: false, reason: 'stop_pending' }
    const stopBot = this.host?.stopBot
    if (typeof stopBot !== 'function') {
      this.sendNotice('stop_unavailable')
      return { ok: false, reason: 'stop_unavailable' }
    }
    this.pendingStops.add(botId)
    this.sendLayout()
    try {
      const result = await stopBot(
        botId,
        { status: bot.status, updatedAt: bot.updatedAt },
        stopVersion,
      )
      if (!result || result.ok !== true) {
        this.sendNotice('stop_failed')
        return { ok: false, reason: 'stop_failed' }
      }
      return { ok: true }
    } catch (error) {
      this.logWarn('stop bot failed', error)
      this.sendNotice('stop_failed')
      return { ok: false, reason: 'stop_failed' }
    } finally {
      this.pendingStops.delete(botId)
      this.sendLayout()
    }
  }

  logWarn(message, error) {
    const code = error && typeof error === 'object' ? (error.code || error.name || 'error') : 'error'
    this.logger?.warn?.('[desktop-overlays]', message, code)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.destroyWindow()
    this.pendingStops.clear()
    this.seenStopActionIds.clear()
    this.previousFocus = null
    this.mode = 'collapsed'
  }
}
