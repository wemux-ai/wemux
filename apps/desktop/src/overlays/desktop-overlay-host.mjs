// [INPUT]: Electron ipcMain, the trusted local main window, sender authorization, and overlay host callbacks.
// [OUTPUT]: Narrow main-window overlay bridge: accepts sanitized snapshots only from the authorized local main frame, assigns an opaque display stopVersion per stoppable target, forwards open-chat/stop-bot commands to the web app, binds stop commands to the clicked version/state/target key with a deadline, and resolves their results with timeouts.
// [POS]: Main-process host adapter between desktop-overlays.mjs and the local web app; remote frontends have no preload bridge and are rejected here as well.
// [PROTOCOL]: Only open-chat and stop-bot commands exist. Stop commands require the clicked stopVersion, expected {status, updatedAt}, and an opaque stopTargetKey, and carry expiresAt; never session ids, messages, or approval/arbitrary command channels.

import { isPlainOverlayObject, normalizeStopVersion, sanitizeBotId, sanitizeOverlaySnapshot } from './overlay-contract.mjs'

export const OVERLAY_BRIDGE_CHANNELS = Object.freeze({
  snapshot: 'wemux:overlay-snapshot',
  command: 'wemux:overlay-command',
  commandResult: 'wemux:overlay-command-result',
})

export const OVERLAY_BRIDGE_COMMAND_TYPES = Object.freeze(['open-chat', 'stop-bot'])

const DEFAULT_COMMAND_TIMEOUT_MS = 5_000
const MAX_ERROR_LENGTH = 80
const STOP_TARGET_KEY_PATTERN = /^[a-f0-9]{16}$/
const STOP_STATUSES = new Set(['running', 'waiting'])

const normalizeResult = (payload) => {
  const result = { ok: payload?.ok === true }
  if (typeof payload?.error === 'string' && payload.error.trim()) {
    result.error = payload.error.trim().slice(0, MAX_ERROR_LENGTH)
  }
  return result
}

const normalizeStopTargetKey = (value) => (
  typeof value === 'string' && STOP_TARGET_KEY_PATTERN.test(value) ? value : ''
)

const normalizeExpectedStopState = (value) => {
  if (!isPlainOverlayObject(value)) return null
  if (!STOP_STATUSES.has(value.status)) return null
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt) || value.updatedAt <= 0) return null
  return { status: value.status, updatedAt: Math.floor(value.updatedAt) }
}

const findStoppableBot = (snapshot, botId) => {
  const bot = snapshot.bots.find((candidate) => candidate.id === botId)
  if (!bot || bot.canStop !== true || !STOP_STATUSES.has(bot.status)) return null
  if (!Number.isFinite(bot.updatedAt) || bot.updatedAt <= 0) return null
  return bot
}

const buildPublishedSnapshot = (snapshot, bindings) => Object.freeze({
  ...snapshot,
  bots: Object.freeze(snapshot.bots.map((bot) => {
    const base = {
      id: bot.id,
      name: bot.name,
      status: bot.status,
      updatedAt: bot.updatedAt,
      canStop: bot.canStop,
    }
    const binding = bindings.get(bot.id)
    if (!binding) return Object.freeze(base)
    return Object.freeze({ ...base, stopVersion: binding.stopVersion })
  })),
})

export const createDesktopOverlayHost = ({
  ipcMain,
  getMainWindow = () => null,
  authorizeSender = () => false,
  isLocalFrontend = () => true,
  showMainWindow = () => {},
  logger = console,
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  now = Date.now,
  createCommandId = null,
} = {}) => {
  if (!ipcMain) throw new Error('ipcMain is required')

  const timeoutMs = Number.isFinite(commandTimeoutMs) && commandTimeoutMs > 0
    ? commandTimeoutMs
    : DEFAULT_COMMAND_TIMEOUT_MS
  const subscribers = new Set()
  const pendingCommands = new Map()
  let latestSnapshot = sanitizeOverlaySnapshot({ bots: [] }, { nowMs: now() })
  let latestStopBindings = new Map()
  let stopVersionCounter = 0
  let commandCounter = 0
  let disposed = false

  const isAuthorized = (event) => {
    try {
      return authorizeSender(event) === true
    } catch {
      return false
    }
  }

  const onSnapshot = (event, rawSnapshot) => {
    if (disposed || !isAuthorized(event)) {
      logger?.warn?.('[desktop-overlay-host] ignored snapshot from unauthorized sender')
      return
    }
    if (!isPlainOverlayObject(rawSnapshot)) return
    const sanitized = sanitizeOverlaySnapshot(rawSnapshot, { nowMs: now() })
    const stopTargetKeys = new Map()
    if (Array.isArray(rawSnapshot.bots)) {
      for (const rawBot of rawSnapshot.bots) {
        if (!isPlainOverlayObject(rawBot)) continue
        const botId = sanitizeBotId(rawBot.id)
        const stopTargetKey = normalizeStopTargetKey(rawBot.stopTargetKey)
        if (botId && stopTargetKey) stopTargetKeys.set(botId, stopTargetKey)
      }
    }
    const nextBindings = new Map()
    for (const bot of sanitized.bots) {
      if (!bot.canStop) continue
      const stopTargetKey = stopTargetKeys.get(bot.id) ?? ''
      if (!stopTargetKey) continue
      const previous = latestStopBindings.get(bot.id)
      const unchanged = previous
        && previous.stopTargetKey === stopTargetKey
        && previous.status === bot.status
        && previous.updatedAt === bot.updatedAt
      const stopVersion = unchanged ? previous.stopVersion : ++stopVersionCounter
      nextBindings.set(bot.id, {
        stopVersion,
        stopTargetKey,
        status: bot.status,
        updatedAt: bot.updatedAt,
      })
    }
    const published = buildPublishedSnapshot(sanitized, nextBindings)
    latestSnapshot = published
    latestStopBindings = nextBindings
    // Forward only the public overlay contract plus main's opaque display
    // version; the stop target key and session data stay in main.
    for (const publish of [...subscribers]) {
      try {
        publish(published)
      } catch (error) {
        logger?.warn?.('[desktop-overlay-host] snapshot subscriber failed', error?.code || error?.name || 'error')
      }
    }
  }

  const onCommandResult = (event, payload) => {
    if (disposed || !isAuthorized(event)) return
    if (!isPlainOverlayObject(payload) || typeof payload.id !== 'string') return
    const pending = pendingCommands.get(payload.id)
    if (!pending) return
    if (event?.sender?.id !== pending.webContentsId) return
    pendingCommands.delete(payload.id)
    clearTimeout(pending.timer)
    pending.resolve(normalizeResult(payload))
  }

  ipcMain.on(OVERLAY_BRIDGE_CHANNELS.snapshot, onSnapshot)
  ipcMain.on(OVERLAY_BRIDGE_CHANNELS.commandResult, onCommandResult)

  const sendCommand = (type, botId, { showWindow = false, expected = null, stopTargetKey = '' } = {}) => {
    if (disposed) return Promise.resolve({ ok: false, reason: 'disposed' })
    if (!OVERLAY_BRIDGE_COMMAND_TYPES.includes(type)) {
      return Promise.resolve({ ok: false, reason: 'unsupported_command' })
    }
    if (type === 'stop-bot' && (!expected || !stopTargetKey)) {
      return Promise.resolve({ ok: false, reason: 'stop_unavailable' })
    }
    if (!isLocalFrontend()) {
      return Promise.resolve({ ok: false, reason: 'local_frontend_required' })
    }
    if (showWindow) {
      try {
        showMainWindow()
      } catch (error) {
        logger?.warn?.('[desktop-overlay-host] failed to show main window', error?.code || error?.name || 'error')
      }
    }
    const mainWindow = typeof getMainWindow === 'function' ? getMainWindow() : null
    if (!mainWindow || mainWindow.isDestroyed?.()) {
      return Promise.resolve({ ok: false, reason: 'main_window_unavailable' })
    }
    const webContents = mainWindow.webContents
    if (!webContents || webContents.isDestroyed?.()) {
      return Promise.resolve({ ok: false, reason: 'main_window_unavailable' })
    }
    const issuedAt = now()
    const id = typeof createCommandId === 'function'
      ? String(createCommandId(type, botId))
      : `overlay-${++commandCounter}-${issuedAt}`
    const payload = { id, type, botId }
    if (type === 'stop-bot') {
      payload.expiresAt = Math.floor(issuedAt + timeoutMs)
      payload.expected = { status: expected.status, updatedAt: expected.updatedAt }
      payload.stopTargetKey = stopTargetKey
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingCommands.delete(id)
        resolve({ ok: false, reason: 'timeout' })
      }, timeoutMs)
      timer.unref?.()
      pendingCommands.set(id, { resolve, timer, webContentsId: webContents.id })
      try {
        webContents.send(OVERLAY_BRIDGE_CHANNELS.command, payload)
      } catch (error) {
        pendingCommands.delete(id)
        clearTimeout(timer)
        logger?.warn?.('[desktop-overlay-host] failed to send overlay command', error?.code || error?.name || 'error')
        resolve({ ok: false, reason: 'send_failed' })
      }
    })
  }

  const host = {
    subscribe(publish) {
      if (typeof publish !== 'function') return () => {}
      subscribers.add(publish)
      return () => subscribers.delete(publish)
    },
    openMainChat(botId) {
      if (disposed) return Promise.resolve({ ok: false, reason: 'disposed' })
      const id = sanitizeBotId(botId)
      if (!id) return Promise.resolve({ ok: false, reason: 'invalid_bot_id' })
      return sendCommand('open-chat', id, { showWindow: true })
    },
    stopBot(botId, expectedState = null, stopVersion = null) {
      if (disposed) return Promise.resolve({ ok: false, reason: 'disposed' })
      const id = sanitizeBotId(botId)
      if (!id) return Promise.resolve({ ok: false, reason: 'invalid_bot_id' })
      const bot = findStoppableBot(latestSnapshot, id)
      const binding = latestStopBindings.get(id) ?? null
      if (!bot || !binding || !binding.stopTargetKey) {
        return Promise.resolve({ ok: false, reason: 'stop_unavailable' })
      }
      const clickedVersion = normalizeStopVersion(stopVersion)
      if (!clickedVersion) {
        return Promise.resolve({ ok: false, reason: 'invalid_stop_version' })
      }
      const clicked = normalizeExpectedStopState(expectedState)
      if (!clicked) return Promise.resolve({ ok: false, reason: 'invalid_stop_target' })
      if (clickedVersion !== binding.stopVersion) {
        return Promise.resolve({ ok: false, reason: 'stop_target_changed' })
      }
      const expected = { status: binding.status, updatedAt: binding.updatedAt }
      if (clicked.status !== expected.status || clicked.updatedAt !== expected.updatedAt) {
        return Promise.resolve({ ok: false, reason: 'stop_target_changed' })
      }
      return sendCommand('stop-bot', id, {
        showWindow: false,
        expected,
        stopTargetKey: binding.stopTargetKey,
      })
    },
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    ipcMain.removeListener?.(OVERLAY_BRIDGE_CHANNELS.snapshot, onSnapshot)
    ipcMain.removeListener?.(OVERLAY_BRIDGE_CHANNELS.commandResult, onCommandResult)
    for (const pending of pendingCommands.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, reason: 'disposed' })
    }
    pendingCommands.clear()
    subscribers.clear()
    latestSnapshot = sanitizeOverlaySnapshot({ bots: [] }, { nowMs: now() })
    latestStopBindings = new Map()
  }

  return {
    host,
    dispose,
    channels: OVERLAY_BRIDGE_CHANNELS,
  }
}
