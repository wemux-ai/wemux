/**
 * [INPUT]: Authenticated main-chat or workspace-session id + interaction id + user decision.
 * [OUTPUT]: Forwarded executor interaction response and updated timeline interaction status.
 * [POS]: Control-plane boundary between approval UI/API and the worker pending-interaction wait.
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
  /** 工作区会话时间线由调用方自行更新时关闭主聊天 WS 推送。 */
  publishInteractionEvent?: boolean
  sendInteractionResponse?: (
    executorId: string,
    payload: { requestId: string; interactionId: string; decision: 'approve' | 'reject' },
  ) => boolean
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

  const sendInteractionResponse = params.sendInteractionResponse
    ?? ((executorId, payload) => executorWsService.sendAgentPromptInteractionResponse(executorId, payload))
  const sent = sendInteractionResponse(target.executorId, {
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
  if (interaction && params.publishInteractionEvent !== false) {
    publishMainChatEvent(params.sessionId, 'interaction', { interaction })
  }

  return {
    ok: true as const,
    interaction,
  }
}
