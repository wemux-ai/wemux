// [INPUT]: Injected Electron window/screen callbacks, shared preference store, and trusted host open/stop callbacks.
// [OUTPUT]: Top dynamic island controller: compact status pill, expandable bot status panel, trusted stop delegation, notch/work-area bounds, and closable persistence.
// [POS]: Island-specific subclass of OverlayWindowController; renderer lives in renderer/island.html + island-app.js.
// [PROTOCOL]: No approval action exists; stop only delegates to host.stopBot(botId, clickedState, stopVersion), which binds the rendered target and calls an existing trusted stop entry.

import { OverlayWindowController } from './overlay-controller.mjs'
import { computeIslandLayout } from './overlay-geometry.mjs'

export class DynamicIslandController extends OverlayWindowController {
  constructor(options = {}) {
    super({ ...options, kind: 'island', allowStop: true })
  }

  computeLayout(display, context) {
    return computeIslandLayout({
      display,
      expanded: context.expanded === true,
      botCount: context.botCount,
      zoom: context.zoom,
      topEdge: context.preferences?.topEdge ?? 'work-area',
    })
  }
}

export const createDynamicIslandController = (options) => new DynamicIslandController(options)
