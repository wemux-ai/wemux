import assert from 'node:assert/strict'
import test from 'node:test'
import { DynamicIslandController } from './dynamic-island.mjs'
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

const createHarness = ({
  displays = [primary, notched, external],
  primaryId = 1,
  host = {},
  island = {},
  mainWindow = null,
  focusedWindow = null,
} = {}) => {
  const electron = createFakeElectron({ displays, primaryId })
  const store = createOverlayPreferenceStore({ initial: { island, dock: {} } })
  const controller = new DynamicIslandController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/island.html'),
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

const runningSnapshot = (overrides = {}) => ({
  locale: 'zh',
  bots: [
    { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true, stopVersion: 1 },
    { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW - 2000, canStop: true, stopVersion: 2 },
    { id: 'bot-3', name: 'Gamma', status: 'complete', updatedAt: NOW - 3000, canStop: true, stopVersion: 3 },
  ],
  ...overrides,
})

test('island stays disabled by default and creates no window until enabled', async () => {
  const { controller } = createHarness()
  controller.reconcile()
  await flush()
  assert.equal(controller.isEnabled(), false)
  assert.equal(controller.getWindow(), null)
  assert.equal(controller.getRendererId(), null)
  assert.equal(FakeBrowserWindow.instances.length, 0)
})

test('enable creates a compact, click-through, non-focusable island and sends state/layout', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  assert.ok(win)
  assert.equal(controller.isEnabled(), true)
  assert.equal(win.loadedFile, '/fake/island.html')
  assert.equal(win.visible, true)
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.equal(win.webContents.zoomFactor, 1)
  assert.deepEqual(win.getBounds(), { x: 602, y: 31, width: 236, height: 34 })
  assert.equal(controller.getMode(), 'collapsed')
  const stateMessage = win.webContents.sent.find((message) => message.channel === OVERLAY_CHANNELS.state)
  const layoutMessage = win.webContents.sent.find((message) => message.channel === OVERLAY_CHANNELS.layout)
  assert.ok(stateMessage)
  assert.ok(layoutMessage)
  assert.equal(layoutMessage.payload.mode, 'collapsed')
  assert.deepEqual(layoutMessage.payload.pendingStopIds, [])
})

test('snapshot updates are sanitized before reaching the island renderer', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  controller.setSnapshot({
    locale: 'en',
    bots: [{
      id: 'bot-1',
      name: 'Alpha https://secret.example/x',
      status: 'thinking',
      updatedAt: NOW - 1000,
      canStop: true,
      currentStep: 'secret step',
      approvalCode: '123456',
      sessionId: 'session-secret',
      stopTargetKey: '0123456789abcdef',
      stopVersion: 7,
    }],
  })
  const stateMessage = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.state).at(-1)
  assert.equal(stateMessage.payload.locale, 'en')
  assert.equal(stateMessage.payload.bots.length, 1)
  assert.deepEqual(Object.keys(stateMessage.payload.bots[0]).sort(), ['canStop', 'id', 'name', 'status', 'stopVersion', 'updatedAt'])
  assert.equal(stateMessage.payload.bots[0].stopVersion, 7)
  assert.equal(stateMessage.payload.bots[0].status, 'running')
  assert.equal(stateMessage.payload.bots[0].name, 'Alpha [link]')
  const serialized = JSON.stringify(stateMessage.payload)
  for (const secret of ['secret step', '123456', 'session-secret', 'secret.example', '0123456789abcdef']) {
    assert.equal(serialized.includes(secret), false)
  }
})

test('expand focuses the panel, resizes to the expanded bounds, and collapse restores the previous window', async () => {
  const electron = createFakeElectron({ displays: [primary], primaryId: 1 })
  const mainWindow = new FakeBrowserWindow({ x: 100, y: 100, width: 1200, height: 800 })
  mainWindow.focus()
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new DynamicIslandController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/island.html'),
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
  controller.setSnapshot(runningSnapshot())
  const win = controller.getWindow()
  const id = controller.getRendererId()

  const expanded = await controller.handleAction(id, { type: 'set-expanded', expanded: true })
  assert.deepEqual(expanded, { ok: true })
  assert.equal(controller.getMode(), 'expanded')
  assert.equal(win.focusable, true)
  assert.equal(win.focused, true)
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.getBounds().width, 420)
  assert.equal(win.getBounds().height, 76 + 32 + 3 * 50)
  const layout = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.layout).at(-1).payload
  assert.equal(layout.mode, 'expanded')
  assert.equal(mainWindow.focused, false)

  const collapsed = await controller.handleAction(id, { type: 'collapse' })
  assert.deepEqual(collapsed, { ok: true })
  assert.equal(controller.getMode(), 'collapsed')
  assert.equal(win.focusable, false)
  assert.equal(win.ignoreMouse, true)
  assert.deepEqual(win.getBounds(), { x: 602, y: 31, width: 236, height: 34 })
  assert.equal(mainWindow.focused, true)
})

test('blur collapses an expanded island and pointer interaction toggles click-through only while collapsed', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())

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
  assert.equal(win.getBounds().height, 34)
})

test('stop delegates once to the trusted host, exposes pending state, and reports fixed failures', async () => {
  let resolveStop
  const calls = []
  const clickedStates = []
  const clickedVersions = []
  const host = {
    stopBot: (botId, clickedState, stopVersion) => {
      calls.push(botId)
      clickedStates.push(clickedState)
      clickedVersions.push(stopVersion)
      return new Promise((resolve) => { resolveStop = resolve })
    },
  }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())
  await controller.handleAction(id, { type: 'set-expanded', expanded: true })

  const first = controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-action-1' })
  assert.deepEqual(calls, ['bot-1'])
  assert.deepEqual(clickedStates, [{ status: 'running', updatedAt: NOW - 1000 }])
  assert.deepEqual(clickedVersions, [1])
  const pendingLayout = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.layout).at(-1).payload
  assert.deepEqual(pendingLayout.pendingStopIds, ['bot-1'])
  const duplicate = await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-action-2' })
  assert.deepEqual(duplicate, { ok: false, reason: 'stop_pending' })
  assert.deepEqual(calls, ['bot-1'])
  resolveStop({ ok: true })
  assert.deepEqual(await first, { ok: true })
  const clearedLayout = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.layout).at(-1).payload
  assert.deepEqual(clearedLayout.pendingStopIds, [])

  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', actionId: 'stop-action-3' }), {
    ok: false,
    reason: 'invalid_stop_version',
  })
  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1 }), {
    ok: false,
    reason: 'invalid_action_id',
  })
  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 999, actionId: 'stop-action-4' }), {
    ok: false,
    reason: 'stop_target_changed',
  })
  assert.equal(win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.notice).at(-1).payload.code, 'stop_unavailable')

  const completed = await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-3', stopVersion: 3, actionId: 'stop-action-5' })
  assert.deepEqual(completed, { ok: false, reason: 'stop_unavailable' })
  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'missing', stopVersion: 1, actionId: 'stop-action-6' }), { ok: false, reason: 'unknown_bot' })
  assert.deepEqual(calls, ['bot-1'])
})

test('stop rejects a stale rendered version after the same Bot changes target, without calling the host', async () => {
  const calls = []
  const host = { stopBot: async (...args) => { calls.push(args); return { ok: true } } }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())
  controller.setSnapshot(runningSnapshot({
    bots: [
      { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true, stopVersion: 9 },
    ],
  }))
  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-stale-1' }), {
    ok: false,
    reason: 'stop_target_changed',
  })
  assert.deepEqual(calls, [])
  assert.deepEqual(await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 9, actionId: 'stop-fresh-1' }), { ok: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][2], 9)
})

test('stop failure and host exceptions produce fixed notices without raw error text', async () => {
  const host = { stopBot: async () => ({ ok: false, error: 'token=secret' }) }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())
  const failed = await controller.handleAction(id, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-fail-1' })
  assert.deepEqual(failed, { ok: false, reason: 'stop_failed' })
  const notice = win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.notice).at(-1).payload
  assert.deepEqual(notice, { code: 'stop_failed' })
  assert.equal(JSON.stringify(win.webContents.sent).includes('token=secret'), false)

  const throwing = createHarness({ host: { stopBot: async () => { throw new Error('secret stack') } } })
  throwing.controller.enable()
  await flush()
  throwing.controller.setSnapshot(runningSnapshot())
  const result = await throwing.controller.handleAction(throwing.controller.getRendererId(), { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-throw-1' })
  assert.deepEqual(result, { ok: false, reason: 'stop_failed' })
  assert.equal(JSON.stringify(throwing.controller.getWindow().webContents.sent).includes('secret stack'), false)

  const missing = createHarness({ host: {} })
  missing.controller.enable()
  await flush()
  missing.controller.setSnapshot(runningSnapshot())
  const unavailable = await missing.controller.handleAction(missing.controller.getRendererId(), { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-missing-1' })
  assert.deepEqual(unavailable, { ok: false, reason: 'stop_unavailable' })
})

test('stop action ids are consumed once: replay is rejected after failure or success while new clicks still work', async () => {
  let failNext = true
  const calls = []
  const host = {
    stopBot: async (...args) => {
      calls.push(args)
      if (failNext) {
        failNext = false
        return { ok: false }
      }
      return { ok: true }
    },
  }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())

  const failed = await controller.handleAction(id, {
    type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-retry-1',
  })
  assert.deepEqual(failed, { ok: false, reason: 'stop_failed' })
  assert.equal(calls.length, 1)
  assert.deepEqual(await controller.handleAction(id, {
    type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-retry-1',
  }), { ok: false, reason: 'duplicate_action' })
  assert.equal(calls.length, 1)

  const retried = await controller.handleAction(id, {
    type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-retry-2',
  })
  assert.deepEqual(retried, { ok: true })
  assert.equal(calls.length, 2)
  assert.deepEqual(await controller.handleAction(id, {
    type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-retry-2',
  }), { ok: false, reason: 'duplicate_action' })
  assert.equal(calls.length, 2)

  const newClick = await controller.handleAction(id, {
    type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-retry-3',
  })
  assert.deepEqual(newClick, { ok: true })
  assert.equal(calls.length, 3)
})

test('open-chat delegates only botId, collapses on success, and never accepts approval actions', async () => {
  const opened = []
  const host = { openMainChat: async (botId) => { opened.push(botId); return { ok: true } } }
  const { controller } = createHarness({ host })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())
  await controller.handleAction(id, { type: 'set-expanded', expanded: true })
  const result = await controller.handleAction(id, { type: 'open-chat', botId: 'bot-2', sessionId: 'secret' })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(opened, ['bot-2'])
  assert.equal(controller.getMode(), 'collapsed')
  assert.equal(win.getBounds().height, 34)

  for (const forbidden of [{ type: 'approve', botId: 'bot-2' }, { type: 'reject', botId: 'bot-2' }, { type: 'respond', botId: 'bot-2' }]) {
    const rejected = await controller.handleAction(id, forbidden)
    assert.equal(rejected.ok, false)
  }
  assert.deepEqual(opened, ['bot-2'])
  assert.equal(win.webContents.sent.some((message) => message.channel === OVERLAY_CHANNELS.action), false)
})

test('open-chat failure keeps the panel open and sends a fixed notice', async () => {
  const { controller } = createHarness({ host: { openMainChat: async () => ({ ok: false }) } })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const id = controller.getRendererId()
  controller.setSnapshot(runningSnapshot())
  await controller.handleAction(id, { type: 'set-expanded', expanded: true })
  const result = await controller.handleAction(id, { type: 'open-chat', botId: 'bot-1' })
  assert.deepEqual(result, { ok: false, reason: 'action_unavailable' })
  assert.equal(controller.getMode(), 'expanded')
  assert.equal(win.webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.notice).at(-1).payload.code, 'action_unavailable')
})

test('dismiss closes the island, persists disabled, and can be enabled again', async () => {
  const { controller, store } = createHarness()
  controller.enable()
  await flush()
  const firstWindow = controller.getWindow()
  const id = controller.getRendererId()
  const result = await controller.handleAction(id, { type: 'dismiss' })
  assert.deepEqual(result, { ok: true })
  assert.equal(controller.isEnabled(), false)
  assert.equal(store.get().island.enabled, false)
  assert.equal(controller.getWindow(), null)
  assert.equal(firstWindow.destroyed, true)
  assert.equal(controller.getMode(), 'collapsed')

  controller.enable()
  await flush()
  assert.ok(controller.getWindow())
  assert.notEqual(controller.getWindow(), firstWindow)
})

test('island follows the main window display, explicit display, zoom, notch top mode, and display removal', async () => {
  const electron = createFakeElectron({ displays: [primary, notched, external], primaryId: 1 })
  const mainWindow = new FakeBrowserWindow({ x: 1000, y: 100, width: 800, height: 600 })
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new DynamicIslandController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/island.html'),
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
  assert.equal(win.getBounds().x, Math.round((1512 - 236) / 2))
  assert.equal(win.getBounds().y, 44)

  mainWindow.setBounds({ x: 100, y: 100, width: 800, height: 600 })
  controller.reconcile()
  assert.equal(win.getBounds().x, 602)
  assert.equal(win.getBounds().y, 31)

  controller.updatePreferences({ displayPolicy: 'display', displayId: 3 })
  assert.equal(win.getBounds().x, Math.round(-1920 + (1920 - 236) / 2))
  assert.equal(win.getBounds().y, -169)

  controller.updatePreferences({ displayPolicy: 'display', displayId: 2, zoom: 1.25, topEdge: 'screen' })
  assert.equal(win.webContents.zoomFactor, 1.25)
  assert.equal(win.getBounds().width, Math.round(236 * 1.25))
  assert.equal(win.getBounds().y, 38)

  electron.screen.setDisplays([primary], 1)
  controller.reconcile()
  assert.equal(win.getBounds().x, Math.round((1440 - Math.round(236 * 1.25)) / 2))
  assert.equal(win.getBounds().y, 6)
})

test('zoom factor is reapplied after renderer navigation', async () => {
  const { controller } = createHarness()
  controller.enable()
  await flush()
  controller.updatePreferences({ zoom: 1.2 })
  const win = controller.getWindow()
  assert.equal(win.webContents.zoomFactor, 1.2)
  win.webContents.zoomFactor = 1
  win.webContents.emit('did-finish-load')
  assert.equal(win.webContents.zoomFactor, 1.2)
  win.webContents.zoomFactor = 1
  win.webContents.emit('did-navigate')
  assert.equal(win.webContents.zoomFactor, 1.2)
})

test('unexpected window close or renderer crash disables the island; dispose destroys it', async () => {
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
  assert.equal(disposed.controller.isEnabled(), true)
})

test('overlay window blocks navigation, window.open, and webview attachment', async () => {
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
  assert.equal(controller.handleReady(controller.getRendererId()).ok, true)
  assert.equal(controller.handleReady(999999).ok, false)
})
