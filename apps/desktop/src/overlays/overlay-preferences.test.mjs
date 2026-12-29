import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  createOverlayPreferenceStore,
  defaultOverlayPreferences,
  normalizeOverlayPreferences,
  readOverlayPreferences,
  updateOverlayPreferences,
  writeOverlayPreferences,
} from './overlay-preferences.mjs'

const withTempDir = (fn) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'wemux-overlay-prefs-'))
  try {
    return fn(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('defaults keep both overlays disabled and conservative', () => {
  assert.deepEqual(defaultOverlayPreferences(), {
    version: 1,
    island: { enabled: false, displayPolicy: 'main-window', displayId: null, zoom: 1, topEdge: 'work-area' },
    dock: { enabled: false, displayPolicy: 'main-window', displayId: null, zoom: 1, offset: 0.5 },
  })
  assert.deepEqual(normalizeOverlayPreferences(null), defaultOverlayPreferences())
  assert.deepEqual(normalizeOverlayPreferences('bad'), defaultOverlayPreferences())
})

test('normalization clamps zoom/offset and rejects unsupported display policies', () => {
  const normalized = normalizeOverlayPreferences({
    version: 99,
    island: { enabled: 'yes', displayPolicy: 'all', displayId: '1', zoom: 99, topEdge: 'bottom', extra: true },
    dock: { enabled: true, displayPolicy: 'cursor', displayId: 3, zoom: 0.1, offset: 9, extra: true },
  })
  assert.deepEqual(normalized, {
    version: 1,
    island: { enabled: false, displayPolicy: 'main-window', displayId: null, zoom: 1.25, topEdge: 'work-area' },
    dock: { enabled: true, displayPolicy: 'cursor', displayId: 3, zoom: 0.85, offset: 1 },
  })
})

test('updates accept only known fields for the requested overlay', () => {
  const base = defaultOverlayPreferences()
  const island = updateOverlayPreferences(base, 'island', {
    enabled: true,
    displayPolicy: 'display',
    displayId: 2,
    zoom: 1.1,
    topEdge: 'screen',
    offset: 0.9,
    unknown: 'ignored',
  })
  assert.deepEqual(island.island, { enabled: true, displayPolicy: 'display', displayId: 2, zoom: 1.1, topEdge: 'screen' })
  assert.deepEqual(island.dock, base.dock)
  const dock = updateOverlayPreferences(island, 'dock', {
    enabled: true,
    displayPolicy: 'primary',
    displayId: null,
    zoom: 0.9,
    offset: 0.2,
    topEdge: 'screen',
  })
  assert.deepEqual(dock.dock, { enabled: true, displayPolicy: 'primary', displayId: null, zoom: 0.9, offset: 0.2 })
  assert.deepEqual(updateOverlayPreferences(dock, 'other', { enabled: false }), dock)
  assert.deepEqual(updateOverlayPreferences(dock, 'island', null), dock)
})

test('preferences round-trip atomically and corrupt files fall back to defaults', () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, 'nested', 'desktop-overlays.json')
    const preferences = normalizeOverlayPreferences({
      island: { enabled: true, zoom: 1.2, topEdge: 'screen' },
      dock: { enabled: true, offset: 0.25 },
    })
    writeOverlayPreferences(filePath, preferences)
    assert.deepEqual(readOverlayPreferences(filePath), preferences)
    assert.deepEqual(readdirSync(path.dirname(filePath)), ['desktop-overlays.json'])
    assert.equal(JSON.parse(readFileSync(filePath, 'utf8')).island.enabled, true)

    writeFileSync(filePath, '{not-json', 'utf8')
    assert.deepEqual(readOverlayPreferences(filePath), defaultOverlayPreferences())
    assert.deepEqual(readOverlayPreferences(path.join(directory, 'missing.json'), { fallback: preferences }), preferences)
    assert.deepEqual(readOverlayPreferences(null), defaultOverlayPreferences())
  })
})

test('store persists updates, notifies listeners, and keeps memory state on write failure', () => {
  withTempDir((directory) => {
    const filePath = path.join(directory, 'desktop-overlays.json')
    const store = createOverlayPreferenceStore({ filePath })
    assert.equal(store.get().island.enabled, false)
    const seen = []
    const unsubscribe = store.subscribe((preferences) => seen.push(preferences))
    store.update('island', { enabled: true, zoom: 1.1 })
    assert.equal(store.get().island.enabled, true)
    assert.equal(store.get().island.zoom, 1.1)
    assert.equal(readOverlayPreferences(filePath).island.enabled, true)
    assert.equal(seen.length, 1)
    const copy = store.get()
    copy.island.enabled = false
    assert.equal(store.get().island.enabled, true)
    unsubscribe()
    store.update('dock', { enabled: true })
    assert.equal(seen.length, 1)

    const errors = []
    const failingStore = createOverlayPreferenceStore({
      filePath: path.join(directory, 'readonly', 'desktop-overlays.json'),
      fsImpl: {
        readFileSync() { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
        mkdirSync() { throw new Error('readonly') },
        writeFileSync() { throw new Error('readonly') },
        renameSync() { throw new Error('readonly') },
        unlinkSync() {},
      },
      onError: (error) => errors.push(error.message),
    })
    failingStore.update('island', { enabled: true })
    assert.equal(failingStore.get().island.enabled, true)
    assert.deepEqual(errors, ['readonly'])
  })
})
