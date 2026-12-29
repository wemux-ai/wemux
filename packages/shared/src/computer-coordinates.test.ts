import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildComputerDisplayLayouts,
  clampScreenshotRegion,
  findDisplayForLogicalPoint,
  mapScreenshotPixelToLogical,
  toLogicalPoint,
  toNormalizedPoint,
} from './computer-coordinates'

test('buildComputerDisplayLayouts handles Retina scale and multi-display logical origins', () => {
  const layouts = buildComputerDisplayLayouts([
    { id: 'main', width: 3024, height: 1964, scale: 2, primary: true },
    { id: 'side', width: 1920, height: 1080, scale: 1, primary: false },
  ])
  assert.equal(layouts.length, 2)
  assert.deepEqual(layouts[0], {
    displayId: 'main',
    primary: true,
    origin: { x: 0, y: 0 },
    logicalWidth: 1512,
    logicalHeight: 982,
    pixelWidth: 3024,
    pixelHeight: 1964,
    scaleFactor: 2,
  })
  assert.deepEqual(layouts[1]?.origin, { x: 1512, y: 0 })
  assert.equal(layouts[1]?.logicalWidth, 1920)
  assert.equal(layouts[1]?.logicalHeight, 1080)
})

test('logical and normalized coordinates convert across displays and reject out-of-bounds points', () => {
  const layouts = buildComputerDisplayLayouts([
    { id: 'main', width: 1512, height: 982, scale: 1, primary: true },
    { id: 'side', width: 1920, height: 1080, scale: 1, primary: false },
  ])
  const mainPoint = toLogicalPoint({ x: 756, y: 491, displays: layouts })
  assert.equal(mainPoint.ok, true)
  if (mainPoint.ok) {
    assert.equal(mainPoint.value.displayId, 'main')
    assert.equal(mainPoint.value.x, 756)
  }

  const sideNormalized = toLogicalPoint({
    x: 0.5,
    y: 0.5,
    coordinateSpace: 'normalized',
    displayId: 'side',
    displays: layouts,
  })
  assert.equal(sideNormalized.ok, true)
  if (sideNormalized.ok) {
    // origin 1512 + 0.5 * 1920
    assert.equal(sideNormalized.value.x, 2472)
    assert.equal(sideNormalized.value.y, 540)
  }

  const outOfBounds = toLogicalPoint({ x: 9999, y: 10, displays: layouts })
  assert.equal(outOfBounds.ok, false)
  if (!outOfBounds.ok) {
    assert.equal(outOfBounds.code, 'invalid_coordinates')
  }

  const badDisplay = toLogicalPoint({ x: 1, y: 1, displayId: 'missing', displays: layouts })
  assert.equal(badDisplay.ok, false)
  if (!badDisplay.ok) {
    assert.equal(badDisplay.code, 'display_not_found')
  }

  const nonFinite = toLogicalPoint({ x: Number.NaN, y: 1, displays: layouts })
  assert.equal(nonFinite.ok, false)
  if (!nonFinite.ok) {
    assert.equal(nonFinite.code, 'invalid_arguments')
  }

  const negativeNormalized = toLogicalPoint({
    x: -0.1,
    y: 0.5,
    coordinateSpace: 'normalized',
    displays: layouts,
  })
  assert.equal(negativeNormalized.ok, false)
  if (!negativeNormalized.ok) {
    assert.equal(negativeNormalized.code, 'invalid_coordinates')
  }
})

test('normalized conversion, screenshot mapping and region clamping use the display mapping', () => {
  const [main] = buildComputerDisplayLayouts([
    { id: 'main', width: 3024, height: 1964, scale: 2, primary: true },
  ])
  assert.ok(main)
  const normalized = toNormalizedPoint({ x: 756, y: 491, displays: [main] })
  assert.equal(normalized.ok, true)
  if (normalized.ok) {
    assert.equal(normalized.value.x, 0.5)
    assert.equal(normalized.value.y, 0.5)
  }

  const mapped = mapScreenshotPixelToLogical({
    imageX: 1280,
    imageY: 720,
    imageWidth: 2560,
    imageHeight: 1440,
    display: main,
  })
  assert.equal(mapped.ok, true)
  if (mapped.ok) {
    assert.equal(mapped.value.x, 756)
    assert.equal(mapped.value.y, 491)
    assert.equal(mapped.value.displayId, 'main')
  }

  const region = clampScreenshotRegion({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    display: main,
  })
  assert.equal(region.ok, true)

  const outside = clampScreenshotRegion({
    x: -500,
    y: 0,
    width: 100,
    height: 100,
    display: main,
  })
  assert.equal(outside.ok, false)
  if (!outside.ok) {
    assert.equal(outside.code, 'invalid_coordinates')
  }

  assert.equal(findDisplayForLogicalPoint([main], 10, 10)?.displayId, 'main')
})
