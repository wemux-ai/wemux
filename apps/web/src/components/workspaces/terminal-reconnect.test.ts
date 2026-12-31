import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY,
  clearStoredExecutionTerminalExecutorId,
  readStoredExecutionTerminalExecutorId,
  resolveExecutionTerminalExecutorId,
  writeStoredExecutionTerminalExecutorId,
} from '../execution/execution-terminal-route-state'
import {
  ACTIVE_TERMINAL_STORAGE_KEY_PREFIX,
  TERMINAL_RECONNECT_BASE_DELAY_MS,
  TERMINAL_RECONNECT_MAX_DELAY_MS,
  buildActiveTerminalStorageKey,
  clearStoredActiveTerminalId,
  readStoredActiveTerminalId,
  resolveRestoredActiveTerminalId,
  resolveTerminalReconnectDelayMs,
  writeStoredActiveTerminalId,
  type TerminalStorageLike,
} from './terminal-reconnect'

const createMemoryStorage = (): {
  storage: TerminalStorageLike
  values: Map<string, string>
} => {
  const values = new Map<string, string>()
  const storage: TerminalStorageLike = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
    removeItem: (key) => {
      values.delete(key)
    },
  }
  return { storage, values }
}

test('terminal reconnect delay uses exponential backoff capped at 15 seconds', () => {
  assert.equal(TERMINAL_RECONNECT_BASE_DELAY_MS, 1_000)
  assert.equal(TERMINAL_RECONNECT_MAX_DELAY_MS, 15_000)
  assert.equal(resolveTerminalReconnectDelayMs(0), 1_000)
  assert.equal(resolveTerminalReconnectDelayMs(1), 2_000)
  assert.equal(resolveTerminalReconnectDelayMs(2), 4_000)
  assert.equal(resolveTerminalReconnectDelayMs(3), 8_000)
  assert.equal(resolveTerminalReconnectDelayMs(4), 15_000)
  assert.equal(resolveTerminalReconnectDelayMs(5), 15_000)
  assert.equal(resolveTerminalReconnectDelayMs(50), 15_000)
  assert.equal(resolveTerminalReconnectDelayMs(-1), 1_000)
  assert.equal(resolveTerminalReconnectDelayMs(Number.NaN), 1_000)
})

test('active terminal storage key encodes panel and executor identity', () => {
  const key = buildActiveTerminalStorageKey({
    panelKey: 'panel one',
    executorId: 'managed-cloud:auto',
  })
  assert.equal(
    key,
    `${ACTIVE_TERMINAL_STORAGE_KEY_PREFIX}:panel%20one:managed-cloud%3Aauto`,
  )
  assert.equal(
    buildActiveTerminalStorageKey({ panelKey: '   ', executorId: '' }),
    `${ACTIVE_TERMINAL_STORAGE_KEY_PREFIX}:panel:executor`,
  )
})

test('read, write, and clear active terminal id use the provided storage safely', () => {
  const { storage, values } = createMemoryStorage()
  const key = buildActiveTerminalStorageKey({ panelKey: 'panel-1', executorId: 'executor-1' })

  assert.equal(readStoredActiveTerminalId(key, storage), '')
  assert.equal(writeStoredActiveTerminalId(key, '  terminal-1  ', storage), true)
  assert.equal(values.get(key), 'terminal-1')
  assert.equal(readStoredActiveTerminalId(key, storage), 'terminal-1')

  // Writing an empty value removes the stored entry.
  assert.equal(writeStoredActiveTerminalId(key, '   ', storage), true)
  assert.equal(values.has(key), false)
  assert.equal(readStoredActiveTerminalId(key, storage), '')

  assert.equal(writeStoredActiveTerminalId(key, 'terminal-2', storage), true)
  assert.equal(clearStoredActiveTerminalId(key, storage), true)
  assert.equal(readStoredActiveTerminalId(key, storage), '')
})

test('active terminal storage helpers handle missing keys, missing storage, and storage errors', () => {
  const { storage } = createMemoryStorage()
  assert.equal(readStoredActiveTerminalId('', storage), '')
  assert.equal(writeStoredActiveTerminalId('', 'terminal-1', storage), false)
  assert.equal(clearStoredActiveTerminalId('', storage), false)
  assert.equal(readStoredActiveTerminalId('key', null), '')
  assert.equal(writeStoredActiveTerminalId('key', 'terminal-1', null), false)
  assert.equal(clearStoredActiveTerminalId('key', null), false)

  const throwingStorage: TerminalStorageLike = {
    getItem: () => {
      throw new Error('read failed')
    },
    setItem: () => {
      throw new Error('write failed')
    },
    removeItem: () => {
      throw new Error('remove failed')
    },
  }
  assert.equal(readStoredActiveTerminalId('key', throwingStorage), '')
  assert.equal(writeStoredActiveTerminalId('key', 'terminal-1', throwingStorage), false)
  assert.equal(clearStoredActiveTerminalId('key', throwingStorage), false)
})

test('resolveRestoredActiveTerminalId prefers current, then stored, then first available', () => {
  assert.equal(
    resolveRestoredActiveTerminalId({
      currentTerminalId: 'terminal-2',
      storedTerminalId: 'terminal-1',
      availableTerminalIds: ['terminal-1', 'terminal-2'],
    }),
    'terminal-2',
  )
  assert.equal(
    resolveRestoredActiveTerminalId({
      currentTerminalId: 'missing',
      storedTerminalId: 'terminal-1',
      availableTerminalIds: ['terminal-1', 'terminal-2'],
    }),
    'terminal-1',
  )
  assert.equal(
    resolveRestoredActiveTerminalId({
      currentTerminalId: 'missing',
      storedTerminalId: 'also-missing',
      availableTerminalIds: ['', 'terminal-2'],
    }),
    'terminal-2',
  )
  assert.equal(
    resolveRestoredActiveTerminalId({
      availableTerminalIds: [],
    }),
    '',
  )
})

test('execution terminal route state persists and restores open node terminal across refresh', () => {
  const { storage, values } = createMemoryStorage()

  assert.equal(readStoredExecutionTerminalExecutorId(storage), '')
  assert.equal(writeStoredExecutionTerminalExecutorId('  executor-1  ', storage), true)
  assert.equal(values.get(EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY), 'executor-1')
  assert.equal(readStoredExecutionTerminalExecutorId(storage), 'executor-1')

  // Search param wins over stored state after a refresh with explicit target.
  assert.equal(
    resolveExecutionTerminalExecutorId({ searchExecutorId: '  executor-search  ', storage }),
    'executor-search',
  )
  assert.equal(
    resolveExecutionTerminalExecutorId({ searchExecutorId: '   ', storage }),
    'executor-1',
  )
  assert.equal(
    resolveExecutionTerminalExecutorId({ storage }),
    'executor-1',
  )

  assert.equal(clearStoredExecutionTerminalExecutorId(storage), true)
  assert.equal(readStoredExecutionTerminalExecutorId(storage), '')
  assert.equal(
    resolveExecutionTerminalExecutorId({ storage }),
    '',
  )

  // Writing an empty executor also clears the stored target.
  assert.equal(writeStoredExecutionTerminalExecutorId('executor-2', storage), true)
  assert.equal(writeStoredExecutionTerminalExecutorId('   ', storage), true)
  assert.equal(values.has(EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY), false)

  // Unavailable and throwing storage fail closed.
  assert.equal(readStoredExecutionTerminalExecutorId(null), '')
  assert.equal(writeStoredExecutionTerminalExecutorId('executor-3', null), false)
  const throwingStorage = {
    getItem: () => {
      throw new Error('read failed')
    },
    setItem: () => {
      throw new Error('write failed')
    },
    removeItem: () => {
      throw new Error('remove failed')
    },
  }
  assert.equal(readStoredExecutionTerminalExecutorId(throwingStorage), '')
  assert.equal(writeStoredExecutionTerminalExecutorId('executor-3', throwingStorage), false)
  assert.equal(clearStoredExecutionTerminalExecutorId(throwingStorage), false)
})
