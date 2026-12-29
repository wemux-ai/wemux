// [INPUT]: Worker-side Computer actions and stop events projected for the local desktop cursor overlay.
// [OUTPUT]: Text-free, image-free local action event contract plus its transport constants.
// [POS]: Cross-surface contract between worker (producer) and desktop overlay (consumer).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerRect } from './computer-window'

export const COMPUTER_LOCAL_ACTION_EVENT_VERSION = 1 as const

/**
 * Transport (worker-owned): loopback SSE `GET /api/host/action-events` on the local worker port.
 * Every message is `event: computer.action` with one JSON `ComputerLocalActionEvent` as data.
 * On connect the stream first sends `event: ready` with `{ version, seq }` and never replays old clicks.
 */
export const COMPUTER_LOCAL_ACTION_EVENTS_PATH = '/api/host/action-events'
export const COMPUTER_LOCAL_ACTION_EVENT_NAME = 'computer.action'
export const COMPUTER_LOCAL_ACTION_READY_EVENT_NAME = 'ready'

/**
 * Coordinate basis for `point`: macOS global logical points, origin at the top-left of the primary
 * display, y grows downward. Points (not pixels), identical to CGWindow bounds, AX position/size and
 * NSScreen DIP coordinates. `windowPoint` is relative to the target window's top-left corner.
 */
export type ComputerLocalCoordinateSpace = 'desktop-logical'

export type ComputerLocalActionEventKind =
  | 'cursor'
  | 'click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'action_end'
  | 'control_lost'
  | 'released'

export interface ComputerLocalPoint {
  x: number
  y: number
}

export interface ComputerLocalWindowTarget {
  windowId: string
  bounds: ComputerRect
  displayId?: string
}

/**
 * Local action event v1. Display-only: never an input command, never contains typed text,
 * accessibility values/titles, clipboard data or images.
 *
 * Stop semantics:
 * - `action_end` hides the cursor state for that action.
 * - `control_lost` (with `stopReason`) and `released` immediately hide the overlay cursor and drop any
 *   cached cursor/ripple for the action; no further input events follow until a new authorized action.
 * - Stop triggers: human takeover, lease expiry/replacement/release, approval revoke/reject,
 *   emergency/local stop, unpair, worker shutdown, or a target window change/permission loss.
 */
export interface ComputerLocalActionEvent {
  version: typeof COMPUTER_LOCAL_ACTION_EVENT_VERSION
  /** Monotonic per worker process; resets when the worker restarts. */
  seq: number
  at: string
  computerId: string
  kind: ComputerLocalActionEventKind
  /** Call-scoped session: workspaceSessionId when present, otherwise requestId. */
  sessionId?: string
  workspaceId?: string
  workspaceSessionId?: string
  requestId?: string
  actionId?: string
  coordinateSpace?: ComputerLocalCoordinateSpace
  point?: ComputerLocalPoint
  windowPoint?: ComputerLocalPoint
  target?: ComputerLocalWindowTarget
  displayId?: string
  input?: string
  outcome?: 'changed' | 'unchanged' | 'ok' | 'error' | 'stopped'
  /** Machine-readable stop reason for control_lost/released events. */
  stopReason?: string
  /** Character count for `type` events; the typed text itself is never included. */
  chars?: number
}

export interface ComputerLocalActionReadyEvent {
  version: typeof COMPUTER_LOCAL_ACTION_EVENT_VERSION
  seq: number
}
