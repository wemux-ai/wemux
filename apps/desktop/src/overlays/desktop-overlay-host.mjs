// [INPUT]: Electron ipcMain, the trusted local main window, sender authorization, and overlay host callbacks.
// [OUTPUT]: Narrow main-window overlay bridge: accepts sanitized snapshots only from the authorized local main frame, forwards open-chat/stop-bot commands to the web app, and resolves their results with timeouts.
// [POS]: Main-process host adapter between desktop-overlays.mjs and the local web app; remote frontends have no preload bridge and are rejected here as well.
// [PROTOCOL]: Only open-chat and stop-bot commands exist. Never add approval, rejection, permission, or arbitrary command channels.

import { isPlainOverlayObject, sanitizeBotId } from './overlay-contract.mjs'

export const OVERLAY_BRIDGE_CHANNELS = Object.freeze({
  snapshot: 'wemux:overlay-snapshot',
  command: 'wemux:overlay-command',
  commandResult: 'wemux:overlay-command-result',
})

export const OVERLAY_BRIDGE_COMMAND_TYPES = Object.freeze(['open-chat', 'stop-bot'])

const DEFAULT_COMMAND_TIMEOUT_MS = 5_000
const MAX_ERROR_LENGTH = 80

const normalizeResult = (payload) => {
  const result = { ok: payload?.ok === true }
  if (typeof payload?.error === 'string' && payload.error.trim()) {
    result.error = payload.error.trim().slice(0, MAX_ERROR_LENGTH)
  }
  return result
}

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

  const subscribers = new Set()
  const pendingCommands = new Map()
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
    for (const publish of [...subscribers]) {
      try {
        publish(rawSnapshot)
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

  const sendCommand = (type, botId, { showWindow = false } = {}) => {
    if (disposed) return Promise.resolve({ ok: false, reason: 'disposed' })
    if (!OVERLAY_BRIDGE_COMMAND_TYPES.includes(type)) {
      return Promise.resolve({ ok: false, reason: 'unsupported_command' })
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
    const id = typeof createCommandId === 'function'
      ? String(createCommandId(type, botId))
      : `overlay-${++commandCounter}-${now()}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingCommands.delete(id)
        resolve({ ok: false, reason: 'timeout' })
      }, commandTimeoutMs)
      timer.unref?.()
      pendingCommands.set(id, { resolve, timer, webContentsId: webContents.id })
      try {
        webContents.send(OVERLAY_BRIDGE_CHANNELS.command, { id, type, botId })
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
      const id = sanitizeBotId(botId)
      if (!id) return Promise.resolve({ ok: false, reason: 'invalid_bot_id' })
      return sendCommand('open-chat', id, { showWindow: true })
    },
    stopBot(botId) {
      const id = sanitizeBotId(botId)
      if (!id) return Promise.resolve({ ok: false, reason: 'invalid_bot_id' })
      return sendCommand('stop-bot', id, { showWindow: false })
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
  }

  return {
    host,
    dispose,
    channels: OVERLAY_BRIDGE_CHANNELS,
  }
}
