// [INPUT]: Desktop main-process Electron primitives.
// [OUTPUT]: Public Agent cursor overlay entry points, protocol constants and pure geometry/state helpers.
// [POS]: Barrel for apps/desktop/src/agent-cursor; main.mjs imports createAgentCursorOverlay from here.
// [PROTOCOL]: Keep worker code out of this module; worker event bridges only feed attachSource().

export { createAgentCursorOverlay } from './controller.mjs'
export { createWorkerAgentCursorBridge } from './worker-bridge.mjs'
export {
  buildWorkerActionEventsUrl,
  sanitizeWorkerActionEvent,
} from './worker-event-source.mjs'
export {
  AGENT_CURSOR_CHANNEL,
  AGENT_CURSOR_DEFAULTS,
  AGENT_CURSOR_PARTITION,
  AGENT_CURSOR_PROTOCOL_VERSION,
  parseAgentCursorEvent,
} from './protocol.mjs'
export {
  buildAgentCursorWindowOptions,
  hardenOverlaySession,
} from './window.mjs'
export { createAgentCursorState } from './state.mjs'
export {
  mapWindowScreenshotPoint,
  normalizeDisplays,
  resolveWindowScreenshotPoint,
  toDisplayLocal,
} from './geometry.mjs'
