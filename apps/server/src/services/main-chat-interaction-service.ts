/**
 * [INPUT]: Authenticated main-chat session + interaction id + user decision.
 * [OUTPUT]: Forwarded executor interaction response and updated timeline interaction status.
 * [POS]: Control-plane boundary between main-chat approval UI/API and the worker pending-interaction wait.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { executorWsService } from '../control-plane/executor-ws-service'
import { publishMainChatEvent } from './main-chat-ws-service'
import {
  resolveMainChatInteractionDecisionStatus,
  resolveMainChatInteractionTarget,
  updateMainChatInteractionStatus,
} from './main-chat-interaction-registry'

export const respondToMainChatInteraction = (params: {
  sessionId: string
  interactionId: string
  decision: 'approve' | 'reject'
}) => {
  const target = resolveMainChatInteractionTarget({
    sessionId: params.sessionId,
    interactionId: params.interactionId,
  })
  if (!target) {
    return {
      ok: false as const,
      status: 404 as const,
      message: '该确认已结束或不存在。',
    }
  }

  const sent = executorWsService.sendAgentPromptInteractionResponse(target.executorId, {
    requestId: target.requestId,
    interactionId: params.interactionId,
    decision: params.decision,
  })
  if (!sent) {
    return {
      ok: false as const,
      status: 503 as const,
      message: '执行器当前未在线，无法回传确认结果。',
    }
  }

  const interaction = updateMainChatInteractionStatus({
    sessionId: params.sessionId,
    interactionId: params.interactionId,
    status: resolveMainChatInteractionDecisionStatus(params.decision),
  })
  if (interaction) {
    publishMainChatEvent(params.sessionId, 'interaction', { interaction })
  }

  return {
    ok: true as const,
    interaction,
  }
}
