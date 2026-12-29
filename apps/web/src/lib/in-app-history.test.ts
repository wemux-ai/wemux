import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canNavigateInAppBack,
  canNavigateInAppForward,
  createInAppHistoryState,
  getInAppHistoryTracker,
  normalizeHistoryIndex,
  readLocationHistoryIndex,
  reduceInAppHistoryState,
  type InAppHistoryEvent,
} from './in-app-history'

test('history index readers keep non-negative finite integer positions only', () => {
  assert.equal(normalizeHistoryIndex(-3), 0)
  assert.equal(normalizeHistoryIndex(2.9), 2)
  assert.equal(normalizeHistoryIndex(Number.NaN), 0)
  assert.equal(readLocationHistoryIndex(null), 0)
  assert.equal(readLocationHistoryIndex({}), 0)
  assert.equal(readLocationHistoryIndex({ __TSR_index: 0 }), 0)
  assert.equal(readLocationHistoryIndex({ __TSR_index: 4 }), 4)
})

test('in-app history disables back at the first app entry and enables forward only after going back', () => {
  let state = createInAppHistoryState(0)
  assert.equal(canNavigateInAppBack(state), false)
  assert.equal(canNavigateInAppForward(state), false)

  state = reduceInAppHistoryState(state, 'PUSH', 1)
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), false)

  state = reduceInAppHistoryState(state, 'PUSH', 2)
  assert.deepEqual(state, { index: 2, maxIndex: 2 })
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), false)

  state = reduceInAppHistoryState(state, 'BACK', 1)
  assert.deepEqual(state, { index: 1, maxIndex: 2 })
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), true)

  state = reduceInAppHistoryState(state, 'BACK', 0)
  assert.deepEqual(state, { index: 0, maxIndex: 2 })
  assert.equal(canNavigateInAppBack(state), false)
  assert.equal(canNavigateInAppForward(state), true)

  state = reduceInAppHistoryState(state, 'FORWARD', 1)
  assert.deepEqual(state, { index: 1, maxIndex: 2 })
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), true)

  state = reduceInAppHistoryState(state, 'FORWARD', 2)
  assert.deepEqual(state, { index: 2, maxIndex: 2 })
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), false)
})

test('a new push after going back truncates forward history and replace keeps position', () => {
  let state = createInAppHistoryState(0)
  state = reduceInAppHistoryState(state, 'PUSH', 1)
  state = reduceInAppHistoryState(state, 'PUSH', 2)
  state = reduceInAppHistoryState(state, 'PUSH', 3)
  state = reduceInAppHistoryState(state, 'BACK', 1)
  state = reduceInAppHistoryState(state, 'PUSH', 2)
  assert.deepEqual(state, { index: 2, maxIndex: 2 })
  assert.equal(canNavigateInAppForward(state), false)

  state = reduceInAppHistoryState(state, 'REPLACE', 2)
  assert.deepEqual(state, { index: 2, maxIndex: 2 })

  state = reduceInAppHistoryState(state, 'GO', 1)
  assert.deepEqual(state, { index: 1, maxIndex: 2 })
  assert.equal(canNavigateInAppForward(state), true)

  state = reduceInAppHistoryState(state, 'REPLACE', 1)
  assert.deepEqual(state, { index: 1, maxIndex: 2 })
  assert.equal(canNavigateInAppForward(state), true)
})

test('A to B, back, remount (expand/collapse), forward still reaches B', () => {
  let index = 0
  let state: { __TSR_index: number } = { __TSR_index: 0 }
  const subscribers = new Set<(event: InAppHistoryEvent) => void>()
  const source = {
    get location() {
      return { state }
    },
    subscribe: (callback: (event: InAppHistoryEvent) => void) => {
      subscribers.add(callback)
      return () => {
        subscribers.delete(callback)
      }
    },
  }
  const emit = (type: InAppHistoryEvent['action']['type'], nextIndex: number) => {
    index = nextIndex
    state = { __TSR_index: index }
    for (const subscriber of [...subscribers]) {
      subscriber({ location: { state }, action: { type } })
    }
  }

  // Mounted in the expanded Mac sidebar header (entry A = /dashboard, index 0).
  const expandedMount = getInAppHistoryTracker(source)
  assert.deepEqual(expandedMount.getSnapshot(), { index: 0, maxIndex: 0 })
  assert.equal(canNavigateInAppBack(expandedMount.getSnapshot()), false)
  assert.equal(canNavigateInAppForward(expandedMount.getSnapshot()), false)

  // Navigate A -> B (push B).
  emit('PUSH', 1)
  assert.deepEqual(expandedMount.getSnapshot(), { index: 1, maxIndex: 1 })
  assert.equal(canNavigateInAppBack(expandedMount.getSnapshot()), true)
  assert.equal(canNavigateInAppForward(expandedMount.getSnapshot()), false)

  // Back to A.
  emit('BACK', 0)
  assert.deepEqual(expandedMount.getSnapshot(), { index: 0, maxIndex: 1 })
  assert.equal(canNavigateInAppBack(expandedMount.getSnapshot()), false)
  assert.equal(canNavigateInAppForward(expandedMount.getSnapshot()), true)

  // Collapse sidebar: AppHistoryNav unmounts from the expanded header and mounts in SiteHeader.
  // The WeakMap keyed by the router history must return the same still-tracking instance.
  const remountAfterCollapse = getInAppHistoryTracker(source)
  assert.strictEqual(remountAfterCollapse, expandedMount)
  assert.deepEqual(remountAfterCollapse.getSnapshot(), { index: 0, maxIndex: 1 })
  assert.equal(canNavigateInAppForward(remountAfterCollapse.getSnapshot()), true)

  // Forward returns to B (index 1) and disables forward again.
  emit('FORWARD', 1)
  assert.deepEqual(remountAfterCollapse.getSnapshot(), { index: 1, maxIndex: 1 })
  assert.equal(canNavigateInAppBack(remountAfterCollapse.getSnapshot()), true)
  assert.equal(canNavigateInAppForward(remountAfterCollapse.getSnapshot()), false)

  // Expand again: another remount still shares the same tracker.
  const remountAfterExpand = getInAppHistoryTracker(source)
  assert.strictEqual(remountAfterExpand, expandedMount)
  assert.deepEqual(remountAfterExpand.getSnapshot(), { index: 1, maxIndex: 1 })
})

test('invalid next indexes never enable back or negative forward state', () => {
  let state = createInAppHistoryState(3)
  assert.equal(canNavigateInAppBack(state), true)
  assert.equal(canNavigateInAppForward(state), false)

  state = reduceInAppHistoryState(state, 'BACK', -1)
  assert.deepEqual(state, { index: 0, maxIndex: 3 })
  assert.equal(canNavigateInAppBack(state), false)
  assert.equal(canNavigateInAppForward(state), true)
})
