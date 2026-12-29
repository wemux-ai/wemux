// [INPUT]: Optional desktop-overlays.json in userData, initial preferences for tests/first run, and validated preference patches.
// [OUTPUT]: Normalized overlay preferences (both overlays disabled by default), atomic JSON persistence, and a small shared store.
// [POS]: Electron-free preference policy for the dynamic island and left agent dock.
// [PROTOCOL]: Keep defaults conservative (disabled, main-window display, zoom 1); update tests when preference fields change.

import fs from 'node:fs'
import path from 'node:path'
import { normalizeOffset, normalizeZoom } from './overlay-geometry.mjs'

export const OVERLAY_PREFERENCES_VERSION = 1
export const OVERLAY_DISPLAY_POLICIES = Object.freeze(['main-window', 'primary', 'cursor', 'display'])
export const ISLAND_TOP_EDGES = Object.freeze(['work-area', 'screen'])

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export const defaultOverlayPreferences = () => ({
  version: OVERLAY_PREFERENCES_VERSION,
  island: {
    enabled: false,
    displayPolicy: 'main-window',
    displayId: null,
    zoom: 1,
    topEdge: 'work-area',
  },
  dock: {
    enabled: false,
    displayPolicy: 'main-window',
    displayId: null,
    zoom: 1,
    offset: 0.5,
  },
})

const normalizeDisplayPolicy = (value, fallback = 'main-window') => (
  OVERLAY_DISPLAY_POLICIES.includes(value) ? value : fallback
)

const normalizeDisplayId = (value) => (
  Number.isInteger(value) ? value : null
)

const normalizeIsland = (raw, defaults) => {
  const source = isPlainObject(raw) ? raw : {}
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : defaults.enabled,
    displayPolicy: normalizeDisplayPolicy(source.displayPolicy, defaults.displayPolicy),
    displayId: 'displayId' in source ? normalizeDisplayId(source.displayId) : defaults.displayId,
    zoom: 'zoom' in source ? normalizeZoom(source.zoom) : defaults.zoom,
    topEdge: ISLAND_TOP_EDGES.includes(source.topEdge) ? source.topEdge : defaults.topEdge,
  }
}

const normalizeDock = (raw, defaults) => {
  const source = isPlainObject(raw) ? raw : {}
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : defaults.enabled,
    displayPolicy: normalizeDisplayPolicy(source.displayPolicy, defaults.displayPolicy),
    displayId: 'displayId' in source ? normalizeDisplayId(source.displayId) : defaults.displayId,
    zoom: 'zoom' in source ? normalizeZoom(source.zoom) : defaults.zoom,
    offset: 'offset' in source ? normalizeOffset(source.offset) : defaults.offset,
  }
}

export const normalizeOverlayPreferences = (raw) => {
  const defaults = defaultOverlayPreferences()
  const source = isPlainObject(raw) ? raw : {}
  return {
    version: OVERLAY_PREFERENCES_VERSION,
    island: normalizeIsland(source.island, defaults.island),
    dock: normalizeDock(source.dock, defaults.dock),
  }
}

export const updateOverlayPreferences = (current, kind, patch) => {
  const base = normalizeOverlayPreferences(current)
  if ((kind !== 'island' && kind !== 'dock') || !isPlainObject(patch)) return base
  const next = {
    version: base.version,
    island: { ...base.island },
    dock: { ...base.dock },
  }
  if (kind === 'island') {
    if (typeof patch.enabled === 'boolean') next.island.enabled = patch.enabled
    if (OVERLAY_DISPLAY_POLICIES.includes(patch.displayPolicy)) next.island.displayPolicy = patch.displayPolicy
    if ('displayId' in patch) next.island.displayId = normalizeDisplayId(patch.displayId)
    if ('zoom' in patch) next.island.zoom = normalizeZoom(patch.zoom)
    if (ISLAND_TOP_EDGES.includes(patch.topEdge)) next.island.topEdge = patch.topEdge
  } else {
    if (typeof patch.enabled === 'boolean') next.dock.enabled = patch.enabled
    if (OVERLAY_DISPLAY_POLICIES.includes(patch.displayPolicy)) next.dock.displayPolicy = patch.displayPolicy
    if ('displayId' in patch) next.dock.displayId = normalizeDisplayId(patch.displayId)
    if ('zoom' in patch) next.dock.zoom = normalizeZoom(patch.zoom)
    if ('offset' in patch) next.dock.offset = normalizeOffset(patch.offset)
  }
  return normalizeOverlayPreferences(next)
}

export const readOverlayPreferences = (filePath, { fsImpl = fs, fallback = null } = {}) => {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return normalizeOverlayPreferences(fallback)
  }
  try {
    const raw = fsImpl.readFileSync(filePath, 'utf8')
    return normalizeOverlayPreferences(JSON.parse(raw))
  } catch (error) {
    if (error?.code === 'ENOENT' && fallback) return normalizeOverlayPreferences(fallback)
    return defaultOverlayPreferences()
  }
}

export const writeOverlayPreferences = (filePath, preferences, { fsImpl = fs } = {}) => {
  const normalized = normalizeOverlayPreferences(preferences)
  if (typeof filePath !== 'string' || !filePath.trim()) return normalized
  const directory = path.dirname(filePath)
  fsImpl.mkdirSync(directory, { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.tmp`
  try {
    fsImpl.writeFileSync(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
    fsImpl.renameSync(temporaryPath, filePath)
  } catch (error) {
    try {
      fsImpl.unlinkSync(temporaryPath)
    } catch {}
    throw error
  }
  return normalized
}

/**
 * Shared store for both overlays. File writes are atomic; a failed write
 * keeps the in-memory preference and reports through onError without crashing
 * the desktop shell.
 */
export const createOverlayPreferenceStore = ({
  filePath = null,
  initial = null,
  fsImpl = fs,
  onError = null,
} = {}) => {
  let current = readOverlayPreferences(filePath, { fsImpl, fallback: initial })
  const listeners = new Set()

  const persist = () => {
    if (!filePath) return
    try {
      writeOverlayPreferences(filePath, current, { fsImpl })
    } catch (error) {
      if (typeof onError === 'function') onError(error)
    }
  }

  const notify = () => {
    const snapshot = normalizeOverlayPreferences(current)
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch {}
    }
  }

  return {
    get() {
      return normalizeOverlayPreferences(current)
    },
    update(kind, patch) {
      current = updateOverlayPreferences(current, kind, patch)
      persist()
      notify()
      return normalizeOverlayPreferences(current)
    },
    replace(preferences) {
      current = normalizeOverlayPreferences(preferences)
      persist()
      notify()
      return normalizeOverlayPreferences(current)
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {}
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getFilePath() {
      return filePath
    },
  }
}
