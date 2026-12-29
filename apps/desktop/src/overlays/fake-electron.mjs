// [INPUT]: Controller/entrypoint calls during offline tests.
// [OUTPUT]: In-memory Electron stand-ins (BrowserWindow, webContents, screen, ipcMain, app) and a buffered fake overlay bridge; no real window is ever created.
// [POS]: Test-only helper; never imported by production modules.

export class FakeWebContents {
  constructor(id) {
    this.id = id
    this.listeners = new Map()
    this.zoomFactor = 1
    this.sent = []
    this.onSend = null
    this.windowOpenHandler = null
    this.destroyed = false
    this.url = 'file:///overlay.html'
  }

  on(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
    return this
  }

  once(type, listener) {
    const wrapped = (...args) => {
      this.removeListener(type, wrapped)
      listener(...args)
    }
    return this.on(type, wrapped)
  }

  removeListener(type, listener) {
    const list = this.listeners.get(type)
    if (!list) return this
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
    return this
  }

  emit(type, ...args) {
    for (const listener of [...(this.listeners.get(type) || [])]) listener(...args)
  }

  send(channel, payload) {
    if (this.destroyed) return
    this.sent.push({ channel, payload })
    if (typeof this.onSend === 'function') this.onSend(channel, payload)
  }

  setZoomFactor(value) {
    this.zoomFactor = value
  }

  getZoomFactor() {
    return this.zoomFactor
  }

  setWindowOpenHandler(handler) {
    this.windowOpenHandler = handler
  }

  getURL() {
    return this.url
  }

  isLoading() {
    return false
  }

  isDestroyed() {
    return this.destroyed
  }
}

export class FakeBrowserWindow {
  static nextId = 1
  static instances = []

  static reset() {
    FakeBrowserWindow.nextId = 1
    FakeBrowserWindow.instances = []
  }

  constructor(options = {}) {
    this.options = { ...options }
    this.id = FakeBrowserWindow.nextId++
    this.webContents = new FakeWebContents(this.id * 10 + 1)
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? 0,
      height: options.height ?? 0,
    }
    this.boundsCalls = []
    this.listeners = new Map()
    this.visible = false
    this.focused = false
    this.focusable = options.focusable !== false
    this.ignoreMouse = false
    this.ignoreMouseCalls = []
    this.alwaysOnTop = null
    this.visibleOnAllWorkspaces = null
    this.hiddenInMissionControl = false
    this.windowButtonVisibility = true
    this.excludedFromShownWindowsMenu = false
    this.hasShadow = true
    this.fullScreenable = true
    this.skipTaskbar = false
    this.destroyed = false
    this.loadedFile = null
    this.loadedUrl = null
    this.loadCalls = 0
    FakeBrowserWindow.instances.push(this)
  }

  on(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
    return this
  }

  once(type, listener) {
    const wrapped = (...args) => {
      this.removeListener(type, wrapped)
      listener(...args)
    }
    return this.on(type, wrapped)
  }

  removeListener(type, listener) {
    const list = this.listeners.get(type)
    if (!list) return this
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
    return this
  }

  emit(type, ...args) {
    for (const listener of [...(this.listeners.get(type) || [])]) listener(...args)
  }

  loadFile(file) {
    this.loadedFile = file
    this.loadCalls += 1
    return Promise.resolve()
  }

  loadURL(url) {
    this.loadedUrl = url
    this.loadCalls += 1
    return Promise.resolve()
  }

  setBounds(bounds, animate) {
    this.bounds = { ...bounds }
    this.boundsCalls.push({ bounds: { ...bounds }, animate })
    this.emit('move')
    this.emit('resize')
  }

  getBounds() {
    return { ...this.bounds }
  }

  setAlwaysOnTop(flag, level) {
    this.alwaysOnTop = { flag, level }
  }

  setVisibleOnAllWorkspaces(flag, options) {
    this.visibleOnAllWorkspaces = { flag, options }
  }

  setHiddenInMissionControl(flag) {
    this.hiddenInMissionControl = flag
  }

  setWindowButtonVisibility(flag) {
    this.windowButtonVisibility = flag
  }

  setHasShadow(flag) {
    this.hasShadow = flag
  }

  setFocusable(flag) {
    this.focusable = flag
  }

  isFocusable() {
    return this.focusable
  }

  setIgnoreMouseEvents(ignore, options) {
    this.ignoreMouse = ignore
    this.ignoreMouseCalls.push({ ignore, options })
  }

  setFullScreenable(flag) {
    this.fullScreenable = flag
  }

  setSkipTaskbar(flag) {
    this.skipTaskbar = flag
  }

  showInactive() {
    this.visible = true
    this.focused = false
  }

  show() {
    this.visible = true
  }

  hide() {
    this.visible = false
  }

  focus() {
    if (this.destroyed) return
    for (const other of FakeBrowserWindow.instances) {
      if (other !== this && other.focused) {
        other.focused = false
        other.emit('blur')
      }
    }
    this.focused = true
    this.emit('focus')
  }

  blur() {
    this.focused = false
    this.emit('blur')
  }

  isVisible() {
    return this.visible
  }

  isFocused() {
    return this.focused
  }

  isDestroyed() {
    return this.destroyed
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.webContents.destroyed = true
    this.visible = false
    this.emit('closed')
  }

  close() {
    this.destroy()
  }

  isMinimized() {
    return false
  }

  restore() {}

  getNormalBounds() {
    return this.getBounds()
  }

  isMaximized() {
    return false
  }

  emitReadyToShow() {
    this.emit('ready-to-show')
  }
}

const intersectionArea = (left, right) => {
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x))
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))
  return width * height
}

export const createFakeScreen = (displays, primaryId = displays[0]?.id) => {
  const listeners = new Map()
  const cloneDisplay = (display) => ({
    ...display,
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    ...(display.notch && typeof display.notch === 'object' ? { notch: { ...display.notch } } : {}),
  })
  const screen = {
    displays: displays.map(cloneDisplay),
    primaryId,
    cursorPoint: { x: 0, y: 0 },
    getAllDisplays() {
      return this.displays.map(cloneDisplay)
    },
    getPrimaryDisplay() {
      return cloneDisplay(this.displays.find((display) => display.id === this.primaryId) || this.displays[0])
    },
    getDisplayMatching(bounds) {
      let best = null
      let bestArea = 0
      for (const display of this.displays) {
        const area = intersectionArea(bounds, display.bounds)
        if (area > bestArea) {
          best = display
          bestArea = area
        }
      }
      return cloneDisplay(best || this.getPrimaryDisplay())
    },
    getCursorScreenPoint() {
      return { ...this.cursorPoint }
    },
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(listener)
      return this
    },
    removeListener(type, listener) {
      const list = listeners.get(type)
      if (!list) return this
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
      return this
    },
    emit(type, ...args) {
      for (const listener of [...(listeners.get(type) || [])]) listener(...args)
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length
    },
    setDisplays(nextDisplays, nextPrimaryId = this.primaryId) {
      this.displays = nextDisplays.map(cloneDisplay)
      this.primaryId = nextPrimaryId
    },
  }
  return screen
}

export const createFakeIpcMain = () => {
  const listeners = new Map()
  return {
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(listener)
      return this
    },
    removeListener(type, listener) {
      const list = listeners.get(type)
      if (!list) return this
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
      return this
    },
    emit(type, event, ...args) {
      for (const listener of [...(listeners.get(type) || [])]) listener(event, ...args)
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length
    },
  }
}

export const createFakeApp = ({ userDataPath = '/tmp/wemux-overlay-test' } = {}) => {
  const listeners = new Map()
  return {
    isPackaged: false,
    getPath(name) {
      return name === 'userData' ? userDataPath : userDataPath
    },
    getVersion() {
      return '0.0.0-test'
    },
    on(type, listener) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(listener)
      return this
    },
    removeListener(type, listener) {
      const list = listeners.get(type)
      if (!list) return this
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
      return this
    },
    emit(type, ...args) {
      for (const listener of [...(listeners.get(type) || [])]) listener(...args)
    },
    whenReady() {
      return Promise.resolve()
    },
  }
}

export const createFakeElectron = ({ displays, primaryId, userDataPath } = {}) => {
  FakeBrowserWindow.reset()
  return {
    app: createFakeApp({ userDataPath }),
    BrowserWindow: FakeBrowserWindow,
    ipcMain: createFakeIpcMain(),
    screen: createFakeScreen(displays, primaryId),
  }
}

export const flush = () => new Promise((resolve) => setImmediate(resolve))

export const createFakeOverlayBridge = (win) => {
  const listeners = { state: new Set(), layout: new Set(), notice: new Set() }
  let latestState = null
  let latestLayout = null
  let latestNotice = null

  win.webContents.onSend = (channel, payload) => {
    if (channel === 'wemux:overlay:state') {
      latestState = payload
      for (const listener of [...listeners.state]) listener(payload)
    } else if (channel === 'wemux:overlay:layout') {
      latestLayout = payload
      for (const listener of [...listeners.layout]) listener(payload)
    } else if (channel === 'wemux:overlay:notice') {
      latestNotice = payload
      for (const listener of [...listeners.notice]) listener(payload)
    }
  }

  return {
    onState(listener) {
      listeners.state.add(listener)
      if (latestState) listener(latestState)
      return () => listeners.state.delete(listener)
    },
    onLayout(listener) {
      listeners.layout.add(listener)
      if (latestLayout) listener(latestLayout)
      return () => listeners.layout.delete(listener)
    },
    onNotice(listener) {
      listeners.notice.add(listener)
      if (latestNotice) listener(latestNotice)
      return () => listeners.notice.delete(listener)
    },
    sendAction(action) {
      win.webContents.emit('fake-action', action)
      return true
    },
    setInteractive(interactive) {
      win.webContents.emit('fake-interactive', interactive)
    },
    ready() {
      win.webContents.emit('fake-ready')
    },
  }
}

export const connectOverlayBridge = (controller, win) => {
  const bridge = createFakeOverlayBridge(win)
  win.webContents.on('fake-action', (action) => {
    void controller.handleAction(win.webContents.id, action)
  })
  win.webContents.on('fake-interactive', (interactive) => {
    controller.handleInteractive(win.webContents.id, { interactive })
  })
  win.webContents.on('fake-ready', () => {
    controller.handleReady(win.webContents.id)
  })
  return bridge
}
