// [INPUT]: Router history location state (`__TSR_index`) and TanStack history actions.
// [OUTPUT]: In-app back/forward availability for the desktop titlebar (never crosses the app's first entry).
// [POS]: Pure history model; the titlebar controls consume it through useInAppHistoryNavigation.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type InAppHistoryAction = 'PUSH' | 'REPLACE' | 'BACK' | 'FORWARD' | 'GO'

export type InAppHistoryState = {
  index: number
  maxIndex: number
}

export const normalizeHistoryIndex = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0
  }

  return Math.max(0, Math.trunc(value))
}

export const readLocationHistoryIndex = (locationState: unknown): number => {
  if (!locationState || typeof locationState !== 'object') {
    return 0
  }

  return normalizeHistoryIndex((locationState as { __TSR_index?: unknown }).__TSR_index)
}

export const createInAppHistoryState = (index: unknown): InAppHistoryState => {
  const normalized = normalizeHistoryIndex(index)
  return { index: normalized, maxIndex: normalized }
}

/**
 * Track the in-app history window from TanStack's history index.
 * - PUSH truncates any forward entries, so maxIndex becomes the new entry.
 * - REPLACE keeps the position and any forward entries already visited.
 * - BACK / FORWARD / GO only move `index`; `maxIndex` is kept so forward stays available.
 */
export const reduceInAppHistoryState = (
  state: InAppHistoryState,
  action: InAppHistoryAction,
  nextIndex: unknown,
): InAppHistoryState => {
  const index = normalizeHistoryIndex(nextIndex)

  if (action === 'PUSH') {
    return { index, maxIndex: index }
  }

  return { index, maxIndex: Math.max(state.maxIndex, index) }
}

export const canNavigateInAppBack = (state: InAppHistoryState): boolean => state.index > 0

export const canNavigateInAppForward = (state: InAppHistoryState): boolean => state.index < state.maxIndex

export type InAppHistoryEvent = {
  location: { state: unknown }
  action: { type: InAppHistoryAction }
}

export type InAppHistorySource = {
  location: { state: unknown }
  subscribe: (callback: (event: InAppHistoryEvent) => void) => () => void
}

export type InAppHistoryTracker = {
  getSnapshot: () => InAppHistoryState
  subscribe: (listener: () => void) => () => void
}

/**
 * Keep tracking history while the titlebar component is unmounted (for example when
 * the Mac sidebar switches between expanded and collapsed headers). `maxIndex` must
 * survive those remounts so Forward stays enabled after Back + layout change.
 */
const trackers = new WeakMap<object, InAppHistoryTracker>()

export const createInAppHistoryTracker = (source: InAppHistorySource): InAppHistoryTracker => {
  let snapshot = createInAppHistoryState(readLocationHistoryIndex(source.location.state))
  const listeners = new Set<() => void>()

  source.subscribe(({ location, action }) => {
    const next = reduceInAppHistoryState(snapshot, action.type, readLocationHistoryIndex(location.state))
    if (next.index === snapshot.index && next.maxIndex === snapshot.maxIndex) {
      return
    }
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  })

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** One persistent tracker per router history instance; safe across component remounts. */
export const getInAppHistoryTracker = (source: InAppHistorySource): InAppHistoryTracker => {
  const key = source as object
  const existing = trackers.get(key)
  if (existing) {
    return existing
  }

  const tracker = createInAppHistoryTracker(source)
  trackers.set(key, tracker)
  return tracker
}
