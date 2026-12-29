import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { createAgentCursorOverlay } from './controller.mjs'
import { AGENT_CURSOR_CHANNEL } from './protocol.mjs'

const flush = () => new Promise((resolve) => setImmediate(resolve))

class FakeWebContents extends EventEmitter {
  constructor() {
    super()
    this.sent = []
    this.failSend = false
  }

  setWindowOpenHandler(handler) {
    this.windowOpenHandler = handler
  }

  send(channel, frame) {
    if (this.failSend) throw new Error('send exploded')
    this.sent.push({ channel, frame: structuredClone(frame) })
  }
}

class FakeBrowserWindow extends EventEmitter {
  static instances = []

  constructor(options) {
    super()
    FakeBrowserWindow.instances.push(this)
    this.options = options
    this.webContents = new FakeWebContents()
    this.visible = false
    this.destroyed = false
    this.focused = false
    this.mouseIgnored = false
    this.alwaysOnTop = null
    this.workspaceOptions = null
    this.focusable = true
    this.skipTaskbar = false
    this.loadedPath = null
  }

  setIgnoreMouseEvents(value) {
    this.mouseIgnored = value
  }

  setAlwaysOnTop(value, level) {
    this.alwaysOnTop = { value, level }
  }

  setVisibleOnAllWorkspaces(value, options) {
    this.workspaceOptions = { value, options }
  }

  setFocusable(value) {
    this.focusable = value
  }

  setSkipTaskbar(value) {
    this.skipTaskbar = value
  }

  loadFile(pathname) {
    this.loadedPath = pathname
    this.webContents.emit('did-finish-load')
    return Promise.resolve()
  }

  show() {
    this.visible = true
    this.focused = true
    this.shownWith = 'show'
  }

  showInactive() {
    if (this.destroyed) throw new Error('window destroyed')
    if (this.failShow) throw new Error('show failed')
    this.visible = true
    this.shownWith = 'showInactive'
  }

  hide() {
    this.visible = false
    this.hiddenCount = (this.hiddenCount || 0) + 1
  }

  isDestroyed() {
    return this.destroyed
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.visible = false
    this.emit('closed')
  }
}

class FakeScreen extends EventEmitter {
  constructor(displays) {
    super()
    this.displays = displays
  }

  getAllDisplays() {
    return this.displays.map((display) => ({ ...display, bounds: { ...display.bounds } }))
  }
}

class FakeApp extends EventEmitter {}

const makeOverlaySession = () => {
  const session = {
    permissionRequestHandler: null,
    permissionCheckHandler: null,
    devicePermissionHandler: null,
    networkHandler: null,
    networkFilter: null,
    setPermissionRequestHandler(handler) {
      session.permissionRequestHandler = handler
    },
    setPermissionCheckHandler(handler) {
      session.permissionCheckHandler = handler
    },
    setDevicePermissionHandler(handler) {
      session.devicePermissionHandler = handler
    },
    webRequest: {
      onBeforeRequest(filter, handler) {
        session.networkFilter = filter
        session.networkHandler = handler
      },
    },
  }
  return session
}

const createFakeSource = () => {
  const listeners = new Set()
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
    get listenerCount() {
      return listeners.size
    },
  }
}

const createScheduler = (getNow) => {
  const tasks = new Set()
  return {
    schedule(callback, delay) {
      const task = { callback, due: getNow() + delay }
      tasks.add(task)
      return task
    },
    cancel(task) {
      tasks.delete(task)
    },
    runDue() {
      let ran = 0
      for (;;) {
        const due = [...tasks].filter((task) => task.due <= getNow()).sort((left, right) => left.due - right.due)
        if (due.length === 0) return ran
        const task = due[0]
        tasks.delete(task)
        task.callback()
        ran += 1
        if (ran > 200) throw new Error('scheduler did not settle')
      }
    },
    get size() {
      return tasks.size
    },
  }
}

const MAIN = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, scaleFactor: 2 }
const LEFT = { id: 2, bounds: { x: -1280, y: -300, width: 1280, height: 800 }, scaleFactor: 1.5 }
const LEFT_WINDOW = { x: -1100, y: -100, width: 700, height: 500 }

const setup = (options = {}) => {
  FakeBrowserWindow.instances = []
  let now = 1_800_000_000_000
  let displays = options.displays ? options.displays.map((display) => ({ ...display, bounds: { ...display.bounds } })) : [MAIN, LEFT]
  const screen = new FakeScreen(displays)
  const app = new FakeApp()
  const overlaySession = makeOverlaySession()
  const scheduler = createScheduler(() => now)
  const source = createFakeSource()
  const overlay = createAgentCursorOverlay({
    platform: options.platform ?? 'darwin',
    app,
    screen,
    BrowserWindow: FakeBrowserWindow,
    overlaySession,
    now: () => now,
    schedule: scheduler.schedule,
    cancelSchedule: scheduler.cancel,
    overlayIdleMs: options.overlayIdleMs ?? 5_000,
    stateOptions: options.stateOptions ?? {},
    preloadPath: '/fake/preload.cjs',
    rendererPath: '/fake/renderer/index.html',
    logger: { warn() {} },
  })
  const windows = () => FakeBrowserWindow.instances
  const base = (kind, seq, extra = {}) => ({
    v: 1,
    kind,
    origin: 'native-action',
    authoritative: true,
    sessionId: extra.sessionId ?? 's1',
    seq,
    emittedAt: now,
    ...(kind === 'cursor' || kind === 'click'
      ? { actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux', ...(extra.actor ?? {}) } }
      : {}),
    ...extra,
  })
  const windowPoint = (x, y, extra = {}) => ({
    space: 'window-screenshot',
    x,
    y,
    screenshotWidth: 1050,
    screenshotHeight: 750,
    windowId: 'w-left',
    windowRevision: 'rev-1',
    window: { bounds: LEFT_WINDOW, observedAt: now },
    ...extra,
  })
  const emit = (event) => source.emit(event)
  return {
    overlay,
    app,
    screen,
    overlaySession,
    scheduler,
    source,
    windows,
    base,
    windowPoint,
    emit,
    now: () => now,
    advance: (ms) => {
      now += ms
      return now
    },
    setDisplays: (next) => {
      displays = next
      screen.displays = next
    },
  }
}

test('stays inert until an authorized local source emits; boots strict transparent click-through windows', async () => {
  const t = setup()
  assert.equal(t.overlay.start(), true)
  assert.equal(t.overlay.getStatus().started, true)
  assert.equal(t.overlay.handleEvent(t.base('cursor', 1, { point: t.windowPoint(300, 200) })).outcome, 'unauthorized-source')
  assert.equal(t.windows().length, 0)
  assert.equal(t.overlay.attachSource(t.source), true)
  await flush()
  assert.equal(t.windows().length, 0)
  assert.equal(t.scheduler.size, 0)

  // Hardened dedicated in-memory overlay session denies permissions and remote requests.
  assert.equal(typeof t.overlaySession.permissionRequestHandler, 'function')
  assert.equal(typeof t.overlaySession.permissionCheckHandler, 'function')
  assert.equal(t.overlaySession.permissionCheckHandler(), false)
  let permissionGranted = true
  t.overlaySession.permissionRequestHandler(null, 'media', (allowed) => { permissionGranted = allowed })
  assert.equal(permissionGranted, false)
  let networkCanceled = false
  t.overlaySession.networkHandler({ url: 'https://example.com' }, (result) => { networkCanceled = result.cancel === true })
  assert.equal(networkCanceled, true)
  assert.deepEqual(t.overlaySession.networkFilter.urls, ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'])

  // Simulated/demo events are rejected by the production gate and never create a window.
  t.emit(t.base('cursor', 1, { origin: 'demo', point: t.windowPoint(10, 10) }))
  await flush()
  assert.equal(t.windows().length, 0)
  assert.equal(t.overlay.getStatus().state.outcome, 'not-authoritative')

  // A real native cursor on the negative-origin left display creates exactly one overlay.
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  assert.equal(t.windows().length, 1)
  const win = t.windows()[0]
  assert.equal(win.options.x, -1280)
  assert.equal(win.options.y, -300)
  assert.equal(win.options.width, 1280)
  assert.equal(win.options.height, 800)
  assert.equal(win.options.show, false)
  assert.equal(win.options.transparent, true)
  assert.equal(win.options.frame, false)
  assert.equal(win.options.focusable, false)
  assert.equal(win.options.hasShadow, false)
  assert.equal(win.options.backgroundColor, '#00000000')
  assert.equal(win.options.webPreferences.preload, '/fake/preload.cjs')
  assert.equal(win.options.webPreferences.session, t.overlaySession)
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.equal(win.options.webPreferences.contextIsolation, true)
  assert.equal(win.options.webPreferences.nodeIntegration, false)
  assert.equal(win.options.webPreferences.nodeIntegrationInWorker, false)
  assert.equal(win.options.webPreferences.webSecurity, true)
  assert.equal(win.options.webPreferences.webviewTag, false)
  assert.equal(win.options.webPreferences.devTools, false)
  assert.equal(win.options.webPreferences.partition, undefined)
  assert.equal(win.mouseIgnored, true)
  assert.deepEqual(win.alwaysOnTop, { value: true, level: 'screen-saver' })
  assert.deepEqual(win.workspaceOptions, {
    value: true,
    options: { visibleOnFullScreen: true, skipTransformProcessType: true },
  })
  assert.equal(win.focusable, false)
  assert.equal(win.skipTaskbar, true)
  assert.equal(win.loadedPath, '/fake/renderer/index.html')
  assert.equal(win.shownWith, 'showInactive')
  assert.equal(win.focused, false)
  assert.equal(win.visible, true)
  assert.deepEqual(win.webContents.windowOpenHandler({ url: 'https://example.com' }), { action: 'deny' })

  assert.equal(win.webContents.sent.length, 1)
  const sent = win.webContents.sent[0]
  assert.equal(sent.channel, AGENT_CURSOR_CHANNEL)
  assert.equal(sent.frame.displayId, 2)
  assert.equal(sent.frame.width, 1280)
  assert.equal(sent.frame.height, 800)
  assert.equal(sent.frame.visible, true)
  assert.equal(sent.frame.phase, 'moving')
  assert.equal(sent.frame.cursor.label, 'Wemux')
  assert.ok(Math.abs(sent.frame.cursor.x - 380) < 1e-9)
  assert.ok(Math.abs(sent.frame.cursor.y - (100 / 3 + 300)) < 1e-9)
  assert.equal('origin' in sent.frame, false)
  assert.equal('emittedAt' in sent.frame, false)
  assert.equal('sessionId' in sent.frame, false)
  assert.equal(t.overlay.getStatus().overlays.length, 1)
  assert.equal(t.overlay.getStatus().overlays[0].displayId, 2)
})

test('click sends a ripple at the mapped point, expires after rippleMs, and stop hides immediately', async () => {
  const t = setup({ stateOptions: { rippleMs: 520 } })
  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const win = t.windows()[0]
  const before = t.now()
  t.emit(t.base('click', 2, { point: t.windowPoint(525, 375, { window: undefined }) }))
  const clicks = win.webContents.sent.filter((entry) => entry.frame.ripples.length > 0)
  assert.equal(clicks.length, 1)
  const clickFrame = clicks[0].frame
  assert.equal(clickFrame.phase, 'clicking')
  assert.equal(clickFrame.cursor.snap, true)
  assert.ok(Math.abs(clickFrame.cursor.x - 530) < 1e-9)
  assert.ok(Math.abs(clickFrame.cursor.y - 450) < 1e-9)
  assert.equal(clickFrame.ripples[0].id, 's1:2')
  assert.ok(Math.abs(clickFrame.ripples[0].x - 530) < 1e-9)
  assert.ok(Math.abs(clickFrame.ripples[0].y - 450) < 1e-9)
  const clickWindowAt = t.now()
  assert.ok(clickWindowAt >= before)

  t.advance(600)
  t.scheduler.runDue()
  const afterExpiry = win.webContents.sent.at(-1).frame
  assert.equal(afterExpiry.visible, true)
  assert.equal(afterExpiry.phase, 'resting')
  assert.deepEqual(afterExpiry.ripples, [])
  assert.equal(win.visible, true)

  t.emit(t.base('stop', 3))
  assert.equal(win.visible, false)
  assert.equal(win.shownWith, 'showInactive')
  const stopped = win.webContents.sent.at(-1).frame
  assert.equal(stopped.visible, false)
  assert.equal(stopped.cursor, null)
  assert.deepEqual(stopped.ripples, [])
  assert.equal(t.overlay.getStatus().state.terminal, true)
  const sendsAtStop = win.webContents.sent.length

  // Same session events after stop are ignored; overlays stay hidden with no new frames.
  t.emit(t.base('cursor', 4, { point: t.windowPoint(300, 200, { window: undefined }) }))
  assert.equal(win.webContents.sent.length, sendsAtStop)
  assert.equal(win.visible, false)

  // A fresh session may draw again on the same hidden window.
  t.advance(100)
  t.emit(t.base('cursor', 1, { sessionId: 's2', point: t.windowPoint(300, 200, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
  assert.equal(win.visible, true)
  assert.equal(win.webContents.sent.at(-1).frame.sessionId, undefined)
  assert.equal(t.windows().length, 1)

  // Disconnect emitted by the source retracts immediately.
  t.emit(t.base('disconnect', 2, { sessionId: 's2' }))
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.at(-1).frame.visible, false)
  const sendsAtDisconnect = win.webContents.sent.length
  t.emit(t.base('cursor', 1, { sessionId: 's3', point: t.windowPoint(300, 200, { window: undefined }) }))
  assert.equal(win.webContents.sent.length, sendsAtDisconnect)
  assert.equal(win.visible, false)
})

test('source detach, subscribe failure and malformed events hide everything immediately', async () => {
  const t = setup()
  assert.equal(t.overlay.attachSource(null), false)
  assert.equal(t.overlay.attachSource({}), false)

  const badSource = {
    subscribe() {
      throw new Error('bridge offline')
    },
  }
  assert.equal(t.overlay.attachSource(badSource), false)
  assert.equal(t.overlay.getStatus().state.disconnected, true)
  assert.equal(t.windows().length, 0)

  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const win = t.windows()[0]
  assert.equal(win.visible, true)

  // A demo/synthetic event injected into a live stream fails closed and clears the native cursor.
  t.emit({ ...t.base('cursor', 2, { point: t.windowPoint(400, 300) }), origin: 'synthetic' })
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.at(-1).frame.visible, false)
  assert.equal(t.overlay.getStatus().state.outcome, 'not-authoritative')

  // New session after reattach draws, then detaching hides even without an explicit event.
  t.overlay.detachSource('test')
  assert.equal(t.source.listenerCount, 0)
  t.overlay.attachSource(t.source)
  t.advance(10)
  t.emit(t.base('cursor', 1, { sessionId: 's2', point: t.windowPoint(300, 200, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
  assert.equal(win.visible, true)
  assert.equal(t.overlay.detachSource('source-lost'), true)
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.at(-1).frame.visible, false)
  assert.equal(t.overlay.detachSource('source-lost'), false)

  // Reattach resets connection; a broken renderer send fails closed and hides the overlay.
  t.overlay.attachSource(t.source)
  t.advance(10)
  t.emit(t.base('cursor', 1, { sessionId: 's3', point: t.windowPoint(300, 200, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
  assert.equal(win.visible, true)
  win.webContents.failSend = true
  t.emit(t.base('click', 2, { sessionId: 's3', point: t.windowPoint(525, 375, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
  assert.equal(win.visible, false)
  assert.equal(t.overlay.getStatus().state.terminal, true)
})

test('window expiry and removal retract the cursor; fresh events recover, idle cleanup destroys overlays', async () => {
  const t = setup({ overlayIdleMs: 5_000 })
  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const win = t.windows()[0]
  assert.equal(win.visible, true)

  // Window TTL (1500ms) expires without a refresh even though the session may still be alive.
  t.advance(1501)
  t.scheduler.runDue()
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.at(-1).frame.visible, false)
  assert.equal(t.overlay.getStatus().frames.length, 0)

  // New real event with a fresh window snapshot draws again; window removal hides immediately.
  t.emit(t.base('cursor', 2, { point: t.windowPoint(340, 220) }))
  assert.equal(win.visible, true)
  t.emit(t.base('window', 3, { windowId: 'w-left', present: false }))
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.at(-1).frame.visible, false)

  // After the idle timeout hidden overlays are destroyed; the next event creates a fresh one.
  t.advance(4_999)
  t.scheduler.runDue()
  assert.equal(win.destroyed, false)
  t.advance(2)
  t.scheduler.runDue()
  assert.equal(win.destroyed, true)
  assert.equal(t.overlay.getStatus().overlays.length, 0)

  t.emit(t.base('cursor', 4, { point: t.windowPoint(300, 200) }))
  await flush()
  assert.equal(t.windows().length, 2)
  assert.equal(t.windows()[1].visible, true)
  assert.notEqual(t.windows()[1], win)
})

test('display removal destroys overlays and display changes recreate them at new bounds with remapped coordinates', async () => {
  const t = setup()
  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const first = t.windows()[0]
  assert.equal(first.options.x, -1280)
  assert.equal(first.visible, true)

  // Metrics change: left display moves to x=-1600,y=-400 and grows to 1600x900.
  const movedDisplay = { id: 2, bounds: { x: -1600, y: -400, width: 1600, height: 900 }, scaleFactor: 1.5 }
  t.setDisplays([MAIN, movedDisplay])
  t.screen.emit('display-metrics-changed', {}, movedDisplay)
  await flush()
  assert.equal(first.destroyed, true)
  assert.equal(t.windows().length, 2)
  const second = t.windows()[1]
  assert.equal(second.options.x, -1600)
  assert.equal(second.options.y, -400)
  assert.equal(second.options.width, 1600)
  assert.equal(second.options.height, 900)
  assert.equal(second.visible, true)
  const frame = second.webContents.sent.at(-1).frame
  assert.ok(Math.abs(frame.cursor.x - 700) < 1e-9)
  assert.ok(Math.abs(frame.cursor.y - (100 / 3 + 400)) < 1e-9)

  // Moving to the primary display hides the left overlay and opens only a primary overlay.
  t.emit(t.base('cursor', 2, { point: { space: 'desktop-logical', x: 120, y: 140, displayId: '1' } }))
  await flush()
  assert.equal(second.visible, false)
  assert.equal(t.windows().length, 3)
  const primary = t.windows()[2]
  assert.equal(primary.options.x, 0)
  assert.equal(primary.options.y, 0)
  assert.equal(primary.options.width, 1512)
  assert.equal(primary.options.height, 982)
  assert.equal(primary.visible, true)
  const primaryFrame = primary.webContents.sent.at(-1).frame
  assert.equal(primaryFrame.displayId, 1)
  assert.equal(primaryFrame.cursor.x, 120)
  assert.equal(primaryFrame.cursor.y, 140)

  // A third display added elsewhere creates no window until a cursor event targets it.
  t.setDisplays([MAIN, movedDisplay, { id: 4, bounds: { x: 1600, y: 0, width: 1024, height: 768 }, scaleFactor: 1 }])
  t.screen.emit('display-added', {}, { id: 4 })
  assert.equal(t.windows().length, 3)

  // Removing the left display destroys its overlay; the primary stays untouched.
  t.setDisplays([MAIN, { id: 4, bounds: { x: 1600, y: 0, width: 1024, height: 768 }, scaleFactor: 1 }])
  t.screen.emit('display-removed', {}, movedDisplay)
  assert.equal(second.destroyed, true)
  assert.equal(primary.visible, true)
  assert.equal(primary.destroyed, false)
  assert.deepEqual(t.overlay.getStatus().overlays.map((entry) => entry.displayId), [1])
})

test('click ripples persist on their display while the cursor moves and clicks on another display', async () => {
  const t = setup({ stateOptions: { rippleMs: 520 } })
  t.overlay.attachSource(t.source)
  t.emit(t.base('click', 1, { point: t.windowPoint(525, 375) }))
  await flush()
  const leftWin = t.windows()[0]
  assert.equal(leftWin.visible, true)
  t.emit(t.base('click', 2, { point: { space: 'desktop-logical', x: 200, y: 300, displayId: '1' } }))
  await flush()
  assert.equal(t.windows().length, 2)
  const mainWin = t.windows()[1]
  assert.equal(leftWin.visible, true)
  assert.equal(mainWin.visible, true)
  const leftFrame = leftWin.webContents.sent.at(-1).frame
  const mainFrame = mainWin.webContents.sent.at(-1).frame
  assert.equal(leftFrame.displayId, 2)
  assert.equal(leftFrame.cursor, null)
  assert.equal(leftFrame.phase, 'idle')
  assert.equal(leftFrame.ripples.length, 1)
  assert.ok(Math.abs(leftFrame.ripples[0].x - 530) < 1e-9)
  assert.ok(Math.abs(leftFrame.ripples[0].y - 450) < 1e-9)
  assert.equal(mainFrame.displayId, 1)
  assert.equal(mainFrame.cursor.x, 200)
  assert.equal(mainFrame.cursor.y, 300)
  assert.equal(mainFrame.ripples.length, 1)

  t.advance(600)
  t.scheduler.runDue()
  assert.equal(leftWin.visible, false)
  assert.equal(mainWin.visible, true)
  assert.equal(mainWin.webContents.sent.at(-1).frame.ripples.length, 0)
})

test('app before-quit hides immediately, dispose tears down listeners/source/windows, and non-mac is a no-op stub', async () => {
  const t = setup()
  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const win = t.windows()[0]
  assert.equal(win.visible, true)
  t.app.emit('before-quit')
  assert.equal(win.visible, false)
  assert.equal(win.webContents.sent.length, 1)

  // A new session after before-quit can draw again (quit was cancelled), then dispose cleans everything.
  t.advance(10)
  t.emit(t.base('cursor', 1, { sessionId: 's2', point: t.windowPoint(300, 200, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
  assert.equal(win.visible, true)
  assert.equal(t.overlay.dispose(), true)
  assert.equal(win.destroyed, true)
  assert.equal(t.overlay.dispose(), false)
  assert.equal(t.source.listenerCount, 0)
  assert.equal(t.screen.listenerCount('display-added'), 0)
  assert.equal(t.screen.listenerCount('display-removed'), 0)
  assert.equal(t.screen.listenerCount('display-metrics-changed'), 0)
  assert.equal(t.app.listenerCount('before-quit'), 0)
  assert.equal(t.scheduler.size, 0)
  assert.equal(t.overlay.handleEvent(t.base('cursor', 1, { point: t.windowPoint(10, 10) })).outcome, 'disposed')
  assert.equal(t.overlay.attachSource(t.source), false)

  const windowsBefore = FakeBrowserWindow.instances.length
  const stub = createAgentCursorOverlay({ platform: 'win32', app: new FakeApp(), screen: new FakeScreen([MAIN]), BrowserWindow: FakeBrowserWindow })
  assert.equal(stub.attachSource(t.source), false)
  assert.equal(stub.handleEvent(t.base('cursor', 1, { point: t.windowPoint(10, 10) })).outcome, 'unsupported-platform')
  assert.equal(stub.start(), false)
  assert.equal(stub.stop(), false)
  assert.equal(stub.dispose(), false)
  assert.equal(stub.getStatus().supported, false)
  assert.deepEqual(stub.getFrames(), [])
  assert.equal(FakeBrowserWindow.instances.length, windowsBefore)
})

test('renderer load/show failures and renderer crash fail closed without leaving a visible overlay', async () => {
  const t = setup()
  t.overlay.attachSource(t.source)
  t.emit(t.base('cursor', 1, { point: t.windowPoint(300, 200) }))
  await flush()
  const win = t.windows()[0]
  win.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///missing', true)
  assert.equal(win.destroyed, true)
  assert.equal(t.overlay.getStatus().state.terminal, true)
  assert.equal(t.overlay.getStatus().frames.length, 0)

  // New session works; showInactive failure also tears the overlay down and fails closed.
  t.advance(10)
  t.overlay.detachSource('reset-for-test')
  t.overlay.attachSource(t.source)
  const originalShow = FakeBrowserWindow.prototype.showInactive
  FakeBrowserWindow.prototype.showInactive = function failShow() {
    throw new Error('show exploded')
  }
  try {
    t.emit(t.base('cursor', 1, { sessionId: 's2', point: t.windowPoint(300, 200, { window: { bounds: LEFT_WINDOW, observedAt: t.now() } }) }))
    await flush()
    const failedWindow = t.windows().at(-1)
    assert.equal(failedWindow.destroyed, true)
    assert.equal(failedWindow.visible, false)
    assert.equal(t.overlay.getStatus().state.terminal, true)
    assert.equal(t.overlay.getStatus().frames.length, 0)
  } finally {
    FakeBrowserWindow.prototype.showInactive = originalShow
  }
})
