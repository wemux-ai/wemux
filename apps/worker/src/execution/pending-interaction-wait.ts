/**
 * [INPUT]: Worker prompt requestId / interactionId, abort signal, and control-plane decision responses.
 * [OUTPUT]: Per-prompt pending interaction registry with approve/reject waits and prompt-end cleanup.
 * [POS]: Worker execution primitive that lets runners pause until the user answers an approval request.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { toAbortError } from './agent-runner-shared'

export type PendingInteractionDecision = 'approved' | 'rejected'

type PendingInteractionEntry = {
  resolve: (decision: PendingInteractionDecision) => void
  reject: (error: Error) => void
  cleanup: () => void
}

const pendingInteractions = new Map<string, Map<string, PendingInteractionEntry>>()

const getRequestScope = (requestId: string, create: boolean) => {
  const scoped = pendingInteractions.get(requestId)
  if (scoped || !create) {
    return scoped
  }

  const nextScope = new Map<string, PendingInteractionEntry>()
  pendingInteractions.set(requestId, nextScope)
  return nextScope
}

const removeEntry = (requestId: string, interactionId: string) => {
  const scope = getRequestScope(requestId, false)
  if (!scope) {
    return
  }

  scope.delete(interactionId)
  if (scope.size === 0) {
    pendingInteractions.delete(requestId)
  }
}

/**
 * Wait until the control plane forwards the user's decision for one interaction.
 * Abort rejects immediately so a stopped prompt never keeps the runtime hanging.
 */
export const waitForDecision = (params: {
  requestId: string
  interactionId: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<PendingInteractionDecision> => {
  const requestId = params.requestId.trim()
  const interactionId = params.interactionId.trim()
  if (!requestId || !interactionId) {
    return Promise.reject(new Error('等待用户确认需要 requestId 与 interactionId。'))
  }

  if (params.signal?.aborted) {
    return Promise.reject(toAbortError(params.signal))
  }

  return new Promise<PendingInteractionDecision>((resolve, reject) => {
    const scope = getRequestScope(requestId, true)!
    const previous = scope.get(interactionId)
    previous?.reject(new Error('新的确认请求替换了旧的等待。'))

    let settled = false
    const settle = (fn: () => void) => {
      if (settled) {
        return
      }
      settled = true
      removeEntry(requestId, interactionId)
      fn()
    }

    const timer = typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? setTimeout(() => {
          settle(() => reject(new Error('等待用户确认超时。')))
        }, params.timeoutMs)
      : undefined
    timer?.unref?.()

    const onAbort = () => {
      settle(() => reject(toAbortError(params.signal)))
    }

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
      }
      params.signal?.removeEventListener('abort', onAbort)
    }

    scope.set(interactionId, {
      resolve: (decision) => {
        settle(() => {
          cleanup()
          resolve(decision)
        })
      },
      reject: (error) => {
        settle(() => {
          cleanup()
          reject(error)
        })
      },
      cleanup,
    })

    params.signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const resolveDecision = (params: {
  requestId: string
  interactionId: string
  decision: 'approve' | 'reject'
}) => {
  const requestId = params.requestId.trim()
  const interactionId = params.interactionId.trim()
  if (!requestId || !interactionId) {
    return false
  }

  const entry = getRequestScope(requestId, false)?.get(interactionId)
  if (!entry) {
    return false
  }

  entry.resolve(params.decision === 'approve' ? 'approved' : 'rejected')
  return true
}

/** Prompt finished/cancelled: unblock or fail any waiters and drop all per-prompt state. */
export const clearPromptInteractions = (requestId: string) => {
  const normalized = requestId.trim()
  if (!normalized) {
    return
  }

  const scope = pendingInteractions.get(normalized)
  if (!scope) {
    return
  }

  pendingInteractions.delete(normalized)
  for (const entry of scope.values()) {
    entry.reject(new Error('会话已结束，等待中的确认已取消。'))
  }
}

export const clearAllPendingInteractionsForTest = () => {
  for (const scope of pendingInteractions.values()) {
    for (const entry of scope.values()) {
      entry.cleanup()
    }
  }
  pendingInteractions.clear()
}
