// [INPUT]: Session/task records and a resolved BotPlacementSnapshot.
// [OUTPUT]: Immutable helpers that persist botId + placement snapshot onto main-chat, workspace-session, and task metadata.
// [POS]: A3 attribution persistence helpers shared by chat/channel/workspace/event/task entry paths.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { BotPlacementSnapshot } from '@shared/bot-placement'
import type { AppState, MainChatSession, Task, WorkspaceSession } from '@shared/types'

export const withMainChatSessionPlacement = (
  session: MainChatSession,
  snapshot?: BotPlacementSnapshot | null,
): MainChatSession => {
  if (!snapshot) return session
  return {
    ...session,
    botId: snapshot.botId || session.botId || session.customAgentId,
    placement: snapshot,
  }
}

export const withMainChatStatePlacement = (
  state: AppState,
  sessionId: string | undefined,
  snapshot?: BotPlacementSnapshot | null,
): AppState => {
  if (!snapshot || !sessionId) return state
  let changed = false
  const mainChatSessions = state.mainChatSessions.map((session) => {
    if (session.id !== sessionId) return session
    changed = true
    return withMainChatSessionPlacement(session, snapshot)
  })
  return changed ? { ...state, mainChatSessions } : state
}

export const withWorkspaceSessionPlacement = (
  session: WorkspaceSession,
  snapshot?: BotPlacementSnapshot | null,
): WorkspaceSession => {
  if (!snapshot) return session
  return {
    ...session,
    placement: snapshot,
  }
}

export const withTaskPlacement = (
  task: Task,
  snapshot?: BotPlacementSnapshot | null,
  botId?: string | null,
): Task => {
  if (!snapshot) return task
  return {
    ...task,
    botId: snapshot.botId || botId?.trim() || task.botId || task.assigneeAgentId,
    placement: snapshot,
  }
}
