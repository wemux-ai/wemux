// [INPUT]: window.__WEMUX_OVERLAY__ from overlay-preload.cjs and the classic island-app.js bundle.
// [OUTPUT]: Mounts the island renderer once the local HTML document is ready.
// [POS]: Tiny boot script for island.html; no network, no Node, no inline script.

(function () {
  'use strict'
  const bridge = window.__WEMUX_OVERLAY__
  if (!bridge || !window.WemuxIslandApp) return
  window.WemuxIslandApp.mountIsland({ document: window.document, bridge })
})()
