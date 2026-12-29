// [INPUT]: Electron contextBridge/ipcRenderer and main-process overlay state/layout/notice events.
// [OUTPUT]: Narrow frozen window.__WEMUX_OVERLAY__ bridge for overlay renderers; buffers the latest state/layout/notice, whitelists action fields (including stopVersion and actionId for stop-bot), and exposes no Node primitives or arbitrary IPC channels.
// [POS]: Sandboxed preload for island.html and dock.html only; main process independently authorizes every sender and action.
// [PROTOCOL]: Keep channel names aligned with overlay-contract.mjs; never add approval or arbitrary invoke methods here.

const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = Object.freeze({
  state: 'wemux:overlay:state',
  layout: 'wemux:overlay:layout',
  notice: 'wemux:overlay:notice',
  action: 'wemux:overlay:action',
  interactive: 'wemux:overlay:interactive',
  ready: 'wemux:overlay:ready',
})

const ACTION_TYPES = new Set(['open-chat', 'stop-bot', 'set-expanded', 'collapse', 'dismiss'])
const STOP_ACTION_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const stateListeners = new Set()
const layoutListeners = new Set()
const noticeListeners = new Set()
let latestState = null
let latestLayout = null
let latestNotice = null

ipcRenderer.on(CHANNELS.state, (_event, payload) => {
  if (!isPlainObject(payload)) return
  latestState = payload
  for (const listener of stateListeners) listener(payload)
})

ipcRenderer.on(CHANNELS.layout, (_event, payload) => {
  if (!isPlainObject(payload)) return
  latestLayout = payload
  for (const listener of layoutListeners) listener(payload)
})

ipcRenderer.on(CHANNELS.notice, (_event, payload) => {
  if (!isPlainObject(payload) || typeof payload.code !== 'string') return
  latestNotice = payload
  for (const listener of noticeListeners) listener(payload)
})

const subscribe = (listeners, getLatest) => (listener) => {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  const latest = getLatest()
  if (latest) listener(latest)
  return () => listeners.delete(listener)
}

const onState = subscribe(stateListeners, () => latestState)
const onLayout = subscribe(layoutListeners, () => latestLayout)
const onNotice = subscribe(noticeListeners, () => latestNotice)

const normalizeAction = (action) => {
  if (!isPlainObject(action) || typeof action.type !== 'string' || !ACTION_TYPES.has(action.type)) return null
  if (action.type === 'open-chat') {
    if (typeof action.botId !== 'string' || !action.botId.trim()) return null
    return { type: 'open-chat', botId: action.botId }
  }
  if (action.type === 'stop-bot') {
    if (typeof action.botId !== 'string' || !action.botId.trim()) return null
    if (!Number.isSafeInteger(action.stopVersion) || action.stopVersion <= 0) return null
    if (typeof action.actionId !== 'string' || !STOP_ACTION_ID_PATTERN.test(action.actionId)) return null
    return {
      type: 'stop-bot',
      botId: action.botId,
      stopVersion: action.stopVersion,
      actionId: action.actionId,
    }
  }
  if (action.type === 'set-expanded') {
    if (typeof action.expanded !== 'boolean') return null
    return { type: 'set-expanded', expanded: action.expanded }
  }
  return { type: action.type }
}

const sendAction = (action) => {
  const normalized = normalizeAction(action)
  if (!normalized) return false
  ipcRenderer.send(CHANNELS.action, normalized)
  return true
}

const setInteractive = (interactive) => {
  ipcRenderer.send(CHANNELS.interactive, { interactive: interactive === true })
}

const ready = () => {
  ipcRenderer.send(CHANNELS.ready)
}

const overlayBridge = Object.freeze({
  onState,
  onLayout,
  onNotice,
  sendAction,
  setInteractive,
  ready,
})

if (process.isMainFrame !== false) {
  contextBridge.exposeInMainWorld('__WEMUX_OVERLAY__', overlayBridge)
}
