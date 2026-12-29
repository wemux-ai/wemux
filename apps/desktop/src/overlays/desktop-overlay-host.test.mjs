import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesktopOverlayHost, OVERLAY_BRIDGE_CHANNELS } from './desktop-overlay-host.mjs'
import { createFakeIpcMain, flush } from './fake-electron.mjs'

const createMainWindow = (id = 1) => {
  const sent = []
  const webContents = {
    id,
    sent,
    destroyed: false,
    isDestroyed() { return this.destroyed },
    send(channel, payload) { sent.push({ channel, payload }) },
  }
  return {
    webContents,
    destroyed: false,
    isDestroyed() { return this.destroyed },
  }
}

const setup = ({
  mainWindow = createMainWindow(),
  authorized = true,
  local = true,
  commandTimeoutMs = 50,
} = {}) => {
  const ipcMain = createFakeIpcMain()
  let showCount = 0
  const host = createDesktopOverlayHost({
    ipcMain,
    getMainWindow: () => mainWindow,
    authorizeSender: (event) => authorized && event?.sender === mainWindow.webContents,
    isLocalFrontend: () => local,
    showMainWindow: () => { showCount += 1 },
    logger: { warn() {} },
    commandTimeoutMs,
    now: () => 1_800_000_000_000,
  })
  return { ipcMain, host, mainWindow, getShowCount: () => showCount }
}

test('overlay bridge channels are narrow and contain no approval or arbitrary invoke channel', () => {
  assert.deepEqual(Object.keys(OVERLAY_BRIDGE_CHANNELS).sort(), ['command', 'commandResult', 'snapshot'])
  assert.equal(JSON.stringify(OVERLAY_BRIDGE_CHANNELS).includes('approve'), false)
  assert.equal(JSON.stringify(OVERLAY_BRIDGE_CHANNELS).includes('reject'), false)
})

test('snapshots are forwarded only from the authorized local main frame', () => {
  const { ipcMain, host, mainWindow } = setup()
  const received = []
  const unsubscribe = host.host.subscribe((snapshot) => received.push(snapshot))
  const snapshot = { locale: 'zh', bots: [{ id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: 1, canStop: true }] }

  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: { id: 999 } }, snapshot)
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, null)
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, snapshot)
  assert.deepEqual(received, [snapshot])

  unsubscribe()
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, snapshot)
  assert.equal(received.length, 1)
  host.dispose()
})

test('openMainChat shows the main window, sends only open-chat, and resolves the matching result', async () => {
  const { ipcMain, host, mainWindow, getShowCount } = setup()
  const pending = host.host.openMainChat('bot-1')
  assert.equal(getShowCount(), 1)
  assert.equal(mainWindow.webContents.sent.length, 1)
  const message = mainWindow.webContents.sent[0]
  assert.equal(message.channel, OVERLAY_BRIDGE_CHANNELS.command)
  assert.equal(message.payload.type, 'open-chat')
  assert.equal(message.payload.botId, 'bot-1')
  assert.equal(typeof message.payload.id, 'string')

  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: { id: 999 } }, { id: message.payload.id, ok: true })
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: mainWindow.webContents }, { id: message.payload.id, ok: true })
  assert.deepEqual(await pending, { ok: true })
  host.dispose()
})

test('stopBot sends only stop-bot without showing the main window and normalizes failures', async () => {
  const { ipcMain, host, mainWindow, getShowCount } = setup()
  const pending = host.host.stopBot('bot-2')
  assert.equal(getShowCount(), 0)
  const message = mainWindow.webContents.sent[0]
  assert.equal(message.payload.type, 'stop-bot')
  assert.equal(message.payload.botId, 'bot-2')
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: mainWindow.webContents }, {
    id: message.payload.id,
    ok: false,
    error: 'stop_failed',
  })
  assert.deepEqual(await pending, { ok: false, error: 'stop_failed' })
  host.dispose()
})

test('commands fail closed for invalid bot ids, remote frontends, missing windows, and timeouts', async () => {
  // The host command timeout is unref'd so it never keeps Electron alive; keep
  // Node 22's test runner from cancelling the awaited timeout when it is the
  // only pending handle.
  const keepAlive = setTimeout(() => {}, 1_000)
  try {
    const remote = setup({ local: false })
    assert.deepEqual(await remote.host.host.openMainChat('bot-1'), { ok: false, reason: 'local_frontend_required' })
    assert.equal(remote.mainWindow.webContents.sent.length, 0)
    remote.host.dispose()

    const local = setup({ commandTimeoutMs: 5 })
    assert.deepEqual(await local.host.host.openMainChat('bad id with spaces'), { ok: false, reason: 'invalid_bot_id' })
    assert.deepEqual(await local.host.host.stopBot(''), { ok: false, reason: 'invalid_bot_id' })
    assert.deepEqual(await local.host.host.openMainChat('bot-1'), { ok: false, reason: 'timeout' })
    local.mainWindow.destroyed = true
    assert.deepEqual(await local.host.host.stopBot('bot-1'), { ok: false, reason: 'main_window_unavailable' })
    local.host.dispose()
  } finally {
    clearTimeout(keepAlive)
  }
})

test('dispose removes bridge listeners and resolves pending commands as disposed', async () => {
  const keepAlive = setTimeout(() => {}, 1_000)
  try {
    const { ipcMain, host, mainWindow } = setup({ commandTimeoutMs: 1_000 })
    const pending = host.host.stopBot('bot-1')
    assert.equal(ipcMain.listenerCount(OVERLAY_BRIDGE_CHANNELS.snapshot), 1)
    assert.equal(ipcMain.listenerCount(OVERLAY_BRIDGE_CHANNELS.commandResult), 1)
    host.dispose()
    assert.deepEqual(await pending, { ok: false, reason: 'disposed' })
    assert.equal(ipcMain.listenerCount(OVERLAY_BRIDGE_CHANNELS.snapshot), 0)
    assert.equal(ipcMain.listenerCount(OVERLAY_BRIDGE_CHANNELS.commandResult), 0)
    assert.deepEqual(await host.host.stopBot('bot-1'), { ok: false, reason: 'disposed' })
    ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, { bots: [] })
    await flush()
  } finally {
    clearTimeout(keepAlive)
  }
})
