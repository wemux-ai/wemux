// [INPUT]: Agent ownership, external-conversation identity, main-chat state, and visible executors.
// [OUTPUT]: One reusable external-channel main-chat session bound to a currently usable executor.
// [POS]: Shared channel session coordinator; resolves Bot placement through bot-placement-service before main-chat execution.
// [PROTOCOL]: Update this header when changing responsibilities, then check AGENTS.md.
import type { AppState, ExecutorRecord, MainChatSession } from '@shared/types'
import { readCustomAgentConfig } from '@shared/custom-agent'
import { isManagedCloudAutoExecutorId } from '@shared/managed-cloud'
import { listVisibleExecutorsForUser } from '../control-plane/collaboration'
import { executorRegistry } from '../control-plane/executor-registry'
import { getAllUsers } from '../repositories/auth'
import type { AgentRecord } from '../repositories/agent'
import { createMainChatSession } from '../routes/project-main-chat'
import { resolveNewMainChatSessionDefaults } from '../routes/project-main-chat-session'
import { botPlacementService, type BotExecutionPlacementResult, type BotPlacementService } from './bot-placement-service'
import { withMainChatSessionPlacement } from './bot-session-attribution'

const trimString = (value?: string | null) => value?.trim() || undefined

export const resolveAgentChannelExecutorId = (
  executors: Array<Pick<ExecutorRecord, 'executorId' | 'status'>>,
  preferredExecutorIds: Array<string | null | undefined>,
) => {
  const preferredIds = preferredExecutorIds.map(trimString).filter((value): value is string => Boolean(value))
  // Keep an already-fixed visible node. Do not substitute another online node or cloud auto.
  for (const executorId of preferredIds) {
    if (isManagedCloudAutoExecutorId(executorId)) {
      continue
    }
    const match = executors.find((executor) => executor.executorId === executorId)
    if (match) {
      return match.executorId
    }
  }
  return undefined
}

const updateSession = (
  session: MainChatSession,
  params: {
    title: string
    sourceChannel: 'telegram' | 'feishu' | 'wechat' | 'discord' | 'slack' | 'wecom' | 'whatsapp' | 'dingtalk'
    externalConversationId: string
    externalUserId?: string
    externalChatId?: string
    externalThreadId?: string
    executorId?: string
    placement?: MainChatSession['placement']
  },
) => {
  const nextTitle = (session.messages?.length ?? 0) > 0 ? session.title : params.title

  return {
    ...session,
    title: nextTitle,
    sourceChannel: params.sourceChannel,
    externalConversationId: params.externalConversationId,
    externalUserId: trimString(params.externalUserId) || session.externalUserId,
    externalChatId: trimString(params.externalChatId) || session.externalChatId,
    externalThreadId: trimString(params.externalThreadId) || session.externalThreadId,
    executorId: trimString(params.executorId),
    ...(params.placement ? { placement: params.placement, botId: params.placement.botId } : {}),
  }
}

const replaceSession = (state: AppState, sessionId: string, session: MainChatSession) => {
  const sessions = state.mainChatSessions.map((item) => (item.id === sessionId ? session : item))
  return {
    ...state,
    mainChatSessions: sessions,
  }
}

export const resolveAgentChannelActingUserId = (params: {
  agentOwnerUserId?: string | null
  defaultExecutorOwnerUserId?: string | null
  fallbackUserId?: string | null
  ownerCanUseDefaultExecutor: boolean
}) => {
  const agentOwnerUserId = trimString(params.agentOwnerUserId)
  const defaultExecutorOwnerUserId = trimString(params.defaultExecutorOwnerUserId)
  if (defaultExecutorOwnerUserId && !params.ownerCanUseDefaultExecutor) {
    return defaultExecutorOwnerUserId
  }

  return agentOwnerUserId || defaultExecutorOwnerUserId || trimString(params.fallbackUserId) || null
}

export const resolveAgentOwnerUserId = (agent: Pick<AgentRecord, 'ownerUserId' | 'config'>) => {
  const ownerUserId = trimString(agent.ownerUserId)
  const defaultExecutorId = readCustomAgentConfig(agent.config).defaultExecutorId.trim()
  // 官方云节点（auto）视为 owner 可用：执行时按需分配
  const usesManagedCloudDefault = isManagedCloudAutoExecutorId(defaultExecutorId)
  const defaultExecutor = !usesManagedCloudDefault && defaultExecutorId
    ? executorRegistry.listExecutorsWithPresence().find((executor) => executor.executorId === defaultExecutorId)
    : undefined
  const ownerCanUseDefaultExecutor = usesManagedCloudDefault || Boolean(
    ownerUserId
    && defaultExecutorId
    && listVisibleExecutorsForUser(ownerUserId).some((executor) => executor.executorId === defaultExecutorId),
  )

  return resolveAgentChannelActingUserId({
    agentOwnerUserId: ownerUserId,
    defaultExecutorOwnerUserId: defaultExecutor?.ownerUserId,
    fallbackUserId: getAllUsers()[0]?.id,
    ownerCanUseDefaultExecutor: !defaultExecutorId || ownerCanUseDefaultExecutor,
  })
}

export const findAgentChannelSession = (
  sessions: MainChatSession[],
  params: {
    agentId: string
    sourceChannel: 'telegram' | 'feishu' | 'wechat' | 'discord' | 'slack' | 'wecom' | 'whatsapp' | 'dingtalk'
    externalConversationId: string
    workspaceId?: string
  },
) => {
  const workspaceId = params.workspaceId?.trim() || undefined
  return sessions.find((session) => (
    session.customAgentId === params.agentId
    && session.sourceChannel === params.sourceChannel
    && session.externalConversationId === params.externalConversationId
    && (session.workspaceId?.trim() || undefined) === workspaceId
  ))
}

export const resolveAgentChannelSessionPlacement = async (
  params: {
    ownerUserId: string
    agentId: string
    workspaceId?: string | null
    existingExecutorId?: string | null
    sourceChannel?: MainChatSession['sourceChannel']
    sessionId?: string | null
    externalConversationId?: string | null
  },
  deps?: { placementService?: BotPlacementService },
): Promise<BotExecutionPlacementResult> => {
  const placementService = deps?.placementService ?? botPlacementService
  return placementService.resolveBotExecutionPlacement({
    ownerUserId: params.ownerUserId,
    botId: params.agentId,
    workItemKind: 'chat-turn',
    sessionExecutorId: params.existingExecutorId?.trim() || null,
    workspaceId: params.workspaceId?.trim() || null,
    attribution: {
      entry: 'channel',
      workItemKind: 'chat-turn',
      ...(params.sessionId ? { workItemId: params.sessionId, conversationId: params.sessionId } : {}),
      ...(params.externalConversationId ? { channelBindingId: params.externalConversationId } : {}),
      ...(params.workspaceId?.trim() ? { workspaceId: params.workspaceId.trim() } : {}),
    },
  })
}

export const ensureAgentChannelSession = async (params: {
  state: AppState
  agentId: string
  ownerUserId: string
  workspaceId?: string
  title: string
  sourceChannel: 'telegram' | 'feishu' | 'wechat' | 'discord' | 'slack' | 'wecom' | 'whatsapp' | 'dingtalk'
  externalConversationId: string
  externalUserId?: string
  externalChatId?: string
  externalThreadId?: string
}, deps?: { placementService?: BotPlacementService }) => {
  const workspaceId = params.workspaceId?.trim() || undefined
  const existingSession = findAgentChannelSession(params.state.mainChatSessions, {
    agentId: params.agentId,
    sourceChannel: params.sourceChannel,
    externalConversationId: params.externalConversationId,
    workspaceId,
  })
  const defaults = resolveNewMainChatSessionDefaults({
    sessions: params.state.mainChatSessions,
    selectedSessionId: params.state.selectedMainChatSessionId,
    customAgentId: params.agentId,
  })
  const placement = await resolveAgentChannelSessionPlacement({
    ownerUserId: params.ownerUserId,
    agentId: params.agentId,
    workspaceId,
    existingExecutorId: existingSession?.executorId,
    sourceChannel: params.sourceChannel,
    sessionId: existingSession?.id,
    externalConversationId: params.externalConversationId,
  }, deps)
  const executorId = placement.ok
    ? placement.executorId
    : existingSession?.executorId?.trim() || undefined

  if (existingSession) {
    const nextSession = updateSession(existingSession, {
      ...params,
      executorId,
      placement: placement.ok ? placement.snapshot : existingSession.placement,
    })

    return {
      state: replaceSession(params.state, existingSession.id, nextSession),
      session: nextSession,
      executorId: nextSession.executorId,
      placement,
    }
  }

  const session: MainChatSession = withMainChatSessionPlacement(createMainChatSession(params.title, {
    ownerUserId: params.ownerUserId,
    customAgentId: params.agentId,
    workspaceId,
    executionModel: defaults.executionModel,
    sourceChannel: params.sourceChannel,
    externalConversationId: params.externalConversationId,
    externalUserId: params.externalUserId,
    externalChatId: params.externalChatId,
    externalThreadId: params.externalThreadId,
  }), placement.ok ? placement.snapshot : null)
  session.executorId = executorId

  const selectedSessionId = params.state.selectedMainChatSessionId || session.id
  const selectedSession = params.state.mainChatSessions.find((item) => item.id === selectedSessionId)

  return {
    state: {
      ...params.state,
      mainChatSessions: [session, ...params.state.mainChatSessions],
      selectedMainChatSessionId: selectedSessionId,
    },
    session,
    executorId,
    placement,
  }
}
