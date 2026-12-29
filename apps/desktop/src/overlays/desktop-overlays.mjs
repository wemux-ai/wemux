// [INPUT]: Electron app/BrowserWindow/ipcMain/screen, a trusted host adapter (openMainChat/stopBot/subscribe), and optional main-window getter.
// [OUTPUT]: One serial integration entrypoint that creates both overlays, registers sender-authorized overlay IPC once, wires display/main-window reconciliation, and exposes show/hide/toggle/setSnapshot/dispose.
// [POS]: Desktop main-process entrypoint for apps/desktop/src/main.mjs (wiring pending; main.mjs is owned by another workstream). No existing file is modified by this module.
// [PROTOCOL]: Defaults keep both overlays disabled; no network, permission, approval, or stop API lives here. host.stopBot must call an existing trusted stop entry.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentDockController } from './agent-dock.mjs'
import { DynamicIslandController } from './dynamic-island.mjs'
import { OVERLAY_CHANNELS, sanitizeOverlaySnapshot } from './overlay-contract.mjs'
import { createOverlayPreferenceStore } from './overlay-preferences.mjs'

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PRELOAD_PATH = path.join(moduleDirectory, 'overlay-preload.cjs')
const DEFAULT_RENDERER_ROOT = path.join(moduleDirectory, 'renderer')
const OVERLAY_PARTITION = 'wemux-overlay'
const SCREEN_EVENTS = Object.freeze(['display-added', 'display-removed', 'display-metrics-changed'])
const MAIN_WINDOW_EVENTS = Object.freeze(['move', 'moved', 'resize', 'resized', 'enter-full-screen', 'leave-full-screen'])
const registeredIpcMains = new WeakSet()

export const createDesktopOverlays = ({
  app = null,
  BrowserWindow,
  ipcMain,
  screen,
  host = {},
  getMainWindow = () => null,
  getFocusedWindow = null,
  userDataPath = null,
  preferencesPath = null,
  preloadPath = DEFAULT_PRELOAD_PATH,
  rendererRoot = DEFAULT_RENDERER_ROOT,
  initialPreferences = null,
  onPreferencesChanged = null,
  logger = console,
  platform = process.platform,
  now = Date.now,
  terminalTtlMs,
} = {}) => {
  if (!BrowserWindow) throw new Error('BrowserWindow is required')
  if (!ipcMain) throw new Error('ipcMain is required')
  if (!screen) throw new Error('screen is required')
  if (registeredIpcMains.has(ipcMain)) throw new Error('overlay IPC is already registered for this ipcMain')

  const resolvedUserDataPath = userDataPath
    || (app && typeof app.getPath === 'function' ? app.getPath('userData') : null)
  const resolvedPreferencesPath = preferencesPath
    || (resolvedUserDataPath ? path.join(resolvedUserDataPath, 'desktop-overlays.json') : null)
  const store = createOverlayPreferenceStore({
    filePath: resolvedPreferencesPath,
    initial: initialPreferences,
    onError: (error) => logger?.warn?.('[desktop-overlays] failed to persist preferences', error?.code || error?.name || 'error'),
  })
  const unsubscribePreferences = typeof onPreferencesChanged === 'function'
    ? store.subscribe((preferences) => {
      try {
        onPreferencesChanged(preferences)
      } catch (error) {
        logger?.warn?.('[desktop-overlays] preference listener failed', error?.code || error?.name || 'error')
      }
    })
    : null

  const createOverlayWindow = (kind, bounds) => {
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      acceptFirstMouse: true,
      roundedCorners: false,
      hiddenInMissionControl: true,
      title: kind === 'island' ? 'Wemux Island' : 'Wemux Bots',
      ...(platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: preloadPath,
        partition: OVERLAY_PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
        devTools: false,
      },
    })
    win.setHasShadow?.(false)
    win.setAlwaysOnTop?.(true, kind === 'island' ? 'status' : 'floating')
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setHiddenInMissionControl?.(true)
    win.setWindowButtonVisibility?.(false)
    win.excludedFromShownWindowsMenu = true
    win.setFullScreenable?.(false)
    win.setSkipTaskbar?.(true)
    win.setFocusable?.(false)
    win.setIgnoreMouseEvents?.(true, { forward: true })
    win.webContents?.on?.('will-navigate', (event) => event?.preventDefault?.())
    win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }))
    win.webContents?.on?.('will-attach-webview', (event) => event?.preventDefault?.())
    return win
  }

  const loadOverlayWindow = (kind, win) => win.loadFile(path.join(
    rendererRoot,
    kind === 'island' ? 'island.html' : 'dock.html',
  ))

  const resolveFocusedWindow = () => {
    if (typeof getFocusedWindow === 'function') return getFocusedWindow()
    if (typeof BrowserWindow.getFocusedWindow === 'function') return BrowserWindow.getFocusedWindow()
    return null
  }

  const controllerBase = {
    getDisplays: () => screen.getAllDisplays(),
    getPrimaryDisplay: () => screen.getPrimaryDisplay(),
    getMainWindow: () => (typeof getMainWindow === 'function' ? getMainWindow() : null),
    getFocusedWindow: resolveFocusedWindow,
    host: host && typeof host === 'object' ? host : {},
    store,
    logger,
    now,
    ...(terminalTtlMs !== undefined ? { terminalTtlMs } : {}),
  }

  const island = new DynamicIslandController({
    ...controllerBase,
    createWindow: (bounds) => createOverlayWindow('island', bounds),
    loadWindow: (win) => loadOverlayWindow('island', win),
  })
  const dock = new AgentDockController({
    ...controllerBase,
    createWindow: (bounds) => createOverlayWindow('dock', bounds),
    loadWindow: (win) => loadOverlayWindow('dock', win),
  })
  const controllers = [island, dock]

  const findController = (senderId) => controllers.find((controller) => controller.isRenderer(senderId)) || null

  const onAction = (event, rawAction) => {
    const senderId = event?.sender?.id
    const controller = findController(senderId)
    if (!controller) {
      logger?.warn?.('[desktop-overlays] ignored action from unauthorized sender')
      return
    }
    void controller.handleAction(senderId, rawAction)
  }
  const onInteractive = (event, payload) => {
    const senderId = event?.sender?.id
    const controller = findController(senderId)
    if (!controller) return
    controller.handleInteractive(senderId, payload)
  }
  const onReady = (event) => {
    const senderId = event?.sender?.id
    const controller = findController(senderId)
    if (!controller) return
    controller.handleReady(senderId)
  }

  ipcMain.on(OVERLAY_CHANNELS.action, onAction)
  ipcMain.on(OVERLAY_CHANNELS.interactive, onInteractive)
  ipcMain.on(OVERLAY_CHANNELS.ready, onReady)
  registeredIpcMains.add(ipcMain)

  const reconcileAll = () => {
    island.reconcile()
    dock.reconcile()
  }
  for (const eventName of SCREEN_EVENTS) screen.on?.(eventName, reconcileAll)

  let attachedMainWindow = null
  const attachMainWindow = () => {
    const mainWindow = typeof getMainWindow === 'function' ? getMainWindow() : null
    const next = mainWindow && typeof mainWindow.on === 'function' ? mainWindow : null
    if (attachedMainWindow === next) return
    if (attachedMainWindow && typeof attachedMainWindow.removeListener === 'function') {
      for (const eventName of MAIN_WINDOW_EVENTS) attachedMainWindow.removeListener(eventName, reconcileAll)
    }
    attachedMainWindow = next
    if (attachedMainWindow) {
      for (const eventName of MAIN_WINDOW_EVENTS) attachedMainWindow.on(eventName, reconcileAll)
    }
  }
  attachMainWindow()

  const setSnapshot = (rawSnapshot) => {
    const snapshot = sanitizeOverlaySnapshot(rawSnapshot, {
      nowMs: now(),
      ...(terminalTtlMs !== undefined ? { terminalTtlMs } : {}),
    })
    island.setSnapshot(snapshot)
    dock.setSnapshot(snapshot)
  }

  let unsubscribeHost = null
  if (host && typeof host.subscribe === 'function') {
    try {
      unsubscribeHost = host.subscribe((rawSnapshot) => setSnapshot(rawSnapshot))
    } catch (error) {
      logger?.warn?.('[desktop-overlays] host snapshot subscription failed', error?.code || error?.name || 'error')
    }
  }

  reconcileAll()

  return {
    island,
    dock,
    setSnapshot,
    showIsland: () => island.enable(),
    hideIsland: () => island.disable(),
    toggleIsland: () => island.toggle(),
    showDock: () => dock.enable(),
    hideDock: () => dock.disable(),
    toggleDock: () => dock.toggle(),
    refreshMainWindow: () => {
      attachMainWindow()
      reconcileAll()
    },
    getPreferences: () => store.get(),
    dispose: () => {
      for (const eventName of SCREEN_EVENTS) screen.removeListener?.(eventName, reconcileAll)
      if (attachedMainWindow && typeof attachedMainWindow.removeListener === 'function') {
        for (const eventName of MAIN_WINDOW_EVENTS) attachedMainWindow.removeListener(eventName, reconcileAll)
      }
      attachedMainWindow = null
      ipcMain.removeListener?.(OVERLAY_CHANNELS.action, onAction)
      ipcMain.removeListener?.(OVERLAY_CHANNELS.interactive, onInteractive)
      ipcMain.removeListener?.(OVERLAY_CHANNELS.ready, onReady)
      registeredIpcMains.delete(ipcMain)
      if (typeof unsubscribeHost === 'function') unsubscribeHost()
      unsubscribeHost = null
      if (typeof unsubscribePreferences === 'function') unsubscribePreferences()
      island.dispose()
      dock.dispose()
    },
  }
}
