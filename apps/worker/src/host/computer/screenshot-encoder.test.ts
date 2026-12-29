import assert from 'node:assert/strict'
import test from 'node:test'

import { COMPUTER_TOOL_LIMITS } from '@shared/computer-policy'
import {
  buildScreenshotMeta,
  computeFittedScreenshotSize,
  estimateScreenshotTokens,
  isScreenshotBase64WithinLimit,
  isScreenshotWithinByteLimit,
} from './screenshot-encoder'

test('computeFittedScreenshotSize enforces long-edge and pixel caps while preserving aspect ratio', () => {
  assert.deepEqual(computeFittedScreenshotSize({ width: 3840, height: 2160, maxLongEdge: 1280 }), {
    width: 1280,
    height: 720,
  })
  const retina = computeFittedScreenshotSize({ width: 3024, height: 1964, maxLongEdge: 1920 })
  assert.ok(Math.max(retina.width, retina.height) <= 1920)
  assert.ok(retina.width * retina.height <= COMPUTER_TOOL_LIMITS.maxScreenshotPixels)

  const tiny = computeFittedScreenshotSize({ width: 320, height: 200, maxLongEdge: 1280 })
  assert.deepEqual(tiny, { width: 320, height: 200 })

  const clamped = computeFittedScreenshotSize({ width: 100, height: 100, maxLongEdge: 10 })
  assert.deepEqual(clamped, { width: 100, height: 100 })
})

test('screenshot token estimate and byte/base64 limits match design budgets', () => {
  assert.equal(estimateScreenshotTokens(1280, 720), Math.ceil((1280 * 720) / 750))
  assert.equal(isScreenshotWithinByteLimit(COMPUTER_TOOL_LIMITS.maxScreenshotBytes), true)
  assert.equal(isScreenshotWithinByteLimit(COMPUTER_TOOL_LIMITS.maxScreenshotBytes + 1), false)
  assert.equal(isScreenshotWithinByteLimit(0), false)
  assert.equal(isScreenshotBase64WithinLimit('a'.repeat(1024 * 1024)), true)
  assert.equal(isScreenshotBase64WithinLimit('a'.repeat(1024 * 1024 + 1)), false)
})

test('buildScreenshotMeta returns logical mapping metadata', () => {
  const meta = buildScreenshotMeta({
    imageWidth: 1280,
    imageHeight: 720,
    logicalWidth: 1512,
    logicalHeight: 982,
    scaleFactor: 2,
    displayId: 'main',
    format: 'jpeg',
    quality: 75,
    capturedAt: '2026-12-18T00:00:00.000Z',
  })
  assert.equal(meta.coordinateSpace, 'logical')
  assert.equal(meta.displayId, 'main')
  assert.equal(meta.scaleFactor, 2)
})
