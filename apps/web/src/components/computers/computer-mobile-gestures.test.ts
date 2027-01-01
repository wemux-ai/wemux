import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MOBILE_ARROW_KEYS,
  averagePointerPosition,
  mapTwoFingerScrollDelta,
  resolveTrackpadPointerEnd,
} from './computer-mobile-gestures'

test('mobile arrow keys map to standard keyboard codes', () => {
  assert.deepEqual(MOBILE_ARROW_KEYS.up, { code: 'ArrowUp', key: 'ArrowUp' })
  assert.deepEqual(MOBILE_ARROW_KEYS.down, { code: 'ArrowDown', key: 'ArrowDown' })
  assert.deepEqual(MOBILE_ARROW_KEYS.left, { code: 'ArrowLeft', key: 'ArrowLeft' })
  assert.deepEqual(MOBILE_ARROW_KEYS.right, { code: 'ArrowRight', key: 'ArrowRight' })
})

test('two-finger swipe maps to wheel deltas in both axes and clamps extremes', () => {
  assert.deepEqual(mapTwoFingerScrollDelta(10, -20, 1.5), { deltaX: -15, deltaY: 30 })
  assert.deepEqual(mapTwoFingerScrollDelta(0, 0), { deltaX: 0, deltaY: 0 })
  assert.deepEqual(mapTwoFingerScrollDelta(Number.NaN, 100_000), { deltaX: 0, deltaY: -10_000 })
})

test('pointer centroid averages active touches and handles empty input', () => {
  assert.equal(averagePointerPosition([]), null)
  assert.deepEqual(averagePointerPosition([{ x: 10, y: 20 }, { x: 30, y: 40 }]), { x: 20, y: 30 })
})

test('trackpad end releases drag on cancel and avoids click while dragging', () => {
  assert.deepEqual(resolveTrackpadPointerEnd({ allowClick: true, moved: false, dragMode: false }), {
    click: true,
    releaseDrag: false,
  })
  assert.deepEqual(resolveTrackpadPointerEnd({ allowClick: false, moved: false, dragMode: false }), {
    click: false,
    releaseDrag: false,
  })
  assert.deepEqual(resolveTrackpadPointerEnd({ allowClick: true, moved: true, dragMode: false }), {
    click: false,
    releaseDrag: false,
  })
  assert.deepEqual(resolveTrackpadPointerEnd({ allowClick: true, moved: false, dragMode: true }), {
    click: false,
    releaseDrag: true,
  })
})
