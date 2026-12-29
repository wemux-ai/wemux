import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DOCK_COLLAPSED_HEIGHT,
  DOCK_COLLAPSED_WIDTH,
  DOCK_EXPANDED_WIDTH,
  ISLAND_COMPACT_HEIGHT,
  ISLAND_COMPACT_WIDTH,
  ISLAND_EXPANDED_WIDTH,
  clamp,
  computeDockLayout,
  computeIslandLayout,
  detectNotch,
  isPointInRect,
  normalizeOffset,
  normalizeZoom,
  rectsEqual,
  resolveTargetDisplays,
} from './overlay-geometry.mjs'

const primary = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  scaleFactor: 2,
  internal: true,
}
const notched = {
  id: 2,
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  workArea: { x: 0, y: 38, width: 1512, height: 944 },
  scaleFactor: 2,
  internal: true,
}
const external = {
  id: 3,
  bounds: { x: -1920, y: -200, width: 1920, height: 1080 },
  workArea: { x: -1920, y: -175, width: 1920, height: 1055 },
  scaleFactor: 1,
  internal: false,
}
const tiny = {
  id: 4,
  bounds: { x: 0, y: 0, width: 200, height: 120 },
  workArea: { x: 0, y: 25, width: 200, height: 95 },
  scaleFactor: 1,
}

const assertInside = (bounds, area, label) => {
  assert.ok(bounds.x >= area.x, `${label}: x ${bounds.x} < ${area.x}`)
  assert.ok(bounds.y >= area.y, `${label}: y ${bounds.y} < ${area.y}`)
  assert.ok(bounds.x + bounds.width <= area.x + area.width, `${label}: right overflow`)
  assert.ok(bounds.y + bounds.height <= area.y + area.height, `${label}: bottom overflow`)
  assert.ok(bounds.width >= 1 && bounds.height >= 1, `${label}: non-positive size`)
}

test('notch detection uses explicit override or known internal MacBook aspect ratios only', () => {
  assert.deepEqual(detectNotch(notched), { width: 185, height: 32 })
  assert.equal(detectNotch(primary), null)
  assert.equal(detectNotch(external), null)
  assert.deepEqual(detectNotch({ ...primary, notch: { width: 201, height: 36 } }), { width: 201, height: 36 })
  assert.equal(detectNotch({ ...notched, notch: false }), null)
  assert.deepEqual(detectNotch({
    id: 9,
    bounds: { x: 0, y: 0, width: 3024, height: 1964 },
    workArea: { x: 0, y: 76, width: 3024, height: 1888 },
    internal: true,
  }), { width: 370, height: 64 })
  assert.equal(detectNotch({ ...notched, internal: false }), null)
})

test('island compact and expanded bounds stay centered inside the work area', () => {
  const compact = computeIslandLayout({ display: primary })
  assert.equal(compact.mode, 'collapsed')
  assert.deepEqual(compact.bounds, {
    x: Math.round((1440 - ISLAND_COMPACT_WIDTH) / 2),
    y: 31,
    width: ISLAND_COMPACT_WIDTH,
    height: ISLAND_COMPACT_HEIGHT,
  })
  assertInside(compact.bounds, primary.workArea, 'compact')

  const empty = computeIslandLayout({ display: primary, expanded: true, botCount: 0 })
  assert.equal(empty.mode, 'expanded')
  assert.equal(empty.bounds.width, ISLAND_EXPANDED_WIDTH)
  assert.equal(empty.bounds.height, 76 + 32 + 64)
  assert.equal(empty.bounds.y, 31)
  assertInside(empty.bounds, primary.workArea, 'empty expanded')

  const one = computeIslandLayout({ display: primary, expanded: true, botCount: 1 })
  assert.equal(one.bounds.height, 76 + 32 + 50)
  const six = computeIslandLayout({ display: primary, expanded: true, botCount: 6 })
  assert.equal(six.bounds.height, 76 + 32 + 6 * 50)
  const many = computeIslandLayout({ display: primary, expanded: true, botCount: 20 })
  assert.equal(many.bounds.height, 420)
  assertInside(many.bounds, primary.workArea, 'many expanded')
})

test('island avoids the notch in both work-area and screen top modes', () => {
  const workArea = computeIslandLayout({ display: notched, expanded: true, botCount: 2 })
  assert.deepEqual(workArea.notch, { width: 185, height: 32 })
  assert.equal(workArea.bounds.y, 44)
  assert.ok(workArea.bounds.y >= 38)
  assertInside(workArea.bounds, notched.workArea, 'notch work-area')

  const screen = computeIslandLayout({ display: notched, topEdge: 'screen' })
  assert.equal(screen.bounds.y, 38)
  assert.ok(screen.bounds.y >= 32)
  assert.equal(screen.bounds.x, Math.round((1512 - ISLAND_COMPACT_WIDTH) / 2))

  const nonNotchScreen = computeIslandLayout({ display: primary, topEdge: 'screen' })
  assert.equal(nonNotchScreen.bounds.y, 6)
  assert.equal(nonNotchScreen.topEdge, 'screen')
})

test('island zoom scales bounds and clamps to the supported range', () => {
  const zoomed = computeIslandLayout({ display: primary, expanded: true, botCount: 1, zoom: 1.25 })
  assert.equal(zoomed.zoom, 1.25)
  assert.equal(zoomed.bounds.width, Math.round(420 * 1.25))
  assert.equal(zoomed.bounds.height, Math.round((76 + 32 + 50) * 1.25))
  assert.equal(zoomed.bounds.x, Math.round((1440 - 525) / 2))
  assert.equal(normalizeZoom(2), 1.25)
  assert.equal(normalizeZoom(0.1), 0.85)
  assert.equal(normalizeZoom('bad'), 1)
  assert.equal(computeIslandLayout({ display: primary, zoom: 9 }).zoom, 1.25)
})

test('island shrinks to fit a tiny work area without overflowing', () => {
  const compact = computeIslandLayout({ display: tiny })
  const expanded = computeIslandLayout({ display: tiny, expanded: true, botCount: 4 })
  assertInside(compact.bounds, tiny.workArea, 'tiny compact')
  assertInside(expanded.bounds, tiny.workArea, 'tiny expanded')
  assert.equal(compact.bounds.width, 188)
  assert.equal(expanded.bounds.width, 188)
  assert.equal(expanded.bounds.height, 83)
  assert.equal(expanded.bounds.y, 31)
})

test('island handles negative-coordinate external displays and Retina scale factors', () => {
  const layout = computeIslandLayout({ display: external, expanded: true, botCount: 1 })
  assert.equal(layout.bounds.x, Math.round(-1920 + (1920 - 420) / 2))
  assert.equal(layout.bounds.y, -169)
  assertInside(layout.bounds, external.workArea, 'external island')
  const retina = computeIslandLayout({ display: { ...primary, scaleFactor: 1 }, expanded: true, botCount: 1 })
  const retina2 = computeIslandLayout({ display: { ...primary, scaleFactor: 2 }, expanded: true, botCount: 1 })
  assert.deepEqual(retina.bounds, retina2.bounds)
})

test('dock collapsed rail and expanded panel are flush left and clamped vertically', () => {
  const collapsed = computeDockLayout({ display: primary })
  assert.equal(collapsed.mode, 'collapsed')
  assert.equal(collapsed.edge, 'left')
  assert.equal(collapsed.bounds.x, 0)
  assert.equal(collapsed.bounds.width, DOCK_COLLAPSED_WIDTH)
  assert.equal(collapsed.bounds.height, DOCK_COLLAPSED_HEIGHT)
  assert.equal(collapsed.bounds.y, Math.round(25 + (875 - 184) * 0.5))
  assertInside(collapsed.bounds, primary.workArea, 'dock collapsed')

  const expanded = computeDockLayout({ display: primary, expanded: true, botCount: 1 })
  assert.equal(expanded.mode, 'expanded')
  assert.equal(expanded.bounds.x, 0)
  assert.equal(expanded.bounds.width, DOCK_EXPANDED_WIDTH)
  assert.equal(expanded.bounds.height, 48 + 32 + 48)
  assert.equal(expanded.bounds.y, Math.round(25 + (875 - 128) * 0.5))
  assertInside(expanded.bounds, primary.workArea, 'dock expanded')

  const top = computeDockLayout({ display: primary, offset: 0 })
  assert.equal(top.bounds.y, 25)
  const bottom = computeDockLayout({ display: primary, expanded: true, botCount: 1, offset: 1 })
  assert.equal(bottom.bounds.y, 25 + 875 - 128)
  assert.equal(normalizeOffset(2), 1)
  assert.equal(normalizeOffset(-1), 0)
  assert.equal(normalizeOffset('bad'), 0.5)
})

test('dock handles empty, many, zoomed, tiny, and negative-coordinate displays', () => {
  const empty = computeDockLayout({ display: primary, expanded: true, botCount: 0 })
  assert.equal(empty.bounds.height, 48 + 32 + 64)
  const many = computeDockLayout({ display: primary, expanded: true, botCount: 20 })
  assert.equal(many.bounds.height, 48 + 32 + 8 * 48 + 24)
  assertInside(many.bounds, primary.workArea, 'dock many')

  const zoomed = computeDockLayout({ display: primary, expanded: true, botCount: 1, zoom: 1.25 })
  assert.equal(zoomed.bounds.width, Math.round(304 * 1.25))
  assert.equal(zoomed.bounds.height, Math.round(128 * 1.25))

  const tinyCollapsed = computeDockLayout({ display: tiny })
  const tinyExpanded = computeDockLayout({ display: tiny, expanded: true, botCount: 4 })
  assertInside(tinyCollapsed.bounds, tiny.workArea, 'tiny dock collapsed')
  assertInside(tinyExpanded.bounds, tiny.workArea, 'tiny dock expanded')
  assert.equal(tinyExpanded.bounds.width, 200)
  assert.equal(tinyExpanded.bounds.height, 83)

  const negative = computeDockLayout({ display: external, expanded: true, botCount: 3 })
  assert.equal(negative.bounds.x, -1920)
  assert.equal(negative.bounds.y, Math.round(-175 + (1055 - 224) * 0.5))
  assertInside(negative.bounds, external.workArea, 'external dock')
})

test('display selection follows main window, primary, cursor, explicit id, and falls back safely', () => {
  const displays = [primary, notched, external]
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    mainWindowBounds: { x: 100, y: 100, width: 800, height: 600 },
    policy: 'main-window',
  }).map((display) => display.id), [1])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    mainWindowBounds: { x: 1000, y: 100, width: 800, height: 600 },
    policy: 'main-window',
  }).map((display) => display.id), [2])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    policy: 'primary',
  }).map((display) => display.id), [1])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    cursorPoint: { x: -100, y: 100 },
    policy: 'cursor',
  }).map((display) => display.id), [3])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    policy: 'main-window',
    displayId: 3,
  }).map((display) => display.id), [3])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    mainWindowBounds: { x: 1000, y: 100, width: 800, height: 600 },
    policy: 'main-window',
    displayId: 99,
  }).map((display) => display.id), [2])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    policy: 'all',
    allowAll: false,
  }).map((display) => display.id), [1])
  assert.deepEqual(resolveTargetDisplays({
    displays,
    primaryDisplay: primary,
    policy: 'all',
    allowAll: true,
  }).map((display) => display.id), [1, 2, 3])
  assert.deepEqual(resolveTargetDisplays({ displays: [], primaryDisplay: primary }), [])
})

test('geometry helpers clamp and compare rectangles', () => {
  assert.equal(clamp(5, 0, 10), 5)
  assert.equal(clamp(-1, 0, 10), 0)
  assert.equal(clamp(11, 0, 10), 10)
  assert.equal(clamp(5, 10, 0), 10)
  assert.equal(rectsEqual({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 4 }), true)
  assert.equal(rectsEqual({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 5 }), false)
  assert.equal(isPointInRect({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 }), true)
  assert.equal(isPointInRect({ x: 10, y: 5 }, { x: 0, y: 0, width: 10, height: 10 }), false)
})
