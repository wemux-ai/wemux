// [INPUT]: Electron BrowserWindow class, normalized display, overlay session and local renderer paths.
// [OUTPUT]: Transparent, click-through, non-focusing per-display overlay window with locked-down webPreferences.
// [POS]: Mac agent cursor overlay window factory + session hardening; kept free of Electron imports for offline tests.
// [PROTOCOL]: Update this header and desktop AGENTS.md when window security options change.

import { AGENT_CURSOR_PARTITION } from './protocol.mjs'

export const buildAgentCursorWindowOptions = ({
  display,
  preloadPath,
  overlaySession,
}) => {
  const bounds = display.bounds
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    acceptFirstMouse: false,
    roundedCorners: false,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: preloadPath,
      ...(overlaySession ? { session: overlaySession } : { partition: AGENT_CURSOR_PARTITION }),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  }
}

/** Deny every permission and network request on the dedicated in-memory overlay session. */
export const hardenOverlaySession = (overlaySession) => {
  if (!overlaySession) return false
  overlaySession.setPermissionRequestHandler?.((_webContents, _permission, callback) => callback(false))
  overlaySession.setPermissionCheckHandler?.(() => false)
  overlaySession.setDevicePermissionHandler?.(() => false)
  overlaySession.webRequest?.onBeforeRequest?.(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  )
  return true
}

export const createAgentCursorWindow = ({
  BrowserWindow,
  display,
  preloadPath,
  rendererPath,
  overlaySession,
  onDidFinishLoad,
  onFailed,
  onGone,
}) => {
  const win = new BrowserWindow(buildAgentCursorWindowOptions({ display, preloadPath, overlaySession }))

  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  win.setFocusable?.(false)
  win.setSkipTaskbar?.(true)

  const webContents = win.webContents
  webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
  const blockNavigation = (event) => event.preventDefault()
  webContents.on?.('will-navigate', blockNavigation)
  webContents.on?.('will-redirect', blockNavigation)
  webContents.on?.('will-attach-webview', blockNavigation)
  webContents.on?.('did-finish-load', () => onDidFinishLoad?.(win))
  webContents.on?.('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame === false) return
    onFailed?.(win, new Error(`overlay renderer failed to load (${code}: ${description || 'unknown'})`))
  })
  webContents.on?.('render-process-gone', (_event, details) => onGone?.(win, details?.reason || 'renderer-gone'))
  win.on?.('closed', () => onGone?.(win, 'closed'))

  Promise.resolve()
    .then(() => win.loadFile(rendererPath))
    .catch((error) => onFailed?.(win, error))

  return win
}
