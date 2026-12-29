// [INPUT]: window.__WEMUX_OVERLAY__ from overlay-preload.cjs and the classic dock-app.js bundle.
// [OUTPUT]: Mounts the left-edge dock renderer once the local HTML document is ready.
// [POS]: Tiny boot script for dock.html; no network, no Node, no inline script.

(function () {
  'use strict'
  const bridge = window.__WEMUX_OVERLAY__
  if (!bridge || !window.WemuxDockApp) return
  window.WemuxDockApp.mountDock({ document: window.document, bridge })
})()
