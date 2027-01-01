// [INPUT]: Bot turn interruption outcomes (abort/timeout/model/network/worker) and executor offline transitions.
// [OUTPUT]: Redacted, structured bot_runtime_events rows through a never-throw diagnostics boundary.
// [POS]: Server-side diagnostic recorder for task #68; hooks live at chat orchestration and executor-registry boundaries.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  BotInterruptionReason,
  BotRuntimeEventRecord,
  BotRuntimeEventSurface,
  MainChatSession,
} from '@shared/types'
import { redactBotDiagnosticText } from '@shared/types'
import { isPostgresConfigured } from '../storage/postgres/db'
import { recordBotRuntimeEvent } from '../storage/postgres/bot-runtime-event-store'

export const mapAbortReasonToInterruptionReason = (abortReason?: string | null): BotInterruptionReason => {
  switch ((abortReason ?? '').trim()) {
    case 'user_stop':
      return 'user_cancel'
    case 'server_timeout':
      return 'timeout'
    case 'executor_disconnected':
    case 'executor_reconnect':
      return 'worker_offline'
    case 'control_plane_disconnect':
      return 'network_disconnect'
    case 'server_abort':
      return 'control_plane_abort'
    default:
      return 'unknown'
  }
}

export const mapMainChatFailureCategoryToReason = (
  category?: string | null,
  reasonCode?: string | null,
): BotInterruptionReason => {
  const normalizedCategory = (category ?? '').trim()
  const normalizedReason = (reasonCode ?? '').trim()
  if (normalizedCategory === 'aborted') {
    return mapAbortReasonToInterruptionReason(normalizedReason.replace(/^aborted:/, ''))
  }
  if (normalizedCategory === 'timeout') {
    return 'timeout'
  }
  if (normalizedCategory === 'network') {
    return 'network_disconnect'
  }
  if (normalizedCategory === 'executor_unavailable') {
    return 'worker_offline'
  }
  if (!normalizedCategory || (normalizedCategory === 'unknown' && (!normalizedReason || normalizedReason === 'unknown'))) {
    return 'unknown'
  }
  // Model-side failures: rate limit, invalid/missing key, unavailable model, image unsupported, HTTP 4xx/5xx, etc.
  return 'model_error'
}

export const mapNodeOfflineReason = (reasonRaw?: string | null): BotInterruptionReason => {
  const text = (reasonRaw ?? '').toLowerCase()
  if (text.includes('heartbeat') || text.includes('心跳')) {
    return 'heartbeat_timeout'
  }
  return 'worker_offline'
}

export const deriveNodeOfflineErrorCode = (reasonRaw?: string | null) => {
  const text = (reasonRaw ?? '').toLowerCase()
  if (text.includes('heartbeat') || text.includes('心跳')) {
    return 'heartbeat_timeout'
  }
  if (text.includes('websocket disconnected')) {
    return 'websocket_disconnected'
  }
  if (text.includes('websocket unavailable')) {
    return 'websocket_unavailable'
  }
  return 'worker_offline'
}

export const resolveMainChatInterruptionSurface = (
  session: Pick<MainChatSession, 'sourceChannel' | 'externalConversationId'>,
  override?: BotRuntimeEventSurface,
): BotRuntimeEventSurface => {
  if (override) {
    return override
  }
  if (session.externalConversationId?.trim().startsWith('agent-runtime:')) {
    return 'agent_event'
  }
  return session.sourceChannel ? 'channel' : 'main_chat'
}

const warnRecordFailure = (label: string, error: unknown, context: { reason?: string; kind?: string } = {}) => {
  console.warn(`[bot-diagnostics] ${label} failed`, JSON.stringify({
    reason: context.reason ?? 'unknown',
    kind: context.kind ?? 'unknown',
    errorName: error instanceof Error ? error.name : 'unknown',
  }))
}

export const recordBotInterruption = async (input: {
  occurredAt?: string
  reason: BotInterruptionReason
  surface: BotRuntimeEventSurface
  sessionId?: string | null
  botId?: string | null
  nodeId?: string | null
  executorName?: string | null
  requestId?: string | null
  taskId?: string | null
  workspaceId?: string | null
  ownerUserId?: string | null
  errorCode?: string | null
  /** Error/status text only — must not include conversation bodies, prompts, or secrets. */
  summary?: string
  metadata?: Record<string, unknown>
}): Promise<BotRuntimeEventRecord | null> => {
  if (!isPostgresConfigured()) {
    return null
  }
  try {
    return await recordBotRuntimeEvent({
      ...input,
      kind: 'interruption',
      summary: redactBotDiagnosticText(input.summary || input.errorCode || input.reason),
    })
  } catch (error) {
    warnRecordFailure('record interruption', error, { reason: input.reason, kind: 'interruption' })
    return null
  }
}

export const recordBotNodeOffline = async (input: {
  occurredAt?: string
  nodeId: string
  executorName?: string | null
  ownerUserId?: string | null
  reasonRaw?: string | null
  errorCode?: string | null
  summary?: string
  metadata?: Record<string, unknown>
}): Promise<BotRuntimeEventRecord | null> => {
  if (!isPostgresConfigured() || !input.nodeId?.trim()) {
    return null
  }
  const reason = mapNodeOfflineReason(input.reasonRaw)
  try {
    return await recordBotRuntimeEvent({
      occurredAt: input.occurredAt,
      kind: 'node_offline',
      reason,
      surface: 'worker',
      nodeId: input.nodeId,
      executorName: input.executorName,
      ownerUserId: input.ownerUserId,
      errorCode: input.errorCode || deriveNodeOfflineErrorCode(input.reasonRaw),
      summary: redactBotDiagnosticText(input.summary || input.reasonRaw || '节点已离线'),
      metadata: input.metadata,
    })
  } catch (error) {
    warnRecordFailure('record node offline', error, { reason, kind: 'node_offline' })
    return null
  }
}
