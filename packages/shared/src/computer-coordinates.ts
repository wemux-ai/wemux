// [INPUT]: Raw Computer display capabilities, requested points/regions, and coordinate space.
// [OUTPUT]: Normalized display layouts plus logical/normalized coordinate conversion and bounds validation.
// [POS]: Shared pure coordinate math for Computer tools (logical points, DPI/Retina, multi-display origins).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerDisplayInfo, ComputerDisplayLayout } from './types/computer'

export type ComputerCoordinateErrorCode =
  | 'invalid_arguments'
  | 'invalid_coordinates'
  | 'display_not_found'

export type ComputerCoordinateResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ComputerCoordinateErrorCode; message: string }

const isFiniteNumber = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value)
)

const normalizeScale = (scale: number | undefined) => (
  isFiniteNumber(scale) && scale > 0 ? scale : 1
)

/**
 * Build a predictable logical layout from host-reported displays.
 * The primary display is anchored at (0, 0); secondary displays are placed left-to-right
 * (non-primary displays are laid out to the right of the primary display in report order).
 * Host drivers may override this in future with actual OS origins; tools always consume
 * this shared layout.
 */
export const buildComputerDisplayLayouts = (
  displays: ReadonlyArray<ComputerDisplayInfo>,
): ComputerDisplayLayout[] => {
  const safe = displays.filter((display) => (
    display
    && typeof display.id === 'string'
    && display.id.trim().length > 0
    && isFiniteNumber(display.width)
    && display.width > 0
    && isFiniteNumber(display.height)
    && display.height > 0
  ))
  if (safe.length === 0) {
    return []
  }
  const primary = safe.find((display) => display.primary) ?? safe[0]
  const ordered = [primary, ...safe.filter((display) => display.id !== primary.id)]
  const layouts: ComputerDisplayLayout[] = []
  let originX = 0
  for (const display of ordered) {
    const scaleFactor = normalizeScale(display.scale)
    const logicalWidth = Math.max(1, Math.round(display.width / scaleFactor))
    const logicalHeight = Math.max(1, Math.round(display.height / scaleFactor))
    layouts.push({
      displayId: display.id,
      primary: display.id === primary.id,
      origin: { x: display.id === primary.id ? 0 : originX, y: 0 },
      logicalWidth,
      logicalHeight,
      pixelWidth: Math.max(1, Math.round(display.width)),
      pixelHeight: Math.max(1, Math.round(display.height)),
      scaleFactor,
    })
    originX += logicalWidth
  }
  return layouts
}

export const resolvePrimaryDisplay = (
  displays: ReadonlyArray<ComputerDisplayLayout>,
): ComputerDisplayLayout | undefined => (
  displays.find((display) => display.primary) ?? displays[0]
)

export const resolveDisplayById = (
  displays: ReadonlyArray<ComputerDisplayLayout>,
  displayId?: string,
): ComputerDisplayLayout | undefined => (
  displayId
    ? displays.find((display) => display.displayId === displayId)
    : resolvePrimaryDisplay(displays)
)

export const isPointInsideDisplay = (
  display: ComputerDisplayLayout,
  x: number,
  y: number,
) => (
  x >= display.origin.x
  && x < display.origin.x + display.logicalWidth
  && y >= display.origin.y
  && y < display.origin.y + display.logicalHeight
)

export const findDisplayForLogicalPoint = (
  displays: ReadonlyArray<ComputerDisplayLayout>,
  x: number,
  y: number,
) => displays.find((display) => isPointInsideDisplay(display, x, y))

export const toLogicalPoint = (params: {
  x: unknown
  y: unknown
  coordinateSpace?: 'logical' | 'normalized'
  displayId?: string
  displays: ReadonlyArray<ComputerDisplayLayout>
}): ComputerCoordinateResult<{ x: number; y: number; displayId?: string; coordinateSpace: 'logical' }> => {
  const { displays } = params
  if (!isFiniteNumber(params.x) || !isFiniteNumber(params.y)) {
    return { ok: false, code: 'invalid_arguments', message: '坐标必须是有限数值。' }
  }
  if (displays.length === 0) {
    return { ok: false, code: 'display_not_found', message: '当前电脑没有可用显示器。' }
  }
  const space = params.coordinateSpace ?? 'logical'
  if (space === 'normalized') {
    const display = resolveDisplayById(displays, params.displayId)
    if (!display) {
      return { ok: false, code: 'display_not_found', message: '目标显示器不存在。' }
    }
    if (params.x < 0 || params.x > 1 || params.y < 0 || params.y > 1) {
      return { ok: false, code: 'invalid_coordinates', message: '归一化坐标必须位于 [0, 1] 范围内。' }
    }
    return {
      ok: true,
      value: {
        x: display.origin.x + params.x * display.logicalWidth,
        y: display.origin.y + params.y * display.logicalHeight,
        displayId: display.displayId,
        coordinateSpace: 'logical',
      },
    }
  }

  if (params.displayId) {
    const display = resolveDisplayById(displays, params.displayId)
    if (!display) {
      return { ok: false, code: 'display_not_found', message: '目标显示器不存在。' }
    }
    if (!isPointInsideDisplay(display, params.x, params.y)) {
      return { ok: false, code: 'invalid_coordinates', message: '坐标不在目标显示器范围内。' }
    }
    return {
      ok: true,
      value: {
        x: params.x,
        y: params.y,
        displayId: display.displayId,
        coordinateSpace: 'logical',
      },
    }
  }

  const hit = findDisplayForLogicalPoint(displays, params.x, params.y)
  if (!hit) {
    return { ok: false, code: 'invalid_coordinates', message: '坐标不在任何显示器的逻辑范围内。' }
  }
  return {
    ok: true,
    value: {
      x: params.x,
      y: params.y,
      displayId: hit.displayId,
      coordinateSpace: 'logical',
    },
  }
}

export const toNormalizedPoint = (params: {
  x: number
  y: number
  displayId?: string
  displays: ReadonlyArray<ComputerDisplayLayout>
}): ComputerCoordinateResult<{ x: number; y: number; displayId: string }> => {
  if (!isFiniteNumber(params.x) || !isFiniteNumber(params.y)) {
    return { ok: false, code: 'invalid_arguments', message: '坐标必须是有限数值。' }
  }
  const display = resolveDisplayById(params.displays, params.displayId)
  if (!display) {
    return { ok: false, code: 'display_not_found', message: '目标显示器不存在。' }
  }
  if (!isPointInsideDisplay(display, params.x, params.y)) {
    return { ok: false, code: 'invalid_coordinates', message: '坐标不在目标显示器范围内。' }
  }
  return {
    ok: true,
    value: {
      x: (params.x - display.origin.x) / display.logicalWidth,
      y: (params.y - display.origin.y) / display.logicalHeight,
      displayId: display.displayId,
    },
  }
}

/**
 * Map screenshot pixel coordinates back to logical screen coordinates.
 * `screenshot` is the image size returned by the worker; `display` is the logical display layout.
 */
export const mapScreenshotPixelToLogical = (params: {
  imageX: number
  imageY: number
  imageWidth: number
  imageHeight: number
  display: ComputerDisplayLayout
}): ComputerCoordinateResult<{ x: number; y: number; displayId: string }> => {
  const { imageX, imageY, imageWidth, imageHeight, display } = params
  if (
    !isFiniteNumber(imageX)
    || !isFiniteNumber(imageY)
    || !isFiniteNumber(imageWidth)
    || !isFiniteNumber(imageHeight)
    || imageWidth <= 0
    || imageHeight <= 0
  ) {
    return { ok: false, code: 'invalid_arguments', message: '截图尺寸或坐标无效。' }
  }
  return {
    ok: true,
    value: {
      x: display.origin.x + imageX * (display.logicalWidth / imageWidth),
      y: display.origin.y + imageY * (display.logicalHeight / imageHeight),
      displayId: display.displayId,
    },
  }
}

export const clampScreenshotRegion = (params: {
  x: number
  y: number
  width: number
  height: number
  display: ComputerDisplayLayout
}): ComputerCoordinateResult<{ x: number; y: number; width: number; height: number }> => {
  const { x, y, width, height, display } = params
  if (
    !isFiniteNumber(x)
    || !isFiniteNumber(y)
    || !isFiniteNumber(width)
    || !isFiniteNumber(height)
    || width <= 0
    || height <= 0
  ) {
    return { ok: false, code: 'invalid_arguments', message: '截图区域无效。' }
  }
  const localX = Math.max(0, Math.min(display.logicalWidth, x - display.origin.x))
  const localY = Math.max(0, Math.min(display.logicalHeight, y - display.origin.y))
  const right = Math.max(localX, Math.min(display.logicalWidth, x + width - display.origin.x))
  const bottom = Math.max(localY, Math.min(display.logicalHeight, y + height - display.origin.y))
  if (right <= localX || bottom <= localY) {
    return { ok: false, code: 'invalid_coordinates', message: '截图区域不在目标显示器范围内。' }
  }
  return {
    ok: true,
    value: {
      x: display.origin.x + localX,
      y: display.origin.y + localY,
      width: right - localX,
      height: bottom - localY,
    },
  }
}
