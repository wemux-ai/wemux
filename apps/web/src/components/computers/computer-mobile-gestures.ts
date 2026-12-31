// [INPUT]: Mobile touch gesture deltas, pointer counts, and arrow direction names.
// [OUTPUT]: Pure mappings for arrow keys, two-finger scroll deltas, pointer centroid handling, and tap/drag release decisions.
// [POS]: Testable gesture policy for ComputerConsoleMobileControls; no DOM or React side effects.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type MobileArrowDirection = 'up' | 'down' | 'left' | 'right'

export interface MobileArrowKey {
  code: string
  key: string
}

export const MOBILE_ARROW_KEYS: Record<MobileArrowDirection, MobileArrowKey> = {
  up: { code: 'ArrowUp', key: 'ArrowUp' },
  down: { code: 'ArrowDown', key: 'ArrowDown' },
  left: { code: 'ArrowLeft', key: 'ArrowLeft' },
  right: { code: 'ArrowRight', key: 'ArrowRight' },
}

export const MOBILE_TWO_FINGER_SCROLL_SCALE = 1.5
const MAX_GESTURE_WHEEL_DELTA = 10_000

const clampWheel = (value: number) => {
  if (!Number.isFinite(value)) {
    return 0
  }
  const clamped = Math.max(-MAX_GESTURE_WHEEL_DELTA, Math.min(MAX_GESTURE_WHEEL_DELTA, value))
  return clamped === 0 ? 0 : clamped
}

/**
 * Two-finger swipe maps to wheel deltas using the same sign convention as the
 * on-screen scroll buttons: dragging fingers up scrolls up (positive deltaY).
 */
export const mapTwoFingerScrollDelta = (
  fingerDeltaX: number,
  fingerDeltaY: number,
  scale = MOBILE_TWO_FINGER_SCROLL_SCALE,
): { deltaX: number; deltaY: number } => ({
  deltaX: clampWheel(-(Number.isFinite(fingerDeltaX) ? fingerDeltaX : 0) * scale),
  deltaY: clampWheel(-(Number.isFinite(fingerDeltaY) ? fingerDeltaY : 0) * scale),
})

export const averagePointerPosition = (
  points: Array<{ x: number; y: number }>,
): { x: number; y: number } | null => {
  if (points.length === 0) {
    return null
  }
  let sumX = 0
  let sumY = 0
  for (const point of points) {
    sumX += point.x
    sumY += point.y
  }
  return { x: sumX / points.length, y: sumY / points.length }
}

export const resolveTrackpadPointerEnd = (params: {
  allowClick: boolean
  moved: boolean
  dragMode: boolean
}): { click: boolean; releaseDrag: boolean } => ({
  click: params.allowClick && !params.moved && !params.dragMode,
  releaseDrag: params.dragMode,
})
