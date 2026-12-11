/**
 * [INPUT]: Main-chat prompt lifecycle (requestId/executorId) and worker interaction.pending events.
 * [OUTPUT]: In-memory session -> pending interaction targets and status updates for approval responses.
 * [POS]: Main-chat interaction routing state; mirrors workspace timeline interaction semantics without persistence.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { ChatTimelineInteraction } from '@shared/timeline'

type MainChatInteractionRequest = {
  executorId: string
  requestId: string
  interactions: Map<string, ChatTimelineInteraction>
}

const sessionRequests = new Map<string, MainChatInteractionRequest>()

export const beginMainChatInteractionRequest = (params: {
  sessionId: string
  executorId: string
  requestId: string
}) => {
  const sessionId = params.sessionId.trim()
  if (!sessionId) {
    return
  }

  sessionRequests.set(sessionId, {
    executorId: params.executorId,
    requestId: params.requestId,
    interactions: new Map(),
  })
}

export const registerMainChatPendingInteraction = (params: {
  sessionId: string
  interaction: ChatTimelineInteraction
}) => {
  const sessionId = params.sessionId.trim()
  const request = sessionRequests.get(sessionId)
  if (!request) {
    return
  }

  request.interactions.set(params.interaction.id, params.interaction)
}

export const resolveMainChatInteractionTarget = (params: {
  sessionId: string
  interactionId: string
}) => {
  const request = sessionRequests.get(params.sessionId.trim())
  const interaction = request?.interactions.get(params.interactionId.trim())
  if (!request || !interaction) {
    return null
  }

  return {
    executorId: request.executorId,
    requestId: request.requestId,
    interaction,
  }
}

export const updateMainChatInteractionStatus = (params: {
  sessionId: string
  interactionId: string
  status: Extract<ChatTimelineInteraction['status'], 'answered' | 'cancelled'>
}) => {
  const request = sessionRequests.get(params.sessionId.trim())
  const interaction = request?.interactions.get(params.interactionId.trim())
  if (!request || !interaction) {
    return null
  }

  const nextInteraction: ChatTimelineInteraction = {
    ...interaction,
    status: params.status,
  }
  request.interactions.set(nextInteraction.id, nextInteraction)
  return nextInteraction
}

export const clearMainChatInteractionRequest = (params: {
  sessionId: string
  requestId?: string
}) => {
  const sessionId = params.sessionId.trim()
  const request = sessionRequests.get(sessionId)
  if (!request) {
    return
  }

  if (params.requestId && request.requestId !== params.requestId) {
    return
  }

  sessionRequests.delete(sessionId)
}

export const resolveMainChatInteractionDecisionStatus = (
  decision: 'approve' | 'reject',
): Extract<ChatTimelineInteraction['status'], 'answered' | 'cancelled'> => {
  return decision === 'approve' ? 'answered' : 'cancelled'
}

export const clearMainChatInteractionRegistryForTests = () => {
  sessionRequests.clear()
}
