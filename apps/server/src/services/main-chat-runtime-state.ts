// [INPUT]: 主聊天运行时状态输入
// [OUTPUT]: 状态快照与活跃执行查询
// [POS]: 主聊天运行时状态
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

const buildMainChatExecutionKey = (userId: string, sessionId: string) => {
  return `${userId}:${sessionId}`
}

const activeMainChatAbortControllers = new Map<string, AbortController>()
const activeMainChatSessionCounts = new Map<string, number>()

const retainActiveMainChatSession = (sessionId: string) => {
  activeMainChatSessionCounts.set(sessionId, (activeMainChatSessionCounts.get(sessionId) ?? 0) + 1)
}

const releaseActiveMainChatSession = (sessionId: string) => {
  const count = activeMainChatSessionCounts.get(sessionId) ?? 0
  if (count <= 1) {
    activeMainChatSessionCounts.delete(sessionId)
    return
  }
  activeMainChatSessionCounts.set(sessionId, count - 1)
}

export const isMainChatExecutionActive = (sessionId: string): boolean => {
  if (!sessionId) {
    return false
  }
  return (activeMainChatSessionCounts.get(sessionId) ?? 0) > 0
}

export const bindMainChatExecutionAbortSignal = (params: {
  userId: string
  sessionId: string
  upstreamSignal?: AbortSignal
}) => {
  const localController = new AbortController()
  const combinedController = new AbortController()
  const executionKey = buildMainChatExecutionKey(params.userId, params.sessionId)
  let cleanedUp = false

  const abortCombined = (reason?: unknown) => {
    if (!combinedController.signal.aborted) {
      combinedController.abort(reason)
    }
  }

  const handleLocalAbort = () => {
    abortCombined(localController.signal.reason)
  }

  const handleUpstreamAbort = () => {
    abortCombined(params.upstreamSignal?.reason)
  }

  localController.signal.addEventListener('abort', handleLocalAbort, { once: true })
  params.upstreamSignal?.addEventListener('abort', handleUpstreamAbort, { once: true })
  activeMainChatAbortControllers.set(executionKey, localController)
  retainActiveMainChatSession(params.sessionId)

  if (params.upstreamSignal?.aborted) {
    abortCombined(params.upstreamSignal.reason)
  }

  return {
    signal: combinedController.signal,
    cleanup() {
      if (cleanedUp) {
        return
      }
      cleanedUp = true
      localController.signal.removeEventListener('abort', handleLocalAbort)
      params.upstreamSignal?.removeEventListener('abort', handleUpstreamAbort)
      if (activeMainChatAbortControllers.get(executionKey) === localController) {
        activeMainChatAbortControllers.delete(executionKey)
      }
      releaseActiveMainChatSession(params.sessionId)
    },
  }
}

export const stopMainChatExecution = (params: {
  userId: string
  sessionId: string
}) => {
  const controller = activeMainChatAbortControllers.get(
    buildMainChatExecutionKey(params.userId, params.sessionId),
  )
  if (!controller) {
    return false
  }

  controller.abort('user_stop')
  return true
}
