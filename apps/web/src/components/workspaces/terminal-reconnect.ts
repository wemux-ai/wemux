// [INPUT]: Terminal reconnect attempt numbers, panel/executor identity, and browser session storage.
// [OUTPUT]: Deterministic reconnect backoff delays, safe sessionStorage helpers, and restored active terminal resolution.
// [POS]: Shared terminal reconnect and persistence logic used by WorkspaceTerminalPanel without DOM side effects.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const TERMINAL_RECONNECT_BASE_DELAY_MS = 1_000
export const TERMINAL_RECONNECT_MAX_DELAY_MS = 15_000
export const ACTIVE_TERMINAL_STORAGE_KEY_PREFIX = 'wemux.terminal.active-pane'

export type TerminalStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const resolveTerminalReconnectDelayMs = (attempt: number): number => {
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0
  const delay = TERMINAL_RECONNECT_BASE_DELAY_MS * (2 ** Math.min(normalizedAttempt, 10))
  return Math.min(TERMINAL_RECONNECT_MAX_DELAY_MS, delay)
}

export const buildActiveTerminalStorageKey = (params: {
  panelKey: string
  executorId?: string
}) => {
  const panelKey = params.panelKey?.trim() || 'panel'
  const executorId = params.executorId?.trim() || 'executor'
  return `${ACTIVE_TERMINAL_STORAGE_KEY_PREFIX}:${encodeURIComponent(panelKey)}:${encodeURIComponent(executorId)}`
}

const getDefaultSessionStorage = (): TerminalStorageLike | null => {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    return window.sessionStorage ?? null
  } catch {
    return null
  }
}

const resolveStorage = (storage?: TerminalStorageLike | null): TerminalStorageLike | null => (
  storage === undefined ? getDefaultSessionStorage() : storage
)

export const readStoredActiveTerminalId = (
  key: string,
  storage?: TerminalStorageLike | null,
): string => {
  if (!key) {
    return ''
  }

  const resolvedStorage = resolveStorage(storage)
  if (!resolvedStorage) {
    return ''
  }

  try {
    return resolvedStorage.getItem(key)?.trim() || ''
  } catch {
    return ''
  }
}

export const writeStoredActiveTerminalId = (
  key: string,
  terminalId: string,
  storage?: TerminalStorageLike | null,
): boolean => {
  if (!key) {
    return false
  }

  const resolvedStorage = resolveStorage(storage)
  if (!resolvedStorage) {
    return false
  }

  const normalizedTerminalId = terminalId.trim()
  try {
    if (!normalizedTerminalId) {
      resolvedStorage.removeItem(key)
      return true
    }

    resolvedStorage.setItem(key, normalizedTerminalId)
    return true
  } catch {
    return false
  }
}

export const clearStoredActiveTerminalId = (
  key: string,
  storage?: TerminalStorageLike | null,
): boolean => {
  if (!key) {
    return false
  }

  const resolvedStorage = resolveStorage(storage)
  if (!resolvedStorage) {
    return false
  }

  try {
    resolvedStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export const resolveRestoredActiveTerminalId = (params: {
  storedTerminalId?: string
  currentTerminalId?: string
  availableTerminalIds: string[]
}): string => {
  const available = params.availableTerminalIds.filter(Boolean)
  const currentTerminalId = params.currentTerminalId?.trim() || ''
  if (currentTerminalId && available.includes(currentTerminalId)) {
    return currentTerminalId
  }

  const storedTerminalId = params.storedTerminalId?.trim() || ''
  if (storedTerminalId && available.includes(storedTerminalId)) {
    return storedTerminalId
  }

  return available[0] || ''
}
