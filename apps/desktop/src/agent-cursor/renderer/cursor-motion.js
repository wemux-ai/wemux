// [INPUT]: Shown/target display-local DIP positions and elapsed frame time.
// [OUTPUT]: Frame-rate independent short glide; distant jumps snap so the arrow never implies travel that did not happen.
// [POS]: Shared renderer motion helper (browser global + Node require for offline tests).
// [PROTOCOL]: Keep this pure and dependency-free.

(function attach(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory()
  } else {
    root.WemuxCursorMotion = factory()
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildCursorMotion() {
  const TIME_CONSTANT_MS = 42
  const MAX_STEP_MS = 48
  const SNAP_DISTANCE_PX = 160
  const ARRIVE_EPSILON_PX = 0.25

  function advanceCursor(current, target, dtMs, options) {
    if (!target) return current ? { x: current.x, y: current.y } : null
    if (!current) return { x: target.x, y: target.y }
    const distance = Math.hypot(target.x - current.x, target.y - current.y)
    if (distance <= ARRIVE_EPSILON_PX) return { x: target.x, y: target.y }
    const dt = Number.isFinite(dtMs) ? Math.max(0, Math.min(dtMs, MAX_STEP_MS)) : 0
    if (dt === 0) return { x: current.x, y: current.y }
    const snapDistance = options && Number.isFinite(options.snapDistancePx) ? options.snapDistancePx : SNAP_DISTANCE_PX
    if (distance >= snapDistance) return { x: target.x, y: target.y }
    const alpha = 1 - Math.exp(-dt / TIME_CONSTANT_MS)
    const x = current.x + (target.x - current.x) * alpha
    const y = current.y + (target.y - current.y) * alpha
    if (Math.hypot(target.x - x, target.y - y) <= ARRIVE_EPSILON_PX) return { x: target.x, y: target.y }
    return { x, y }
  }

  function estimateLabelWidth(label) {
    const text = typeof label === 'string' && label ? label : 'Wemux'
    return Math.min(150, 16 + text.length * 6.6)
  }

  function flipLabelForPoint(point, viewport, label) {
    const width = Number.isFinite(viewport && viewport.width) ? viewport.width : 0
    const height = Number.isFinite(viewport && viewport.height) ? viewport.height : 0
    const labelWidth = estimateLabelWidth(label)
    const flipX = width > 0 && point.x + 19 + labelWidth + 6 > width
    const flipY = height > 0 && point.y + 23 + 22 + 6 > height
    return { flipX, flipY }
  }

  return Object.freeze({
    TIME_CONSTANT_MS,
    MAX_STEP_MS,
    SNAP_DISTANCE_PX,
    ARRIVE_EPSILON_PX,
    advanceCursor,
    estimateLabelWidth,
    flipLabelForPoint,
  })
})
