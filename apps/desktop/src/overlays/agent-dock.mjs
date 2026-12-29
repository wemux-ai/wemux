// [INPUT]: Injected Electron window/screen callbacks, shared preference store, and trusted host open-main-chat callback.
// [OUTPUT]: Left screen-edge Agent dock controller: collapsed rail, expandable Bot list, main-chat navigation, work-area/zoom/display bounds, and closable persistence.
// [POS]: Dock-specific subclass of OverlayWindowController; renderer lives in renderer/dock.html + dock-app.js.
// [PROTOCOL]: The dock has no stop or approval action; clicking a Bot only delegates host.openMainChat(botId).

import { OverlayWindowController } from './overlay-controller.mjs'
import { computeDockLayout } from './overlay-geometry.mjs'

export class AgentDockController extends OverlayWindowController {
  constructor(options = {}) {
    super({ ...options, kind: 'dock', allowStop: false })
  }

  computeLayout(display, context) {
    return computeDockLayout({
      display,
      expanded: context.expanded === true,
      botCount: context.botCount,
      zoom: context.zoom,
      offset: context.preferences?.offset ?? 0.5,
    })
  }
}

export const createAgentDockController = (options) => new AgentDockController(options)
