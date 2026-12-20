// [INPUT]: Raw screenshot dimensions, requested long-edge/quality, and encoded byte payload size.
// [OUTPUT]: Pure dimension fitting, visual token estimates, and screenshot size limit checks.
// [POS]: Shared worker-side screenshot limit math reused by drivers/native encoders.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { COMPUTER_TOOL_LIMITS } from '@shared/computer-policy'

export const computeFittedScreenshotSize = (params: {
  width: number
  height: number
  maxLongEdge?: number
  maxPixels?: number
}): { width: number; height: number } => {
  const width = Math.max(1, Math.round(params.width))
  const height = Math.max(1, Math.round(params.height))
  const maxLongEdge = Math.max(320, Math.min(
    COMPUTER_TOOL_LIMITS.maxScreenshotLongEdge,
    Math.round(params.maxLongEdge ?? COMPUTER_TOOL_LIMITS.defaultScreenshotLongEdge),
  ))
  const maxPixels = Math.max(1, Math.round(params.maxPixels ?? COMPUTER_TOOL_LIMITS.maxScreenshotPixels))
  let scale = Math.min(1, maxLongEdge / Math.max(width, height))
  let nextWidth = Math.max(1, Math.floor(width * scale))
  let nextHeight = Math.max(1, Math.floor(height * scale))
  if (nextWidth * nextHeight > maxPixels) {
    const scaleDown = Math.sqrt(maxPixels / (nextWidth * nextHeight))
    nextWidth = Math.max(1, Math.floor(nextWidth * scaleDown))
    nextHeight = Math.max(1, Math.floor(nextHeight * scaleDown))
    while (nextWidth * nextHeight > maxPixels && (nextWidth > 1 || nextHeight > 1)) {
      if (nextWidth >= nextHeight && nextWidth > 1) {
        nextWidth -= 1
      } else if (nextHeight > 1) {
        nextHeight -= 1
      }
    }
  }
  return { width: nextWidth, height: nextHeight }
}

export const estimateScreenshotTokens = (width: number, height: number) => (
  Math.ceil((Math.max(1, width) * Math.max(1, height)) / 750)
)

export const isScreenshotWithinByteLimit = (byteLength: number) => (
  byteLength > 0 && byteLength <= COMPUTER_TOOL_LIMITS.maxScreenshotBytes
)

export const isScreenshotBase64WithinLimit = (base64: string) => (
  Buffer.byteLength(base64, 'utf8') <= COMPUTER_TOOL_LIMITS.maxScreenshotBase64Bytes
)

export const buildScreenshotMeta = (params: {
  imageWidth: number
  imageHeight: number
  logicalWidth: number
  logicalHeight: number
  scaleFactor: number
  displayId: string
  format: string
  quality: number
  capturedAt: string
}) => ({
  imageWidth: params.imageWidth,
  imageHeight: params.imageHeight,
  logicalWidth: params.logicalWidth,
  logicalHeight: params.logicalHeight,
  scaleFactor: params.scaleFactor,
  displayId: params.displayId,
  coordinateSpace: 'logical' as const,
  format: params.format,
  quality: params.quality,
  capturedAt: params.capturedAt,
})
