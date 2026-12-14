/**
 * [INPUT]: Workspace-session interaction respond decisions (sessionId + interactionId + answered/cancelled).
 * [OUTPUT]: In-memory decision map plus helpers that overlay decisions onto timeline/history interaction events.
 * [POS]: Bridges the gap between the transient main-chat interaction registry and workspace history persistence.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { ChatTimelineEvent, ChatTimelineInteraction } from '@shared/timeline'
import type { WorkspaceSessionEventRecord } from '@shared/workspace-session-history'

type WorkspaceInteractionDecisionStatus = Extract<ChatTimelineInteraction['status'], 'answered' | 'cancelled'>

/** Keep the cache bounded; entries are keyed by unique interaction ids. */
const MAX_REMEMBERED_DECISIONS = 1000
const decisions = new Map<string, WorkspaceInteractionDecisionStatus>()

const buildWorkspaceInteractionDecisionKey = (sessionId: string, interactionId: string) => {
  return `${sessionId.trim()}:${interactionId.trim()}`
}

export const rememberWorkspaceInteractionDecision = (params: {
  sessionId: string
  interactionId: string
  status: WorkspaceInteractionDecisionStatus
}) => {
  const sessionId = params.sessionId.trim()
  const interactionId = params.interactionId.trim()
  if (!sessionId || !interactionId) {
    return
  }

  const key = buildWorkspaceInteractionDecisionKey(sessionId, interactionId)
  decisions.delete(key)
  decisions.set(key, params.status)

  while (decisions.size > MAX_REMEMBERED_DECISIONS) {
    const oldestKey = decisions.keys().next().value
    if (typeof oldestKey !== 'string') {
      return
    }
    decisions.delete(oldestKey)
  }
}

export const resolveWorkspaceInteractionDecision = (params: {
  sessionId: string
  interactionId: string
}) => {
  const sessionId = params.sessionId.trim()
  const interactionId = params.interactionId.trim()
  if (!sessionId || !interactionId) {
    return undefined
  }

  return decisions.get(buildWorkspaceInteractionDecisionKey(sessionId, interactionId))
}

/** Overlay answered/cancelled decisions onto live timeline events before they are published or persisted. */
export const applyWorkspaceInteractionDecisionsToTimeline = (
  sessionId: string,
  events: ChatTimelineEvent[],
): ChatTimelineEvent[] => {
  if (!sessionId.trim() || events.length === 0 || decisions.size === 0) {
    return events
  }

  let changed = false
  const nextEvents = events.map((event) => {
    if (event.kind !== 'interaction') {
      return event
    }

    const status = resolveWorkspaceInteractionDecision({
      sessionId,
      interactionId: event.interaction.id,
    })
    if (!status || status === event.interaction.status) {
      return event
    }

    changed = true
    return {
      ...event,
      interaction: {
        ...event.interaction,
        status,
      },
    }
  })

  return changed ? nextEvents : events
}

/** Overlay decided statuses onto persisted history events so refreshes never resurrect a stale pending interaction. */
export const applyWorkspaceInteractionDecisionsToHistoryEvents = (
  sessionId: string,
  events: WorkspaceSessionEventRecord[],
): WorkspaceSessionEventRecord[] => {
  if (!sessionId.trim() || events.length === 0 || decisions.size === 0) {
    return events
  }

  let changed = false
  const nextEvents = events.map((event) => {
    if (event.kind !== 'interaction') {
      return event
    }

    const status = resolveWorkspaceInteractionDecision({
      sessionId,
      interactionId: event.payload.interaction.id,
    })
    if (!status || status === event.payload.interaction.status) {
      return event
    }

    changed = true
    return {
      ...event,
      payload: {
        ...event.payload,
        interaction: {
          ...event.payload.interaction,
          status,
        },
      },
    }
  })

  return changed ? nextEvents : events
}

export const clearWorkspaceInteractionDecisionsForTests = () => {
  decisions.clear()
}
