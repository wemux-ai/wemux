// [INPUT]: Main-process agent cursor frames only.
// [OUTPUT]: Read-only window.wemuxCursor.onFrame(callback) subscription; no send/invoke, Node or filesystem primitives.
// [POS]: Narrow preload bridge for the sandboxed agent cursor overlay renderer.
// [PROTOCOL]: Keep this bridge receive-only; update this header when the channel or API changes.

const { contextBridge, ipcRenderer } = require('electron')

const FRAME_CHANNEL = 'wemux:agent-cursor:frame'

contextBridge.exposeInMainWorld('wemuxCursor', Object.freeze({
  onFrame(callback) {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, frame) => callback(frame)
    ipcRenderer.on(FRAME_CHANNEL, listener)
    return () => {
      ipcRenderer.removeListener(FRAME_CHANNEL, listener)
    }
  },
}))
