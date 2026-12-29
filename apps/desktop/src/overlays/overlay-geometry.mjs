// [INPUT]: Electron-style Display rectangles (DIP), main-window bounds, cursor point, zoom, and overlay mode.
// [OUTPUT]: Pure notch-aware top island and left-edge dock bounds clamped to the target display work area, plus display selection helpers.
// [POS]: Electron-free geometry policy shared by the dynamic island and left agent dock controllers; covered by node:test.
// [PROTOCOL]: Keep CSS base sizes in renderer/*.css aligned with the constants here; update tests when geometry changes.

export const OVERLAY_ZOOM_MIN = 0.85
export const OVERLAY_ZOOM_MAX = 1.25

export const ISLAND_COMPACT_WIDTH = 236
export const ISLAND_COMPACT_HEIGHT = 34
export const ISLAND_EXPANDED_WIDTH = 420
export const ISLAND_EXPANDED_MAX_HEIGHT = 420
export const ISLAND_HEADER_HEIGHT = 76
export const ISLAND_FOOTER_HEIGHT = 32
export const ISLAND_ROW_HEIGHT = 50
export const ISLAND_MORE_ROW_HEIGHT = 24
export const ISLAND_EMPTY_ROW_HEIGHT = 64
export const ISLAND_MAX_VISIBLE_ROWS = 6
export const ISLAND_EDGE_GAP = 6

export const DOCK_COLLAPSED_WIDTH = 18
export const DOCK_COLLAPSED_HEIGHT = 184
export const DOCK_EXPANDED_WIDTH = 304
export const DOCK_EXPANDED_MAX_HEIGHT = 560
export const DOCK_HEADER_HEIGHT = 48
export const DOCK_FOOTER_HEIGHT = 32
export const DOCK_ROW_HEIGHT = 48
export const DOCK_MORE_ROW_HEIGHT = 24
export const DOCK_EMPTY_ROW_HEIGHT = 64
export const DOCK_MAX_VISIBLE_ROWS = 8
export const DOCK_EDGE_GAP = 6

const MACBOOK_NOTCH_REFERENCES = Object.freeze([
  { width: 1512, height: 982, notchWidth: 185, notchHeight: 32 },
  { width: 1728, height: 1117, notchWidth: 185, notchHeight: 32 },
  { width: 1470, height: 956, notchWidth: 185, notchHeight: 32 },
  { width: 1710, height: 1107, notchWidth: 185, notchHeight: 32 },
  { width: 2560, height: 1664, notchWidth: 185, notchHeight: 32 },
  { width: 3024, height: 1964, notchWidth: 185, notchHeight: 32 },
  { width: 3456, height: 2234, notchWidth: 185, notchHeight: 32 },
])
const MACBOOK_NOTCH_ASPECT_TOLERANCE = 0.01

export const clamp = (value, min, max) => {
  if (!Number.isFinite(value)) return min
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

export const clamp01 = (value) => clamp(value, 0, 1)

export const normalizeZoom = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 1
  return clamp(numeric, OVERLAY_ZOOM_MIN, OVERLAY_ZOOM_MAX)
}

export const normalizeOffset = (value) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0.5
  return clamp01(numeric)
}

export const rectsEqual = (left, right) => Boolean(
  left && right
  && left.x === right.x
  && left.y === right.y
  && left.width === right.width
  && left.height === right.height
)

export const isPointInRect = (point, rect) => Boolean(
  point && rect
  && Number.isFinite(point.x) && Number.isFinite(point.y)
  && point.x >= rect.x && point.x < rect.x + rect.width
  && point.y >= rect.y && point.y < rect.y + rect.height
)

export const intersectionArea = (left, right) => {
  if (!left || !right) return 0
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x))
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))
  return width * height
}

/**
 * Electron does not expose a notch rectangle directly. Use an explicit
 * display.notch override when present; otherwise only infer a notch for an
 * internal MacBook display whose logical aspect ratio matches a known family.
 * External displays and unknown aspect ratios are treated as notch-free.
 */
export const detectNotch = (display) => {
  if (!display || display.notch === false) return null
  if (display.notch && typeof display.notch === 'object') {
    const width = Number(display.notch.width)
    const height = Number(display.notch.height)
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      return Object.freeze({ width: Math.round(width), height: Math.round(height) })
    }
  }
  if (display.internal !== true) return null
  const bounds = display.bounds
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) return null
  const aspect = bounds.width / bounds.height
  const reference = MACBOOK_NOTCH_REFERENCES.find((candidate) => (
    Math.abs(aspect - candidate.width / candidate.height) <= MACBOOK_NOTCH_ASPECT_TOLERANCE
  ))
  if (!reference) return null
  const scale = bounds.width / reference.width
  return Object.freeze({
    width: Math.max(16, Math.round(reference.notchWidth * scale)),
    height: Math.max(24, Math.round(reference.notchHeight * scale)),
  })
}

const validDisplay = (display) => Boolean(
  display
  && display.bounds
  && display.workArea
  && Number.isFinite(display.bounds.x)
  && Number.isFinite(display.bounds.y)
  && display.bounds.width > 0
  && display.bounds.height > 0
  && Number.isFinite(display.workArea.x)
  && Number.isFinite(display.workArea.y)
  && display.workArea.width > 0
  && display.workArea.height > 0,
)

/**
 * Resolve which display(s) an overlay should attach to. An explicit connected
 * displayId wins; otherwise policy decides. Missing/removed displays fall back
 * to the primary display so overlays never stay on a disconnected screen.
 */
export const resolveTargetDisplays = ({
  displays,
  primaryDisplay,
  mainWindowBounds = null,
  cursorPoint = null,
  policy = 'main-window',
  displayId = null,
  allowAll = false,
} = {}) => {
  const list = Array.isArray(displays) ? displays.filter(validDisplay) : []
  if (list.length === 0) return []
  const primary = (primaryDisplay && list.find((display) => display.id === primaryDisplay.id)) || list[0]
  if (displayId !== null && displayId !== undefined) {
    const explicit = list.find((display) => display.id === displayId)
    if (explicit) return [explicit]
  }
  if (policy === 'all' && allowAll) return list.slice()
  if (policy === 'primary') return [primary]
  if (policy === 'cursor') {
    const underCursor = cursorPoint ? list.find((display) => isPointInRect(cursorPoint, display.bounds)) : null
    return [underCursor || primary]
  }
  if (policy === 'main-window' && mainWindowBounds) {
    let best = null
    let bestArea = 0
    for (const display of list) {
      const area = intersectionArea(mainWindowBounds, display.bounds)
      if (area > bestArea) {
        best = display
        bestArea = area
      }
    }
    if (best) return [best]
  }
  return [primary]
}

const safeRect = (rect) => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.max(1, Math.round(rect.width)),
  height: Math.max(1, Math.round(rect.height)),
})

/**
 * Top island layout. Default topEdge='work-area' sits below the macOS menu
 * bar and therefore below any notch. topEdge='screen' opts into the screen
 * top edge but still pushes the pill below a detected notch.
 */
export const computeIslandLayout = ({
  display,
  expanded = false,
  botCount = 0,
  zoom = 1,
  topEdge = 'work-area',
} = {}) => {
  if (!validDisplay(display)) throw new Error('invalid display for island layout')
  const area = display.workArea
  const bounds = display.bounds
  const z = normalizeZoom(zoom)
  const gap = ISLAND_EDGE_GAP
  const notch = detectNotch(display)
  const count = Math.max(0, Math.floor(Number(botCount) || 0))
  const edge = topEdge === 'screen' ? 'screen' : 'work-area'

  let topMin = (edge === 'screen' ? bounds.y : Math.max(area.y, bounds.y)) + gap
  if (notch) topMin = Math.max(topMin, bounds.y + notch.height + gap)
  const availableHeight = Math.max(1, area.y + area.height - gap - topMin)
  const maxWidth = Math.max(1, area.width - gap * 2)

  const compactWidth = Math.min(Math.max(1, Math.round(ISLAND_COMPACT_WIDTH * z)), maxWidth)
  const compactHeight = Math.min(Math.max(1, Math.round(ISLAND_COMPACT_HEIGHT * z)), availableHeight)

  const visibleRows = Math.min(count, ISLAND_MAX_VISIBLE_ROWS)
  const contentHeight = count > 0
    ? visibleRows * ISLAND_ROW_HEIGHT + (count > ISLAND_MAX_VISIBLE_ROWS ? ISLAND_MORE_ROW_HEIGHT : 0)
    : ISLAND_EMPTY_ROW_HEIGHT
  const desiredExpandedHeight = Math.round((ISLAND_HEADER_HEIGHT + ISLAND_FOOTER_HEIGHT + contentHeight) * z)
  const expandedWidth = Math.min(Math.max(1, Math.round(ISLAND_EXPANDED_WIDTH * z)), maxWidth)
  const expandedHeight = Math.min(
    Math.max(1, desiredExpandedHeight),
    Math.max(1, Math.round(ISLAND_EXPANDED_MAX_HEIGHT * z)),
    availableHeight,
  )

  const xFor = (width) => clamp(
    Math.round(area.x + (area.width - width) / 2),
    area.x,
    Math.max(area.x, area.x + area.width - width),
  )
  const compactBounds = safeRect({ x: xFor(compactWidth), y: topMin, width: compactWidth, height: compactHeight })
  const expandedBounds = safeRect({ x: xFor(expandedWidth), y: topMin, width: expandedWidth, height: expandedHeight })

  return Object.freeze({
    mode: expanded ? 'expanded' : 'collapsed',
    bounds: expanded ? expandedBounds : compactBounds,
    compactBounds,
    expandedBounds,
    zoom: z,
    displayId: display.id,
    notch,
    topEdge: edge,
  })
}

/**
 * Left-edge dock layout. Collapsed is a narrow rail flush with workArea.x;
 * expanded is a panel flush with the same edge. Both stay inside workArea,
 * including displays with negative coordinates or a left-side macOS Dock.
 */
export const computeDockLayout = ({
  display,
  expanded = false,
  botCount = 0,
  zoom = 1,
  offset = 0.5,
} = {}) => {
  if (!validDisplay(display)) throw new Error('invalid display for dock layout')
  const area = display.workArea
  const z = normalizeZoom(zoom)
  const off = normalizeOffset(offset)
  const gap = DOCK_EDGE_GAP
  const count = Math.max(0, Math.floor(Number(botCount) || 0))
  const maxWidth = Math.max(1, area.width)
  const maxHeight = Math.max(1, area.height - gap * 2)

  const collapsedWidth = Math.min(Math.max(1, Math.round(DOCK_COLLAPSED_WIDTH * z)), maxWidth)
  const collapsedHeight = Math.min(Math.max(1, Math.round(DOCK_COLLAPSED_HEIGHT * z)), maxHeight)

  const visibleRows = Math.min(count, DOCK_MAX_VISIBLE_ROWS)
  const contentHeight = count > 0
    ? visibleRows * DOCK_ROW_HEIGHT + (count > DOCK_MAX_VISIBLE_ROWS ? DOCK_MORE_ROW_HEIGHT : 0)
    : DOCK_EMPTY_ROW_HEIGHT
  const desiredExpandedHeight = Math.round((DOCK_HEADER_HEIGHT + DOCK_FOOTER_HEIGHT + contentHeight) * z)
  const expandedWidth = Math.min(Math.max(1, Math.round(DOCK_EXPANDED_WIDTH * z)), maxWidth)
  const expandedHeight = Math.min(
    Math.max(1, desiredExpandedHeight),
    Math.max(1, Math.round(DOCK_EXPANDED_MAX_HEIGHT * z)),
    maxHeight,
  )

  const yFor = (height) => clamp(
    Math.round(area.y + (area.height - height) * off),
    area.y,
    Math.max(area.y, area.y + area.height - height),
  )
  const collapsedBounds = safeRect({ x: area.x, y: yFor(collapsedHeight), width: collapsedWidth, height: collapsedHeight })
  const expandedBounds = safeRect({ x: area.x, y: yFor(expandedHeight), width: expandedWidth, height: expandedHeight })

  return Object.freeze({
    mode: expanded ? 'expanded' : 'collapsed',
    bounds: expanded ? expandedBounds : collapsedBounds,
    collapsedBounds,
    expandedBounds,
    zoom: z,
    displayId: display.id,
    edge: 'left',
    offset: off,
  })
}
