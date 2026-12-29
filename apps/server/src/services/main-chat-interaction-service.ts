/**
 * [INPUT]: Authenticated main-chat or workspace-session id + interaction id + user decision.
 * [OUTPUT]: Forwarded executor interaction response and updated timeline interaction status.
 * [POS]: Control-plane boundary between approval UI/API and the worker pending-interaction wait.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { executorWsService } from '../control-plane/executor-ws-service'
import { computerApprovalService, type ComputerApprovalService } from './computer-approval-service'
import { publishMainChatEvent } from './main-chat-ws-service'
import {
  resolveMainChatInteractionDecisionStatus,
  resolveMainChatInteractionTarget,
  updateMainChatInteractionStatus,
} from './main-chat-interaction-registry'

export const respondToMainChatInteraction = async (params: {
  sessionId: string
  interactionId: string
  decision: 'approve' | 'reject'
  userId?: string
  /** 工作区会话时间线由调用方自行更新时关闭主聊天 WS 推送。 */
  publishInteractionEvent?: boolean
  sendInteractionResponse?: (
    executorId: string,
    payload: { requestId: string; interactionId: string; decision: 'approve' | 'reject' },
  ) => boolean
  approvalService?: Pick<ComputerApprovalService, 'resolveApproval'>
}) => {
  const target = resolveMainChatInteractionTarget({
    sessionId: params.sessionId,
    interactionId: params.interactionId,
  })
  if (!target) {
    const approvals = params.approvalService ?? computerApprovalService
    const computerApproval = await approvals.resolveApproval({
      interactionId: params.interactionId,
      decision: params.decision,
      userId: params.userId,
    })
    if (computerApproval.ok) {
      return {
        ok: true as const,
        interaction: {
          id: computerApproval.record.interactionId,
          type: 'permission' as const,
          status: params.decision === 'approve' ? 'answered' as const : 'cancelled' as const,
          title: computerApproval.record.title,
          prompt: computerApproval.record.prompt,
          provider: 'wemux-computer',
          toolName: computerApproval.record.tool,
        },
      }
    }
    if (!computerApproval.ok && computerApproval.reason === 'forbidden') {
      return {
        ok: false as const,
        status: 403 as const,
        message: '当前用户无权处理该电脑操作审批。',
      }
    }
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
