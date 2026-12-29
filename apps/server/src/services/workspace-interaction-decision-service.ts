/**
 * [INPUT]: Workspace-session interaction respond decision from the approval UI/API.
 * [OUTPUT]: Remembered decision plus persisted history payload update and live history event publish.
 * [POS]: Workspace-session side of interaction responses; keeps approved/rejected status durable after refresh.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { ChatTimelineInteraction } from '@shared/timeline'
import { isPostgresConfigured } from '../storage/postgres/db'
import { updateWorkspaceSessionInteractionStatus } from '../storage/postgres/workspace-session-history-store'
import { rememberWorkspaceInteractionDecision } from './workspace-interaction-decisions'
import { publishWorkspaceSessionHistoryEvent } from './workspace-session-history-ws-service'

type WorkspaceInteractionDecisionStatus = Extract<ChatTimelineInteraction['status'], 'answered' | 'cancelled'>

export const recordWorkspaceInteractionDecision = async (params: {
  workspaceSessionId: string
  interactionId: string
  status: WorkspaceInteractionDecisionStatus
}) => {
  rememberWorkspaceInteractionDecision({
    sessionId: params.workspaceSessionId,
    interactionId: params.interactionId,
    status: params.status,
  })

  if (!isPostgresConfigured()) {
    return
  }

  try {
    const updatedEvents = await updateWorkspaceSessionInteractionStatus({
      sessionId: params.workspaceSessionId,
      interactionId: params.interactionId,
      status: params.status,
    })
    for (const event of updatedEvents) {
      publishWorkspaceSessionHistoryEvent(params.workspaceSessionId, event)
    }
  } catch (error) {
    // The turn-end persist path still receives the remembered decision, so the response itself must not fail.
    console.error('[workspace-interaction] failed to update persisted interaction status', JSON.stringify({
      workspaceSessionId: params.workspaceSessionId,
      interactionId: params.interactionId,
      status: params.status,
      error: error instanceof Error ? error.message : String(error),
    }))
  }
}
