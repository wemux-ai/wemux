// [INPUT]: Electron display descriptors, live window bounds (logical points), screenshot pixel sizes and points.
// [OUTPUT]: Normalized DIP display geometry and screenshot-pixel -> global logical -> display-local DIP mapping.
// [POS]: Pure coordinate math for the Mac agent cursor overlay; no Electron, network or filesystem access.
// [PROTOCOL]: Update this header when coordinate rules change.

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

const readBounds = (value) => {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (![x, y, width, height].every(isFiniteNumber) || width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** Normalize Electron `screen.getAllDisplays()` output into the minimal DIP geometry we use. */
export const normalizeDisplay = (raw) => {
  if (!isRecord(raw) || !isFiniteNumber(raw.id)) return null
  const bounds = readBounds(raw.bounds)
  if (!bounds) return null
  const scaleFactor = isFiniteNumber(raw.scaleFactor) && raw.scaleFactor > 0 ? raw.scaleFactor : 1
  return { id: raw.id, bounds, scaleFactor }
}

export const normalizeDisplays = (rawDisplays) => {
  if (!Array.isArray(rawDisplays)) return []
  const seen = new Set()
  const displays = []
  for (const raw of rawDisplays) {
    const display = normalizeDisplay(raw)
    if (!display || seen.has(display.id)) continue
    seen.add(display.id)
    displays.push(display)
  }
  return displays
}

export const containsPoint = (bounds, x, y) => (
  x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height
)

export const sameRectangle = (left, right) => (
  Boolean(left && right)
  && left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height
)

export const findDisplay = (displays, x, y) => displays.find((display) => containsPoint(display.bounds, x, y)) ?? null

export const findDisplayById = (displays, id) => displays.find((display) => display.id === id) ?? null

/**
 * Map a point measured in pixels of a window screenshot to global logical points (DIP).
 * The ratio uses the window's live logical bounds divided by the screenshot pixel dimensions,
 * so Retina 2x captures, downscaled screenshots and fractional scales map without hardcoding 2.
 */
export const mapWindowScreenshotPoint = ({ x, y, screenshotWidth, screenshotHeight, windowBounds }) => {
  if (![x, y, screenshotWidth, screenshotHeight].every(isFiniteNumber)) return null
  if (screenshotWidth <= 0 || screenshotHeight <= 0) return null
  if (x < 0 || y < 0 || x > screenshotWidth || y > screenshotHeight) return null
  const bounds = readBounds(windowBounds)
  if (!bounds) return null
  return {
    x: bounds.x + (x * bounds.width) / screenshotWidth,
    y: bounds.y + (y * bounds.height) / screenshotHeight,
  }
}

/** Convert a global logical point to coordinates inside one display's overlay window. */
export const toDisplayLocal = (globalPoint, display) => {
  if (!isRecord(globalPoint) || !isFiniteNumber(globalPoint.x) || !isFiniteNumber(globalPoint.y)) return null
  if (!containsPoint(display.bounds, globalPoint.x, globalPoint.y)) return null
  return { x: globalPoint.x - display.bounds.x, y: globalPoint.y - display.bounds.y }
}

/**
 * Resolve a validated screenshot-space point with explicit bounds into global logical space and
 * the display that owns it. Window bounds may have negative x/y (screen left of or above primary).
 */
export const resolveWindowScreenshotPoint = ({ point, windowBounds, displays }) => {
  const global = mapWindowScreenshotPoint({
    x: point.x,
    y: point.y,
    screenshotWidth: point.screenshotWidth,
    screenshotHeight: point.screenshotHeight,
    windowBounds,
  })
  if (!global) return null
  const display = findDisplay(displays, global.x, global.y)
  if (!display) return null
  return { global, display, local: toDisplayLocal(global, display) }
}
