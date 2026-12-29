import assert from 'node:assert/strict'
import test from 'node:test'

import {
  containsPoint,
  findDisplay,
  mapWindowScreenshotPoint,
  normalizeDisplays,
  resolveWindowScreenshotPoint,
  toDisplayLocal,
} from './geometry.mjs'

const main = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, scaleFactor: 2 }
const left = { id: 2, bounds: { x: -1512, y: -100, width: 1512, height: 982 }, scaleFactor: 1.5 }
const top = { id: 3, bounds: { x: 0, y: -1080, width: 1920, height: 1080 }, scaleFactor: 1 }

test('maps Retina 2x window screenshot pixels to logical DIP and display-local overlay coordinates', () => {
  const global = mapWindowScreenshotPoint({
    x: 400,
    y: 300,
    screenshotWidth: 1600,
    screenshotHeight: 1200,
    windowBounds: { x: 120, y: 80, width: 800, height: 600 },
  })
  assert.deepEqual(global, { x: 320, y: 230 })
  assert.deepEqual(toDisplayLocal(global, main), { x: 320, y: 230 })
})

test('handles fractional scale, downscaled screenshots and negative display origins', () => {
  const resolved = resolveWindowScreenshotPoint({
    point: { x: 300, y: 200, screenshotWidth: 1050, screenshotHeight: 750 },
    windowBounds: { x: -1100, y: -100, width: 700, height: 500 },
    displays: [main, left, top],
  })
  assert.ok(resolved)
  assert.equal(resolved.display.id, 2)
  assert.ok(Math.abs(resolved.global.x - -900) < 1e-9)
  assert.ok(Math.abs(resolved.global.y - (100 / 3)) < 1e-9)
  assert.ok(Math.abs(resolved.local.x - 612) < 1e-9)
  assert.ok(Math.abs(resolved.local.y - (100 / 3 + 100)) < 1e-9)

  // A screenshot resized before the model sees it still maps by its real pixel width.
  const scaled = mapWindowScreenshotPoint({
    x: 225,
    y: 150,
    screenshotWidth: 750,
    screenshotHeight: 500,
    windowBounds: { x: -1100, y: -100, width: 700, height: 500 },
  })
  assert.deepEqual(scaled, { x: -890, y: 50 })
})

test('supports a display above the primary display with negative y', () => {
  const resolved = resolveWindowScreenshotPoint({
    point: { x: 200, y: 400, screenshotWidth: 1000, screenshotHeight: 800 },
    windowBounds: { x: 100, y: -900, width: 500, height: 400 },
    displays: [main, top],
  })
  assert.ok(resolved)
  assert.equal(resolved.display.id, 3)
  assert.deepEqual(resolved.global, { x: 200, y: -700 })
  assert.deepEqual(resolved.local, { x: 200, y: 380 })
})

test('rejects malformed sizes, non-finite values, out-of-screenshot points and display gaps', () => {
  const bounds = { x: 0, y: 0, width: 800, height: 600 }
  assert.equal(mapWindowScreenshotPoint({ x: 0, y: 0, screenshotWidth: 0, screenshotHeight: 600, windowBounds: bounds }), null)
  assert.equal(mapWindowScreenshotPoint({ x: 0, y: 0, screenshotWidth: 800, screenshotHeight: -1, windowBounds: bounds }), null)
  assert.equal(mapWindowScreenshotPoint({ x: Number.NaN, y: 0, screenshotWidth: 800, screenshotHeight: 600, windowBounds: bounds }), null)
  assert.equal(mapWindowScreenshotPoint({ x: 801, y: 0, screenshotWidth: 800, screenshotHeight: 600, windowBounds: bounds }), null)
  assert.equal(mapWindowScreenshotPoint({ x: 0, y: 0, screenshotWidth: 800, screenshotHeight: 600, windowBounds: { ...bounds, width: 0 } }), null)
  assert.equal(findDisplay([{ ...main, bounds: { x: 0, y: 0, width: 100, height: 100 } }, { ...left, bounds: { x: 200, y: 0, width: 100, height: 100 } }], 150, 50), null)
  // Right/bottom edges are half-open: the next display owns that pixel boundary.
  assert.equal(containsPoint({ x: 0, y: 0, width: 100, height: 100 }, 100, 50), false)
  assert.equal(containsPoint({ x: 0, y: 0, width: 100, height: 100 }, 0, 0), true)
  assert.equal(toDisplayLocal({ x: -1, y: 10 }, main), null)
})

test('picks the new display and recomputes local coordinates when displays move or disappear', () => {
  const windowBounds = { x: -1000, y: -100, width: 800, height: 600 }
  const point = { x: 200, y: 100, screenshotWidth: 800, screenshotHeight: 600 }
  const before = resolveWindowScreenshotPoint({ point, windowBounds, displays: [main, left] })
  assert.equal(before.display.id, 2)
  assert.deepEqual(before.global, { x: -800, y: 0 })
  assert.deepEqual(before.local, { x: 712, y: 100 })

  const movedLeft = { id: 2, bounds: { x: -950, y: 0, width: 1200, height: 700 }, scaleFactor: 1.5 }
  const after = resolveWindowScreenshotPoint({ point, windowBounds, displays: [main, movedLeft] })
  assert.equal(after.display.id, 2)
  assert.deepEqual(after.global, { x: -800, y: 0 })
  assert.deepEqual(after.local, { x: 150, y: 0 })

  const removed = resolveWindowScreenshotPoint({ point, windowBounds, displays: [main] })
  assert.equal(removed, null)
})

test('normalizes display input defensively and drops duplicates/invalid entries', () => {
  const displays = normalizeDisplays([
    { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 } },
    { id: 1, bounds: { x: 5, y: 5, width: 100, height: 100 }, scaleFactor: 2 },
    { id: 2, bounds: { x: -100, y: 0, width: 100, height: 100 }, scaleFactor: 2 },
    { id: 'bad', bounds: { x: 0, y: 0, width: 1, height: 1 } },
    { id: 3, bounds: { x: 0, y: 0, width: 0, height: 10 } },
    null,
  ])
  assert.deepEqual(displays, [
    { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 },
    { id: 2, bounds: { x: -100, y: 0, width: 100, height: 100 }, scaleFactor: 2 },
  ])
})
