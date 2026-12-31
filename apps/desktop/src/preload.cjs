// [INPUT]: Electron contextBridge/ipcRenderer events (`wemux:deep-link`, `wemux:update`, `wemux:remote-fallback`, `wemux:overlay-command`).
// [OUTPUT]: Narrow frozen `window.__WEMUX_DESKTOP__` bridge (including the overlay snapshot/command bridge), exposed only to the local frontend main frame; never exposes Node primitives.
// [POS]: Sandboxed preload for local bundled/dev windows only; remote windows load without this preload and main IPC still authorizes every command.
// [PROTOCOL]: Update this header when the preload bridge contract changes, then check apps/desktop/AGENTS.md.

const { contextBridge, ipcRenderer } = require('electron')

const deepLinkListeners = new Set()
const updateListeners = new Set()
const remoteFallbackListeners = new Set()
const overlayCommandListeners = new Set()
const seenOverlayCommandIds = new Set()
const pendingDeepLinks = []
const OVERLAY_COMMAND_TYPES = new Set(['open-chat', 'stop-bot'])
const STOP_STATUSES = new Set(['running', 'waiting'])
const STOP_TARGET_KEY_PATTERN = /^[a-f0-9]{16}$/
const MAX_SEEN_OVERLAY_COMMANDS = 256
let pendingRemoteFallback = null

ipcRenderer.on('wemux:deep-link', (_event, urls) => {
  const normalizedUrls = Array.isArray(urls) ? urls.filter((url) => typeof url === 'string') : []
  if (deepLinkListeners.size === 0) {
    pendingDeepLinks.push(...normalizedUrls)
    return
  }
  for (const listener of deepLinkListeners) listener(normalizedUrls)
})

ipcRenderer.on('wemux:update', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return
  for (const listener of updateListeners) listener(payload)
})

ipcRenderer.on('wemux:remote-fallback', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return
  pendingRemoteFallback = {
    reason: typeof payload.reason === 'string' ? payload.reason : 'unknown',
    at: typeof payload.at === 'number' ? payload.at : Date.now(),
  }
  for (const listener of remoteFallbackListeners) listener(pendingRemoteFallback)
})

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const normalizeOverlayCommand = (payload) => {
  if (!isPlainObject(payload)) return null
  if (typeof payload.id !== 'string' || !payload.id.trim()) return null
  if (!OVERLAY_COMMAND_TYPES.has(payload.type)) return null
  if (typeof payload.botId !== 'string' || !payload.botId.trim()) return null
  const command = {
    id: payload.id,
    type: payload.type,
    botId: payload.botId,
  }
  if (payload.type === 'stop-bot') {
    // Keep only the whitelisted stop binding fields. Missing or malformed
    // fields stay absent so the web resolver rejects the command.
    if (typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt) && payload.expiresAt > 0) {
      command.expiresAt = payload.expiresAt
    }
    if (
      isPlainObject(payload.expected)
      && STOP_STATUSES.has(payload.expected.status)
      && typeof payload.expected.updatedAt === 'number'
      && Number.isFinite(payload.expected.updatedAt)
      && payload.expected.updatedAt > 0
    ) {
      command.expected = {
        status: payload.expected.status,
        updatedAt: payload.expected.updatedAt,
      }
    }
    if (typeof payload.stopTargetKey === 'string' && STOP_TARGET_KEY_PATTERN.test(payload.stopTargetKey)) {
      command.stopTargetKey = payload.stopTargetKey
    }
  }
  return command
}

const rememberOverlayCommand = (id) => {
  if (seenOverlayCommandIds.has(id)) return false
  seenOverlayCommandIds.add(id)
  if (seenOverlayCommandIds.size > MAX_SEEN_OVERLAY_COMMANDS) {
    const oldest = seenOverlayCommandIds.values().next().value
    seenOverlayCommandIds.delete(oldest)
  }
  return true
}

const sendOverlayCommandResult = (id, result) => {
  const payload = { id, ok: Boolean(result && result.ok === true) }
  if (result && typeof result.error === 'string' && result.error.trim()) {
    payload.error = result.error.trim().slice(0, 80)
  }
  ipcRenderer.send('wemux:overlay-command-result', payload)
}

const dispatchOverlayCommand = (command) => {
  for (const listener of [...overlayCommandListeners]) {
    Promise.resolve()
      .then(() => listener(command))
      .then((result) => sendOverlayCommandResult(command.id, result))
      .catch(() => sendOverlayCommandResult(command.id, { ok: false }))
  }
}

ipcRenderer.on('wemux:overlay-command', (_event, payload) => {
  const command = normalizeOverlayCommand(payload)
  if (!command) return
  if (!rememberOverlayCommand(command.id)) {
    sendOverlayCommandResult(command.id, { ok: false, error: 'duplicate_command' })
    return
  }
  if (overlayCommandListeners.size === 0) {
    // Never replay a command after the web bridge appears. A timed-out stop
    // must not be applied later to a different active task.
    sendOverlayCommandResult(command.id, { ok: false, error: 'no_listener' })
    return
  }
  dispatchOverlayCommand(command)
})

const overlayBridge = Object.freeze({
  publishSnapshot(snapshot) {
    if (!isPlainObject(snapshot)) return false
    ipcRenderer.send('wemux:overlay-snapshot', snapshot)
    return true
  },
  onCommand(listener) {
    if (typeof listener !== 'function') return () => {}
    overlayCommandListeners.add(listener)
    return () => overlayCommandListeners.delete(listener)
  },
})

const invokeComputerHost = (command, args = {}) => (
  ipcRenderer.invoke('wemux:invoke', command, args && typeof args === 'object' ? args : {})
)

const computerHostBridge = Object.freeze({
  status: () => invokeComputerHost('computer_host_status'),
  enable: () => invokeComputerHost('computer_host_enable'),
  getApprovalCode: () => invokeComputerHost('computer_host_get_approval_code'),
  rotateApprovalCode: () => invokeComputerHost('computer_host_rotate_approval_code'),
  unpair: () => invokeComputerHost('computer_host_unpair'),
  openPermissionSettings: (target) => invokeComputerHost('computer_host_open_permission_settings', {
    target: typeof target === 'string' ? target : '',
  }),
  refreshPermissions: () => invokeComputerHost('computer_host_refresh_permissions'),
  promptPermission: (target) => invokeComputerHost('computer_host_prompt_permission', {
    target: typeof target === 'string' ? target : '',
  }),
  getEmergencyShortcut: () => invokeComputerHost('computer_host_emergency_shortcut'),
  stop: () => invokeComputerHost('computer_host_stop'),
  emergencyStop: () => invokeComputerHost('computer_host_emergency_stop'),
  enroll: (payload) => invokeComputerHost('computer_host_enroll', {
    enrollmentCode: typeof payload?.enrollmentCode === 'string' ? payload.enrollmentCode : '',
    name: typeof payload?.name === 'string' ? payload.name : undefined,
    machineName: typeof payload?.machineName === 'string' ? payload.machineName : undefined,
    platform: typeof payload?.platform === 'string' ? payload.platform : undefined,
  }),
})

const desktopBridge = {
  platform: process.platform,
  invoke(command, args) {
    return ipcRenderer.invoke('wemux:invoke', command, args)
  },
  computerHost: computerHostBridge,
  overlay: overlayBridge,
  onDeepLink(listener) {
    if (typeof listener !== 'function') return () => {}
    deepLinkListeners.add(listener)
    if (pendingDeepLinks.length > 0) {
      listener(pendingDeepLinks.splice(0))
    }
    return () => deepLinkListeners.delete(listener)
  },
  onUpdate(listener) {
    if (typeof listener !== 'function') return () => {}
    updateListeners.add(listener)
    return () => updateListeners.delete(listener)
  },
  onRemoteFallback(listener) {
    if (typeof listener !== 'function') return () => {}
    remoteFallbackListeners.add(listener)
    if (pendingRemoteFallback) {
      listener(pendingRemoteFallback)
    }
    return () => remoteFallbackListeners.delete(listener)
  },
}

// Only the main frame receives the desktop bridge. Subframes stay unprivileged
// and the main process independently rejects non-main-frame IPC senders.
if (process.isMainFrame !== false) {
  contextBridge.exposeInMainWorld('__WEMUX_DESKTOP__', Object.freeze(desktopBridge))
}
