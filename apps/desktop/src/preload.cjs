const { contextBridge, ipcRenderer } = require('electron')

const deepLinkListeners = new Set()
const updateListeners = new Set()
const pendingDeepLinks = []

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
}

contextBridge.exposeInMainWorld('__WEMUX_DESKTOP__', Object.freeze(desktopBridge))
