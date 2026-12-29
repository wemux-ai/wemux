const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('__WEMUX_HOST_SPIKE__', Object.freeze({
  getInfo: () => ipcRenderer.invoke('host-remote:get-info'),
  getPermissions: () => ipcRenderer.invoke('host-remote:get-permissions'),
  promptAccessibility: () => ipcRenderer.invoke('host-remote:prompt-accessibility'),
  openPermissionSettings: (target) => ipcRenderer.invoke('host-remote:open-permission-settings', { target }),
  injectInput: (event) => ipcRenderer.invoke('host-remote:inject-input', event),
}))
