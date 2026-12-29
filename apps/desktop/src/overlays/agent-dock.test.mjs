import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentDockController } from './agent-dock.mjs'
import { OVERLAY_CHANNELS } from './overlay-contract.mjs'
import { createOverlayPreferenceStore } from './overlay-preferences.mjs'
import { FakeBrowserWindow, createFakeElectron, flush } from './fake-electron.mjs'

const NOW = 1_800_000_000_000
const primary = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  scaleFactor: 2,
  internal: true,
}
const notched = {
  id: 2,
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 38, width: 1512, height: 944 },
  scaleFactor: 2,
  internal: true,
}
const external = {
  id: 3,
  bounds: { x: -1920, y: -200, width: 1920, height: 1080 },
  workArea: { x: -1920, y: -175, width: 1920, height: 1055 },
  scaleFactor: 1,
  internal: false,
}

const snapshot = (overrides = {}) => ({
  locale: 'zh',
  bots: [
    { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true },
    { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW - 2000, canStop: true },
    { id: 'bot-3', name: 'Gamma', status: 'complete', updatedAt: NOW - 3000, canStop: true },
    { id: 'bot-4', name: 'Delta', status: 'idle', updatedAt: NOW - 4000, canStop: false },
  ],
  ...overrides,
})

const createHarness = ({
  displays = [primary, notched, external],
  primaryId = 1,
  host = {},
  dock = {},
  mainWindow = null,
  focusedWindow = null,
} = {}) => {
  const electron = createFakeElectron({ displays, primaryId })
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock } })
  const controller = new AgentDockController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/dock.html'),
    getDisplays: () => electron.screen.getAllDisplays(),
    getPrimaryDisplay: () => electron.screen.getPrimaryDisplay(),
    getMainWindow: () => mainWindow,
    getFocusedWindow: () => focusedWindow,
    host,
    store,
    logger: { warn() {} },
    now: () => NOW,
  })
  return { electron, store, controller }
}

test('dock stays disabled by default and creates no window until enabled', async () => {
  const { controller } = createHarness()
  controller.reconcile()
  await flush()
  assert.equal(controller.isEnabled(), false)
  assert.equal(controller.getWindow(), null)
  assert.equal(FakeBrowserWindow.instances.length, 0)
})

test('enable creates a collapsed left-edge rail that is click-through and non-focusable', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  assert.ok(win)
  assert.equal(win.loadedFile, '/fake/dock.html')
  assert.equal(win.visible, true)
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.equal(win.webContents.zoomFactor, 1)
  assert.deepEqual(win.getBounds(), { x: 0, y: 371, width: 18, height: 184 })
  assert.equal(controller.getMode(), 'collapsed')
  const layout = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.layout).at(-1).payload
  assert.equal(layout.mode, 'collapsed')
  assert.equal(layout.edge, 'left')
})

test('dock snapshot includes idle Bots but strips sensitive fields', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  controller.setSnapshot({
    locale: 'en',
    bots: [
      { id: 'bot-1', name: 'Alpha', status: 'executing', updatedAt: NOW - 1000, canStop: true, currentStep: 'secret', approvalCode: '123456', sessionId: 'session-secret' },
      { id: 'bot-2', name: 'Beta', status: 'idle', updatedAt: NOW - 2000, canStop: false },
    ],
  })
  const state = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.state).at(-1).payload
  assert.equal(state.bots.length, 2)
  assert.equal(state.bots[0].status, 'running')
  assert.equal(state.bots[1].status, 'idle')
  const serialized = JSON.stringify(state)
  for (const secret of ['secret', '123456', 'session-secret']) {
    assert.equal(serialized.includes(secret), false)
  }
})

test('expand focuses the dock panel and collapse restores the previous window', async () => {
  const electron = createFakeElectron({ displays: [primary], primaryId: 1 })
  const mainWindow = new FakeBrowserWindow({ x: 100, y: 100, width: 1200, height: 800 })
  mainWindow.focus()
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new AgentDockController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/dock.html'),
    getDisplays: () => electron.screen.getAllDisplays(),
    getPrimaryDisplay: () => electron.screen.getPrimaryDisplay(),
    getMainWindow: () => mainWindow,
    getFocusedWindow: () => (mainWindow.focused ? mainWindow : null),
    host: {},
    store,
    logger: { warn() {} },
    now: () => NOW,
  })
  controller.enable()
  await flush()
  controller.setSnapshot(snapshot())
  const win = controller.getWindow()
  const id = controller.getRendererId()

  assert.deepEqual(await controller.handleAction(id, { type: 'set-expanded', expanded: true }), { ok: true })
  assert.equal(controller.getMode(), 'expanded')
  assert.equal(win.focusable, true)
  assert.equal(win.focused, true)
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.getBounds().x, 0)
  assert.equal(win.getBounds().width, 304)
  assert.equal(win.getBounds().height, 48 + 32 + 4 * 48)
  assert.equal(win.getBounds().y, Math.round(25 + (875 - 272) * 0.5))
  assert.equal(mainWindow.focused, false)
  const layout = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.layout).at(-1).payload
  assert.equal(layout.mode, 'expanded')

  assert.deepEqual(await controller.handleAction(id, { type: 'collapse' }), { ok: true })
  assert.equal(controller.getMode(), 'collapsed')
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.deepEqual(win.getBounds(), { x: 0, y: 371, width: 18, height: 184 })
  assert.equal(mainWindow.focused, true)
})

test('blur collapses the dock and pointer interaction toggles click-through only while collapsed', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(snapshot())

  assert.deepEqual(controller.handleInteractive(id, { interactive: true }), { ok: true })
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.focusable, false)
  assert.deepEqual(controller.handleInteractive(id, { interactive: false }), { ok: true })
  assert.equal(win.ignoreMouse, true)
  assert.equal(controller.handleInteractive(id + 999, { interactive: true }).ok, false)

  await controller.handleAction(id, { type: 'set-expanded', expanded: true })
  assert.equal(win.ignoreMouse, false)
  assert.deepEqual(controller.handleInteractive(id, { interactive: false }), { ok: true })
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.focusable, true)

  win.blur()
  assert.equal(controller.getMode(), 'collapsed')
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.equal(win.getBounds().width, 18)
})

test('dock open-chat delegates only botId, collapses on success, and rejects stop/approval actions', async () => {
  const opened = []
  const stopped = []
  const host = {
    openMainChat: async (botId) => { opened.push(botId); return { ok: true } },
    stopBot: async (botId) => { stopped.push(botId); return { ok: true } },
  }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(snapshot())
  await controller.handleAction(id, { type: 'set-expanded', expanded: true })

  assert.deepEqual(await controller.handleAction(id, { type: 'open-chat', botId: 'bot-4', sessionId: 'secret' }), { ok: true })
  assert.deepEqual(opened, ['bot-4'])
  assert.equal(controller.getMode(), 'collapsed')
  assert.equal(win.getBounds().width, 18)

  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-dock-1' }), { ok: false, reason: 'unsupported_action' })
  for (const forbidden of [{ type: 'approve', botId: 'bot-2' }, { type: 'reject', botId: 'bot-2' }, { type: 'respond', botId: 'bot-2' }]) {
    assert.equal((await controller.handleAction(id, forbidden)).ok, false)
  }
  assert.deepEqual(stopped, [])
  assert.deepEqual(opened, ['bot-4'])
})

test('dock open-chat failure keeps the panel open and sends a fixed notice', async () => {
  const { controller } = createHarness({ host: { openMainChat: async () => ({ ok: false, error: 'token=secret' }) } })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(snapshot())
  await controller.handleAction(id, { type: 'set-expanded', expanded: true })
  assert.deepEqual(await controller.handleAction(id, { type: 'open-chat', botId: 'bot-1' }), { ok: false, reason: 'action_unavailable' })
  assert.equal(controller.getMode(), 'expanded')
  const notice = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.notice).at(-1).payload
  assert.deepEqual(notice, { code: 'action_unavailable' })
  assert.equal(JSON.stringify(win.webContents.sent).includes('token=secret'), false)
})

test('dismiss closes the dock, persists disabled, and can be enabled again', async () => {
  const { controller, store } = createHarness()
  controller.enable()
  await flush()
  const firstWindow = controller.getWindow()
  const id = controller.getRendererId()
  assert.deepEqual(await controller.handleAction(id, { type: 'dismiss' }), { ok: true })
  assert.equal(controller.isEnabled(), false)
  assert.equal(store.get().dock.enabled, false)
  assert.equal(controller.getWindow(), null)
  assert.equal(firstWindow.destroyed, true)
  controller.enable()
  await flush()
  assert.ok(controller.getWindow())
  assert.notEqual(controller.getWindow(), firstWindow)
})

test('dock follows the main window display, explicit display, zoom, offset, and display removal', async () => {
  const electron = createFakeElectron({ displays: [primary, notched, external], primaryId: 1 })
  const mainWindow = new FakeBrowserWindow({ x: 1000, y: 100, width: 800, height: 600 })
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new AgentDockController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/dock.html'),
    getDisplays: () => electron.screen.getAllDisplays(),
    getPrimaryDisplay: () => electron.screen.getPrimaryDisplay(),
    getMainWindow: () => mainWindow,
    host: {},
    store,
    logger: { warn() {} },
    now: () => NOW,
  })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  assert.equal(win.getBounds().x, 0)
  assert.equal(win.getBounds().y, Math.round(38 + (944 - 184) * 0.5))

  mainWindow.setBounds({ x: 100, y: 100, width: 800, height: 600 })
  controller.reconcile()
  assert.equal(win.getBounds().y, 371)

  controller.updatePreferences({ displayPolicy: 'display', displayId: 3 })
  assert.equal(win.getBounds().x, -1920)
  assert.equal(win.getBounds().y, Math.round(-175 + (1055 - 184) * 0.5))

  controller.updatePreferences({ displayPolicy: 'display', displayId: 1, zoom: 1.25, offset: 0 })
  assert.equal(win.webContents.zoomFactor, 1.25)
  assert.equal(win.getBounds().width, Math.round(18 * 1.25))
  assert.equal(win.getBounds().height, Math.round(184 * 1.25))
  assert.equal(win.getBounds().y, 25)

  controller.updatePreferences({ offset: 1 })
  assert.equal(win.getBounds().y, 25 + 875 - Math.round(184 * 1.25))

  electron.screen.setDisplays([primary], 1)
  controller.reconcile()
  assert.equal(win.getBounds().x, 0)
  assert.equal(win.getBounds().y, 25 + 875 - Math.round(184 * 1.25))
})

test('unexpected dock close or renderer crash disables it; dispose destroys it', async () => {
  const closed = createHarness()
  closed.controller.enable()
  await flush()
  closed.controller.getWindow().destroy()
  assert.equal(closed.controller.getWindow(), null)
  assert.equal(closed.controller.isEnabled(), false)

  const crashed = createHarness()
  crashed.controller.enable()
  await flush()
  crashed.controller.getWindow().webContents.emit('render-process-gone')
  assert.equal(crashed.controller.getWindow(), null)
  assert.equal(crashed.controller.isEnabled(), false)

  const disposed = createHarness()
  disposed.controller.enable()
  await flush()
  const win = disposed.controller.getWindow()
  disposed.controller.dispose()
  assert.equal(win.destroyed, true)
  assert.equal(disposed.controller.getWindow(), null)
})

test('dock window blocks navigation, window.open, and webview attachment', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  assert.deepEqual(win.webContents.windowOpenHandler(), { action: 'deny' })
  let prevented = false
  win.webContents.emit('will-navigate', { preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  let webviewPrevented = false
  win.webContents.emit('will-attach-webview', { preventDefault() { webviewPrevented = true } })
  assert.equal(webviewPrevented, true)
})
