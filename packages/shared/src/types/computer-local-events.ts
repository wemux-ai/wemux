// [INPUT]: Worker-side Computer actions and stop events projected for the local desktop cursor overlay.
// [OUTPUT]: Text-free, image-free local action event contract (Agent Cursor overlay v1 wire compatible) plus transport constants.
// [POS]: Cross-surface contract between worker (producer) and desktop overlay (consumer).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerRect } from './computer-window'

export const COMPUTER_LOCAL_ACTION_EVENT_VERSION = 1 as const

/**
 * Transport (worker-owned): loopback SSE `GET /api/host/action-events` on the local worker port.
 * Every action message is `event: computer.action` with one JSON `ComputerLocalActionEvent` as data,
 * followed directly by the desktop Agent Cursor overlay v1 gate (`v`, `kind`, `origin`, `authoritative`,
 * `sessionId`, `seq`, `emittedAt`, `actor`, `point{space:"desktop-logical"}`, `click`).
 * On connect the stream first sends `event: ready` with `{ v, seq }` and never replays old clicks.
 *
 * Loopback-only subscriber contract (browser/DNS-rebinding filtering, NOT local process authentication):
 * loopback socket, single loopback `Host` matching the listening port, `Accept: text/event-stream`,
 * no `Origin`/`Referer` and no browser `Sec-Fetch-Site`/`Dest`/`User` metadata; `Sec-Fetch-Mode` is
 * limited to `cors`, which Node fetch sends. The desktop main-process bridge (Node fetch to literal
 * 127.0.0.1) matches this shape; browser pages, DNS-rebound hosts and cross-origin requests are
 * rejected before headers. Any same-user non-browser process on loopback is still inside the trust
 * boundary (there is no per-process secret), so the wire stays GET-only, CORS-free, minimized and
 * free of text/images/values.
 */
export const COMPUTER_LOCAL_ACTION_EVENTS_PATH = '/api/host/action-events'
export const COMPUTER_LOCAL_ACTION_EVENT_NAME = 'computer.action'
export const COMPUTER_LOCAL_ACTION_READY_EVENT_NAME = 'ready'

/**
 * Coordinate basis for `point`: macOS global logical points, origin at the top-left of the primary
 * display, y grows downward. Points (not pixels), identical to CGWindow bounds, AX position/size and
 * NSScreen DIP coordinates. `displayId` is the CGDirectDisplayID string (same value as Electron
 * `screen` display id on macOS). `windowPoint` is relative to the target window's top-left corner.
 */
export type ComputerLocalCoordinateSpace = 'desktop-logical'

/**
 * Overlay lifecycle kinds:
 * - `cursor`: bot pointer shown/moved at `point` (rests after 160 ms, liveness timeout 3 s without events).
 * - `click`: bot click/input at `point` with `click { button, count }` (press + 520 ms ripple).
 * - `idle`: single action finished; cursor stays resting (does not hide).
 * - `stop`: human takeover, lease loss, approval revoke, emergency/local stop, target change: clear and
 *   hide immediately; the `sessionId` is retired, the next action uses a fresh `sessionId`.
 */
export type ComputerLocalActionEventKind = 'cursor' | 'click' | 'idle' | 'stop'

export interface ComputerLocalPoint {
  space: 'desktop-logical'
  x: number
  y: number
  displayId?: string
}

export interface ComputerLocalClick {
  button: 'left' | 'right' | 'middle'
  count: number
}

export interface ComputerLocalActor {
  actorType: 'bot'
  id: string
  name?: string
}

export interface ComputerLocalWindowTarget {
  windowId: string
  bounds: ComputerRect
  displayId?: string
}

export interface ComputerLocalOffset {
  x: number
  y: number
}

/**
 * Local action event v1. Display-only: never an input command, never contains typed text,
 * accessibility values/titles, clipboard data or images.
 *
 * Authority:
 * - Real macOS sidecar execution: `origin:"native-action"`, `authoritative:true`, no `demo`.
 * - Fake/dev driver: `origin:"synthetic"`, `authoritative:false`, `demo:true` (overlay gate rejects).
 *
 * Session: `sessionId` is the opaque per-action overlay session (the tool request id), so a `stop`
 * retires that session and the next authorized action starts a new one. The wire deliberately omits
 * workspace/request/action/computer ids, ISO duplicates, char counts and every text/image field.
 *
 * Stop: `kind:"stop"` with `stopReason` (takeover, lease_expired, lease_replaced, released,
 * approval_revoked, approval_rejected, emergency_stop, local_stop, unpaired, ...). After a stop no
 * further cursor/click for the retired session is emitted and the worker drops all cached snapshots.
 */
export interface ComputerLocalActionEvent {
  v: typeof COMPUTER_LOCAL_ACTION_EVENT_VERSION
  kind: ComputerLocalActionEventKind
  origin: 'native-action' | 'synthetic'
  authoritative: boolean
  demo?: true
  sessionId: string
  /** Monotonic per worker process; strictly increasing, resets when the worker restarts. */
  seq: number
  /** Epoch milliseconds at publish time (overlay gate rejects events older than 2 s). */
  emittedAt: number
  actor?: ComputerLocalActor
  point?: ComputerLocalPoint
  click?: ComputerLocalClick
  windowPoint?: ComputerLocalOffset
  target?: ComputerLocalWindowTarget
  /** Element action kind only (`press` or `set_text`); never input text. */
  input?: 'press' | 'set_text'
  outcome?: 'changed' | 'unchanged' | 'ok' | 'error' | 'stopped'
  /** Machine-readable stop reason for `kind:"stop"` events. */
  stopReason?: string
}

export interface ComputerLocalActionReadyEvent {
  v: typeof COMPUTER_LOCAL_ACTION_EVENT_VERSION
  seq: number
}
