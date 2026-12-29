import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopOverlays } from './desktop-overlays.mjs'
import { OVERLAY_CHANNELS } from './overlay-contract.mjs'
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

const snapshot = {
  locale: 'zh',
  bots: [
    { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true, stopVersion: 1 },
    { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW - 2000, canStop: true, stopVersion: 2 },
  ],
}

const withTempDir = async (fn) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'wemux-overlays-entry-'))
  try {
    return await fn(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const setup = async ({
  userDataPath,
  initialPreferences = null,
  host = {},
  displays = [primary, notched, external],
  primaryId = 1,
  platform = 'darwin',
  getMainWindow = () => null,
  getFocusedWindow = null,
} = {}) => {
  const electron = createFakeElectron({ displays, primaryId, userDataPath })
  const overlays = createDesktopOverlays({
    ...electron,
    host,
    getMainWindow,
    getFocusedWindow,
    initialPreferences,
    platform,
    logger: { warn() {} },
    now: () => NOW,
  })
  await flush()
  return { electron, overlays }
}

test('entrypoint keeps both overlays disabled by default and registers IPC/screen listeners once', async () => {
  await withTempDir(async (directory) => {
    const { electron, overlays } = await setup({ userDataPath: directory })
    assert.equal(FakeBrowserWindow.instances.length, 0)
    assert.equal(overlays.island.getWindow(), null)
    assert.equal(overlays.dock.getWindow(), null)
    assert.deepEqual(overlays.getPreferences(), {
      version: 1,
      island: { enabled: false, displayPolicy: 'main-window', displayId: null, zoom: 1, topEdge: 'work-area' },
      dock: { enabled: false, displayPolicy: 'main-window', displayId: null, zoom: 1, offset: 0.5 },
    })
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.action), 1)
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.interactive), 1)
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.ready), 1)
    assert.equal(electron.screen.listenerCount('display-added'), 1)
    assert.equal(electron.screen.listenerCount('display-removed'), 1)
    assert.equal(electron.screen.listenerCount('display-metrics-changed'), 1)
    assert.throws(() => createDesktopOverlays({
      ...electron,
      logger: { warn() {} },
    }), /already registered/)
    overlays.dispose()
  })
})

test('showIsland creates a secure, transparent, non-activating panel with the island preload and HTML', async () => {
  await withTempDir(async (directory) => {
    const { overlays } = await setup({ userDataPath: directory })
    overlays.showIsland()
    await flush()
    const win = overlays.island.getWindow()
    assert.ok(win)
    assert.equal(win.loadedFile.endsWith(path.join('renderer', 'island.html')), true)
    assert.equal(win.options.frame, false)
    assert.equal(win.options.transparent, true)
    assert.equal(win.options.backgroundColor, '#00000000')
    assert.equal(win.options.hasShadow, false)
    assert.equal(win.options.resizable, false)
    assert.equal(win.options.movable, false)
    assert.equal(win.options.minimizable, false)
    assert.equal(win.options.maximizable, false)
    assert.equal(win.options.fullscreenable, false)
    assert.equal(win.options.skipTaskbar, true)
    assert.equal(win.options.focusable, false)
    assert.equal(win.options.acceptFirstMouse, true)
    assert.equal(win.options.roundedCorners, false)
    assert.equal(win.options.hiddenInMissionControl, true)
    assert.equal(win.options.type, 'panel')
    assert.equal(win.options.title, 'Wemux Island')
    assert.equal(win.options.webPreferences.preload.endsWith('overlay-preload.cjs'), true)
    assert.equal(win.options.webPreferences.partition, 'wemux-overlay')
    assert.equal(win.options.webPreferences.contextIsolation, true)
    assert.equal(win.options.webPreferences.sandbox, true)
    assert.equal(win.options.webPreferences.nodeIntegration, false)
    assert.equal(win.options.webPreferences.nodeIntegrationInSubFrames, false)
    assert.equal(win.options.webPreferences.nodeIntegrationInWorker, false)
    assert.equal(win.options.webPreferences.webSecurity, true)
    assert.equal(win.options.webPreferences.allowRunningInsecureContent, false)
    assert.equal(win.options.webPreferences.webviewTag, false)
    assert.equal(win.options.webPreferences.spellcheck, false)
    assert.equal(win.options.webPreferences.devTools, false)
    assert.deepEqual(win.alwaysOnTop, { flag: true, level: 'status' })
    assert.deepEqual(win.visibleOnAllWorkspaces, {
      flag: true,
      options: { visibleOnFullScreen: true, skipTransformProcessType: true },
    })
    assert.equal(win.hiddenInMissionControl, true)
    assert.equal(win.windowButtonVisibility, false)
    assert.equal(win.excludedFromShownWindowsMenu, true)
    assert.equal(win.fullScreenable, false)
    assert.equal(win.skipTaskbar, true)
    assert.equal(win.focusable, false)
    assert.equal(win.ignoreMouse, true)
    assert.equal(win.hasShadow, false)
    assert.deepEqual(win.getBounds(), { x: 602, y: 31, width: 236, height: 34 })
    overlays.dispose()
  })
})

test('showDock creates a left-edge floating panel with the dock HTML', async () => {
  await withTempDir(async (directory) => {
    const { overlays } = await setup({ userDataPath: directory })
    overlays.showDock()
    await flush()
    const win = overlays.dock.getWindow()
    assert.ok(win)
    assert.equal(win.loadedFile.endsWith(path.join('renderer', 'dock.html')), true)
    assert.equal(win.options.title, 'Wemux Bots')
    assert.equal(win.options.type, 'panel')
    assert.deepEqual(win.alwaysOnTop, { flag: true, level: 'floating' })
    assert.deepEqual(win.getBounds(), { x: 0, y: 371, width: 18, height: 184 })
    assert.equal(win.options.webPreferences.preload.endsWith('overlay-preload.cjs'), true)
    overlays.dispose()
  })
})

test('IPC routes actions only from the matching overlay renderer and never accepts approval actions', async () => {
  await withTempDir(async (directory) => {
    const opened = []
    const stopped = []
    const host = {
      openMainChat: async (botId) => { opened.push(botId); return { ok: true } },
      stopBot: async (botId) => { stopped.push(botId); return { ok: true } },
    }
    const { electron, overlays } = await setup({ userDataPath: directory, host })
    overlays.showIsland()
    overlays.showDock()
    await flush()
    overlays.setSnapshot(snapshot)
    const islandWin = overlays.island.getWindow()
    const dockWin = overlays.dock.getWindow()
    const islandSender = { id: islandWin.webContents.id }
    const dockSender = { id: dockWin.webContents.id }
    const stranger = { id: 999999 }

    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: stranger }, { type: 'open-chat', botId: 'bot-1' })
    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: stranger }, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-foreign-1' })
    await flush()
    assert.deepEqual(opened, [])
    assert.deepEqual(stopped, [])

    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'open-chat', botId: 'bot-2' })
    await flush()
    assert.deepEqual(opened, ['bot-2'])
    assert.equal(overlays.island.getMode(), 'collapsed')

    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: dockSender }, { type: 'open-chat', botId: 'bot-1' })
    await flush()
    assert.deepEqual(opened, ['bot-2', 'bot-1'])

    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'stop-bot', botId: 'bot-1', actionId: 'stop-missing-1' })
    await flush()
    assert.deepEqual(stopped, [])
    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'stop-bot', botId: 'bot-1', stopVersion: 99, actionId: 'stop-stale-1' })
    await flush()
    assert.deepEqual(stopped, [])
    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-valid-1' })
    await flush()
    assert.deepEqual(stopped, ['bot-1'])

    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: dockSender }, { type: 'stop-bot', botId: 'bot-1', stopVersion: 1, actionId: 'stop-dock-1' })
    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'approve', botId: 'bot-2' })
    electron.ipcMain.emit(OVERLAY_CHANNELS.action, { sender: islandSender }, { type: 'reject', botId: 'bot-2' })
    await flush()
    assert.deepEqual(stopped, ['bot-1'])

    electron.ipcMain.emit(OVERLAY_CHANNELS.interactive, { sender: islandSender }, { interactive: true })
    assert.equal(islandWin.ignoreMouse, false)
    electron.ipcMain.emit(OVERLAY_CHANNELS.interactive, { sender: stranger }, { interactive: false })
    assert.equal(islandWin.ignoreMouse, false)
    electron.ipcMain.emit(OVERLAY_CHANNELS.ready, { sender: dockSender })
    assert.ok(dockWin.webContents.sent.some((message) => message.channel === OVERLAY_CHANNELS.state))
    overlays.dispose()
  })
})

test('host subscription pushes sanitized snapshots to both overlays', async () => {
  await withTempDir(async (directory) => {
    let publish = null
    let unsubscribed = false
    const host = {
      subscribe(listener) {
        publish = listener
        return () => { unsubscribed = true }
      },
    }
    const { overlays } = await setup({ userDataPath: directory, host })
    overlays.showIsland()
    overlays.showDock()
    await flush()
    assert.equal(typeof publish, 'function')
    publish({
      locale: 'en',
      bots: [{ id: 'bot-1', name: 'Alpha', status: 'thinking', updatedAt: NOW, canStop: true, currentStep: 'secret', approvalCode: '123456' }],
    })
    const islandState = overlays.island.getWindow().webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.state).at(-1).payload
    const dockState = overlays.dock.getWindow().webContents.sent.filter((message) => message.channel === OVERLAY_CHANNELS.state).at(-1).payload
    assert.equal(islandState.bots[0].status, 'running')
    assert.equal(dockState.bots[0].status, 'running')
    assert.equal(JSON.stringify(islandState).includes('secret'), false)
    assert.equal(JSON.stringify(dockState).includes('123456'), false)
    overlays.dispose()
    assert.equal(unsubscribed, true)
  })
})

test('main-window moves, display changes, and refreshMainWindow reconcile both overlays', async () => {
  await withTempDir(async (directory) => {
    const electron = createFakeElectron({ displays: [primary, notched, external], primaryId: 1, userDataPath: directory })
    let mainWindow = new FakeBrowserWindow({ x: 100, y: 100, width: 800, height: 600 })
    const overlays = createDesktopOverlays({
      ...electron,
      host: {},
      getMainWindow: () => mainWindow,
      platform: 'darwin',
      logger: { warn() {} },
      now: () => NOW,
    })
    overlays.showIsland()
    overlays.showDock()
    await flush()
    const islandWin = overlays.island.getWindow()
    const dockWin = overlays.dock.getWindow()
    assert.equal(islandWin.getBounds().x, 602)
    assert.equal(dockWin.getBounds().y, 371)

    mainWindow.setBounds({ x: 1000, y: 100, width: 800, height: 600 })
    assert.equal(islandWin.getBounds().x, Math.round((1512 - 236) / 2))
    assert.equal(islandWin.getBounds().y, 44)
    assert.equal(dockWin.getBounds().y, Math.round(38 + (944 - 184) * 0.5))

    electron.screen.setDisplays([primary], 1)
    electron.screen.emit('display-removed', {}, { id: 2 })
    assert.equal(islandWin.getBounds().x, 602)
    assert.equal(dockWin.getBounds().y, 371)

    electron.screen.setDisplays([primary, notched, external], 1)
    const oldMainWindow = mainWindow
    mainWindow = new FakeBrowserWindow({ x: -1800, y: -100, width: 800, height: 600 })
    overlays.refreshMainWindow()
    assert.equal(islandWin.getBounds().x, Math.round(-1920 + (1920 - 236) / 2))
    assert.equal(dockWin.getBounds().x, -1920)
    oldMainWindow.setBounds({ x: 100, y: 100, width: 800, height: 600 })
    assert.equal(islandWin.getBounds().x, Math.round(-1920 + (1920 - 236) / 2))
    overlays.dispose()
  })
})

test('preferences persist enabled state and closable overlays stay closed on next launch', async () => {
  await withTempDir(async (directory) => {
    const first = await setup({ userDataPath: directory })
    first.overlays.showIsland()
    first.overlays.showDock()
    await flush()
    assert.equal(first.overlays.getPreferences().island.enabled, true)
    assert.equal(first.overlays.getPreferences().dock.enabled, true)
    const islandId = first.overlays.island.getRendererId()
    await first.overlays.island.handleAction(islandId, { type: 'dismiss' })
    first.overlays.dispose()

    const second = await setup({ userDataPath: directory })
    await flush()
    assert.equal(second.overlays.island.getWindow(), null)
    assert.ok(second.overlays.dock.getWindow())
    assert.equal(second.overlays.getPreferences().island.enabled, false)
    assert.equal(second.overlays.getPreferences().dock.enabled, true)
    second.overlays.dispose()
  })
})

test('initialPreferences can seed enabled overlays; dispose removes listeners and allows re-creation', async () => {
  await withTempDir(async (directory) => {
    const electron = createFakeElectron({ displays: [primary], primaryId: 1, userDataPath: directory })
    const options = {
      ...electron,
      host: {},
      initialPreferences: { island: { enabled: true }, dock: { enabled: true } },
      platform: 'darwin',
      logger: { warn() {} },
      now: () => NOW,
    }
    const overlays = createDesktopOverlays(options)
    await flush()
    assert.ok(overlays.island.getWindow())
    assert.ok(overlays.dock.getWindow())
    overlays.dispose()
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.action), 0)
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.interactive), 0)
    assert.equal(electron.ipcMain.listenerCount(OVERLAY_CHANNELS.ready), 0)
    assert.equal(electron.screen.listenerCount('display-added'), 0)
    assert.equal(electron.screen.listenerCount('display-removed'), 0)
    assert.equal(electron.screen.listenerCount('display-metrics-changed'), 0)
    assert.equal(overlays.island.getWindow(), null)
    assert.equal(overlays.dock.getWindow(), null)

    const again = createDesktopOverlays(options)
    await flush()
    assert.ok(again.island.getWindow())
    again.dispose()
  })
})

test('expanding one overlay does not let the other steal focus back and collapse it', async () => {
  await withTempDir(async (directory) => {
    const electron = createFakeElectron({ displays: [primary], primaryId: 1, userDataPath: directory })
    const mainWindow = new FakeBrowserWindow({ x: 100, y: 100, width: 800, height: 600 })
    mainWindow.focus()
    const overlays = createDesktopOverlays({
      ...electron,
      host: {},
      getMainWindow: () => mainWindow,
      getFocusedWindow: () => FakeBrowserWindow.instances.find((win) => win.focused && !win.destroyed) ?? null,
      platform: 'darwin',
      logger: { warn() {} },
      now: () => NOW,
    })
    overlays.showIsland()
    overlays.showDock()
    await flush()
    const islandWin = overlays.island.getWindow()
    const dockWin = overlays.dock.getWindow()
    await overlays.island.handleAction(overlays.island.getRendererId(), { type: 'set-expanded', expanded: true })
    assert.equal(overlays.island.getMode(), 'expanded')
    assert.equal(islandWin.focused, true)

    await overlays.dock.handleAction(overlays.dock.getRendererId(), { type: 'set-expanded', expanded: true })
    assert.equal(overlays.dock.getMode(), 'expanded')
    assert.equal(dockWin.focused, true)
    assert.equal(overlays.island.getMode(), 'collapsed')
    assert.equal(mainWindow.focused, false)
    overlays.dispose()
  })
})

test('non-darwin platform omits the macOS panel window type', async () => {
  await withTempDir(async (directory) => {
    const { overlays } = await setup({ userDataPath: directory, platform: 'linux' })
    overlays.showIsland()
    await flush()
    assert.equal('type' in overlays.island.getWindow().options, false)
    overlays.dispose()
  })
})
