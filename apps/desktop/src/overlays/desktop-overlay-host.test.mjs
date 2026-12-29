import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesktopOverlayHost, OVERLAY_BRIDGE_CHANNELS } from './desktop-overlay-host.mjs'
import { createFakeIpcMain, flush } from './fake-electron.mjs'

const NOW = 1_800_000_000_000
const TARGET_KEY = '0123456789abcdef'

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

const runningSnapshot = (overrides = {}) => ({
  locale: 'zh',
  bots: [
    {
      id: 'bot-1',
      name: 'Alpha',
      status: 'running',
      updatedAt: NOW - 1000,
      canStop: true,
      stopTargetKey: TARGET_KEY,
      ...overrides,
    },
    {
      id: 'bot-2',
      name: 'Beta',
      status: 'waiting',
      updatedAt: NOW - 2000,
      canStop: true,
      stopTargetKey: 'fedcba9876543210',
    },
  ],
})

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
    now: () => NOW,
  })
  const published = []
  host.host.subscribe((snapshot) => published.push(snapshot))
  const publishSnapshot = (snapshot = runningSnapshot()) => {
    ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, snapshot)
  }
  return {
    ipcMain,
    host,
    mainWindow,
    publishSnapshot,
    published,
    latestSnapshot: () => published.at(-1),
    getShowCount: () => showCount,
  }
}

const stopBinding = (snapshot, botId) => {
  const bot = snapshot.bots.find((candidate) => candidate.id === botId)
  assert.ok(bot?.stopVersion, `missing stopVersion for ${botId}`)
  return { status: bot.status, updatedAt: bot.updatedAt, stopVersion: bot.stopVersion }
}

test('overlay bridge channels are narrow and contain no approval or arbitrary invoke channel', () => {
  assert.deepEqual(Object.keys(OVERLAY_BRIDGE_CHANNELS).sort(), ['command', 'commandResult', 'snapshot'])
  assert.equal(JSON.stringify(OVERLAY_BRIDGE_CHANNELS).includes('approve'), false)
  assert.equal(JSON.stringify(OVERLAY_BRIDGE_CHANNELS).includes('reject'), false)
})

test('snapshots are forwarded sanitized only from the authorized local main frame', () => {
  const { ipcMain, host, mainWindow, publishSnapshot } = setup()
  const received = []
  const unsubscribe = host.host.subscribe((snapshot) => received.push(snapshot))
  const snapshot = {
    locale: 'zh',
    bots: [{
      id: 'bot-1',
      name: 'Alpha',
      status: 'running',
      updatedAt: NOW - 1000,
      canStop: true,
      stopTargetKey: TARGET_KEY,
      sessionId: 'session-secret',
      content: 'secret content',
    }],
  }

  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: { id: 999 } }, snapshot)
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.snapshot, { sender: mainWindow.webContents }, null)
  publishSnapshot(snapshot)
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].bots, [{
    id: 'bot-1',
    name: 'Alpha',
    status: 'running',
    updatedAt: NOW - 1000,
    canStop: true,
    stopVersion: 1,
  }])
  const serialized = JSON.stringify(received[0])
  for (const hidden of [TARGET_KEY, 'session-secret', 'secret content']) {
    assert.equal(serialized.includes(hidden), false)
  }

  unsubscribe()
  publishSnapshot(snapshot)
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
  assert.deepEqual(message.payload, {
    id: message.payload.id,
    type: 'open-chat',
    botId: 'bot-1',
  })
  assert.equal(typeof message.payload.id, 'string')

  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: { id: 999 } }, { id: message.payload.id, ok: true })
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: mainWindow.webContents }, { id: message.payload.id, ok: true })
  assert.deepEqual(await pending, { ok: true })
  host.dispose()
})

test('stopBot sends only the bounded stop command without showing the main window and normalizes failures', async () => {
  const { ipcMain, host, mainWindow, publishSnapshot, latestSnapshot, getShowCount } = setup()
  publishSnapshot()
  const binding = stopBinding(latestSnapshot(), 'bot-2')
  const pending = host.host.stopBot('bot-2', binding, binding.stopVersion)
  assert.equal(getShowCount(), 0)
  const message = mainWindow.webContents.sent[0]
  assert.equal(message.channel, OVERLAY_BRIDGE_CHANNELS.command)
  assert.deepEqual(message.payload, {
    id: message.payload.id,
    type: 'stop-bot',
    botId: 'bot-2',
    expiresAt: NOW + 50,
    expected: { status: 'waiting', updatedAt: NOW - 2000 },
    stopTargetKey: 'fedcba9876543210',
  })
  for (const forbidden of ['sessionId', 'content', 'title', 'message']) {
    assert.equal(Object.hasOwn(message.payload, forbidden), false)
  }
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: mainWindow.webContents }, {
    id: message.payload.id,
    ok: false,
    error: 'stop_failed',
  })
  assert.deepEqual(await pending, { ok: false, error: 'stop_failed' })
  host.dispose()
})

test('stopBot fails closed when the clicked version, state, active status, or target key cannot be confirmed', async () => {
  const { host, mainWindow, publishSnapshot, latestSnapshot } = setup()
  assert.deepEqual(await host.host.stopBot('bot-1'), { ok: false, reason: 'stop_unavailable' })
  assert.equal(mainWindow.webContents.sent.length, 0)

  publishSnapshot()
  const binding = stopBinding(latestSnapshot(), 'bot-1')
  assert.deepEqual(await host.host.stopBot('bot-1'), { ok: false, reason: 'invalid_stop_version' })
  assert.deepEqual(await host.host.stopBot('bot-1', binding), { ok: false, reason: 'invalid_stop_version' })
  assert.deepEqual(await host.host.stopBot('bot-1', binding, 0), { ok: false, reason: 'invalid_stop_version' })
  assert.deepEqual(await host.host.stopBot('bot-1', binding, '1'), { ok: false, reason: 'invalid_stop_version' })
  assert.deepEqual(await host.host.stopBot('bot-1', binding, binding.stopVersion + 1), {
    ok: false,
    reason: 'stop_target_changed',
  })
  assert.deepEqual(await host.host.stopBot('bot-1', {
    status: 'running',
    updatedAt: NOW - 999,
  }, binding.stopVersion), { ok: false, reason: 'stop_target_changed' })
  assert.deepEqual(await host.host.stopBot('bot-1', {
    status: 'waiting',
    updatedAt: NOW - 1000,
  }, binding.stopVersion), { ok: false, reason: 'stop_target_changed' })
  assert.deepEqual(await host.host.stopBot('bot-1', {
    status: 'idle',
    updatedAt: NOW - 1000,
  }, binding.stopVersion), { ok: false, reason: 'invalid_stop_target' })
  assert.equal(mainWindow.webContents.sent.length, 0)

  publishSnapshot(runningSnapshot({ status: 'completed', canStop: false }))
  assert.deepEqual(await host.host.stopBot('bot-1', binding, binding.stopVersion), {
    ok: false,
    reason: 'stop_unavailable',
  })

  publishSnapshot(runningSnapshot({ stopTargetKey: undefined }))
  assert.deepEqual(await host.host.stopBot('bot-1', binding, binding.stopVersion), {
    ok: false,
    reason: 'stop_unavailable',
  })

  publishSnapshot(runningSnapshot({ updatedAt: 0 }))
  assert.deepEqual(await host.host.stopBot('bot-1', binding, binding.stopVersion), {
    ok: false,
    reason: 'stop_unavailable',
  })
  assert.equal(mainWindow.webContents.sent.length, 0)
  host.dispose()
})

test('stopVersion changes whenever the target changes even with identical timestamps and never reaches renderers as a key', async () => {
  const { host, mainWindow, publishSnapshot, latestSnapshot } = setup()
  publishSnapshot()
  const first = stopBinding(latestSnapshot(), 'bot-1')
  assert.equal(first.stopVersion, 1)
  assert.equal(JSON.stringify(latestSnapshot()).includes(TARGET_KEY), false)

  publishSnapshot()
  assert.equal(stopBinding(latestSnapshot(), 'bot-1').stopVersion, 1, 'same target keeps its version')

  publishSnapshot(runningSnapshot({ stopTargetKey: 'ffffffffffffffff' }))
  const replacement = stopBinding(latestSnapshot(), 'bot-1')
  assert.equal(replacement.updatedAt, first.updatedAt)
  assert.equal(replacement.status, first.status)
  assert.ok(replacement.stopVersion > first.stopVersion, 'same timestamp target replacement gets a new version')
  assert.deepEqual(await host.host.stopBot('bot-1', first, first.stopVersion), {
    ok: false,
    reason: 'stop_target_changed',
  })
  assert.equal(mainWindow.webContents.sent.length, 0, 'stale click must not acquire a new 5s deadline')

  publishSnapshot(runningSnapshot({ stopTargetKey: 'ffffffffffffffff', updatedAt: NOW - 500 }))
  const changedState = stopBinding(latestSnapshot(), 'bot-1')
  assert.ok(changedState.stopVersion > replacement.stopVersion)

  publishSnapshot(runningSnapshot({ stopTargetKey: 'ffffffffffffffff', updatedAt: NOW - 500, stopVersion: 999 }))
  assert.equal(stopBinding(latestSnapshot(), 'bot-1').stopVersion, changedState.stopVersion, 'web cannot spoof stopVersion')

  publishSnapshot(runningSnapshot({ status: 'completed', canStop: false }))
  publishSnapshot(runningSnapshot({ stopTargetKey: 'ffffffffffffffff', updatedAt: NOW - 500 }))
  assert.ok(stopBinding(latestSnapshot(), 'bot-1').stopVersion > changedState.stopVersion, 'reappearing target gets a new version')
  host.dispose()
})

test('stopBot accepts the exact clicked version and state captured by the overlay controller', async () => {
  const { ipcMain, host, mainWindow, publishSnapshot, latestSnapshot } = setup()
  publishSnapshot()
  const binding = stopBinding(latestSnapshot(), 'bot-1')
  const pending = host.host.stopBot('bot-1', {
    status: binding.status,
    updatedAt: binding.updatedAt,
  }, binding.stopVersion)
  const message = mainWindow.webContents.sent[0]
  assert.equal(message.payload.expected.updatedAt, NOW - 1000)
  ipcMain.emit(OVERLAY_BRIDGE_CHANNELS.commandResult, { sender: mainWindow.webContents }, {
    id: message.payload.id,
    ok: true,
  })
  assert.deepEqual(await pending, { ok: true })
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
    local.publishSnapshot()
    const binding = stopBinding(local.latestSnapshot(), 'bot-1')
    assert.deepEqual(await local.host.host.openMainChat('bad id with spaces'), { ok: false, reason: 'invalid_bot_id' })
    assert.deepEqual(await local.host.host.stopBot(''), { ok: false, reason: 'invalid_bot_id' })
    assert.deepEqual(await local.host.host.openMainChat('bot-1'), { ok: false, reason: 'timeout' })
    local.mainWindow.destroyed = true
    assert.deepEqual(await local.host.host.stopBot('bot-1', binding, binding.stopVersion), {
      ok: false,
      reason: 'main_window_unavailable',
    })
    local.host.dispose()
  } finally {
    clearTimeout(keepAlive)
  }
})

test('dispose removes bridge listeners and resolves pending commands as disposed', async () => {
  const keepAlive = setTimeout(() => {}, 1_000)
  try {
    const { ipcMain, host, mainWindow, publishSnapshot, latestSnapshot } = setup({ commandTimeoutMs: 1_000 })
    publishSnapshot()
    const binding = stopBinding(latestSnapshot(), 'bot-1')
    const pending = host.host.stopBot('bot-1', binding, binding.stopVersion)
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
