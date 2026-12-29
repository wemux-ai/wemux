// [INPUT]: Electron contextBridge/ipcRenderer and main-process overlay state/layout/notice events.
// [OUTPUT]: Narrow frozen window.__WEMUX_OVERLAY__ bridge for overlay renderers; buffers the latest state/layout/notice and exposes no Node primitives or arbitrary IPC channels.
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

const sendAction = (action) => {
  if (!isPlainObject(action) || typeof action.type !== 'string' || !ACTION_TYPES.has(action.type)) return false
  ipcRenderer.send(CHANNELS.action, action)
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
