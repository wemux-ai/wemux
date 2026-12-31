// [INPUT]: Execution route terminalExecutorId search param and browser sessionStorage.
// [OUTPUT]: Safe persistence and resolution helpers for the execution node terminal auto-open target.
// [POS]: Route-level state helper so an open node terminal survives page refreshes without changing server contracts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY = 'wemux.execution.terminalExecutorId'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const getSessionStorage = (): StorageLike | null => {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    return window.sessionStorage ?? null
  } catch {
    return null
  }
}

const resolveStorage = (storage?: StorageLike | null): StorageLike | null => (
  storage === undefined ? getSessionStorage() : storage
)

export const readStoredExecutionTerminalExecutorId = (
  storage?: StorageLike | null,
): string => {
  const resolvedStorage = resolveStorage(storage)
  if (!resolvedStorage) {
    return ''
  }

  try {
    return resolvedStorage.getItem(EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY)?.trim() || ''
  } catch {
    return ''
  }
}

export const writeStoredExecutionTerminalExecutorId = (
  executorId?: string,
  storage?: StorageLike | null,
): boolean => {
  const resolvedStorage = resolveStorage(storage)
  if (!resolvedStorage) {
    return false
  }

  try {
    const normalized = executorId?.trim() || ''
    if (!normalized) {
      resolvedStorage.removeItem(EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY)
      return true
    }

    resolvedStorage.setItem(EXECUTION_TERMINAL_EXECUTOR_STORAGE_KEY, normalized)
    return true
  } catch {
    return false
  }
}

export const clearStoredExecutionTerminalExecutorId = (
  storage?: StorageLike | null,
): boolean => writeStoredExecutionTerminalExecutorId(undefined, storage)

export const resolveExecutionTerminalExecutorId = (params: {
  searchExecutorId?: string
  storage?: StorageLike | null
}): string => {
  const searchId = params.searchExecutorId?.trim() || ''
  if (searchId) {
    return searchId
  }

  return readStoredExecutionTerminalExecutorId(params.storage)
}
