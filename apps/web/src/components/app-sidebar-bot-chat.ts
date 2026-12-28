// [INPUT]: Workspace-scoped Bot catalog, mainChatSessions, owner-wide primary Bot id, current user and workspace.
// [OUTPUT]: Accessible Bot chat entries (Bot + visible sessions), active Bot/session state, and persisted group expand preference helpers.
// [POS]: Pure view-model helper for the sidebar Bot chat collapsible group; UI lives in app-sidebar-bot-chat-section.tsx.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { isCustomAgentEnabled, isCustomAgentVisibleInWorkspace, readCustomAgentConfig, resolvePrimaryAgentId } from '@shared/custom-agent'
import { isMainChatSessionVisibleInWorkspace, sortMainChatSessions } from '@shared/main-chat-session'
import type { MainChatSession } from '@shared/types'
import type { AgentRecord } from '../lib/api'

export const SIDEBAR_BOT_CHAT_EXPANDED_STORAGE_KEY = 'vibemux.sidebar.botChatGroup.expanded'
export const DEFAULT_SIDEBAR_BOT_CHAT_EXPANDED = true

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

const resolveStorage = (storage?: StorageLike | null): StorageLike | null => {
  if (storage !== undefined) {
    return storage
  }

  if (typeof window === 'undefined') {
    return null
  }

  return window.localStorage
}

export const parseSidebarBotChatExpanded = (raw: string | null | undefined): boolean => {
  if (raw === 'false') return false
  if (raw === 'true') return true
  return DEFAULT_SIDEBAR_BOT_CHAT_EXPANDED
}

export const readSidebarBotChatExpanded = (storage?: StorageLike | null): boolean => {
  try {
    return parseSidebarBotChatExpanded(resolveStorage(storage)?.getItem(SIDEBAR_BOT_CHAT_EXPANDED_STORAGE_KEY))
  } catch {
    return DEFAULT_SIDEBAR_BOT_CHAT_EXPANDED
  }
}

export const writeSidebarBotChatExpanded = (expanded: boolean, storage?: StorageLike | null) => {
  try {
    resolveStorage(storage)?.setItem(SIDEBAR_BOT_CHAT_EXPANDED_STORAGE_KEY, expanded ? 'true' : 'false')
  } catch {
    // Storage can be unavailable (private mode / SSR); expand state is non-critical.
  }
}

export type SidebarBotChatSession = {
  id: string
  agentId: string
  title: string
  preview: string
  updatedAt: string
  pinned: boolean
  running: boolean
}

export type SidebarBotChatEntry = {
  id: string
  name: string
  role: string
  avatarUrl: string
  isPrimary: boolean
  isEnabled: boolean
  canCreateSession: boolean
  sessions: SidebarBotChatSession[]
}

const normalizeId = (value?: string | null) => value?.trim() || ''

const isMainAgentRecord = (agent: Pick<AgentRecord, 'type'>) => agent.type.trim().toLowerCase() === 'main'

const formatSessionPreview = (session: MainChatSession) => {
  const latestMessage = [...(session.messages ?? [])]
    .reverse()
    .find((message) => (message.role === 'user' || message.role === 'assistant') && message.content.trim().length > 0)
  const raw = session.latestMessagePreview?.trim()
    || latestMessage?.content.replace(/\s+/g, ' ').trim()
    || ''
  return raw.length > 100 ? `${raw.slice(0, 100).trimEnd()}...` : raw
}

const resolveHistoricalAgentName = (sessions: readonly MainChatSession[], agentId: string) => {
  const title = sessions
    .find((session) => normalizeId(session.customAgentId) === agentId)
    ?.title
    ?.trim()
  if (title) {
    const extracted = title.replace(/^来自\s*/, '').replace(/的?消息\s*$/, '').trim()
    if (extracted) return extracted
  }
  return agentId
}

const sortSidebarSessions = (sessions: MainChatSession[]) => {
  const sorted = sortMainChatSessions(
    [...sessions].sort((left, right) => {
      const updatedCompare = (right.updatedAt || '').localeCompare(left.updatedAt || '')
      if (updatedCompare !== 0) return updatedCompare
      const createdCompare = (right.createdAt || '').localeCompare(left.createdAt || '')
      if (createdCompare !== 0) return createdCompare
      return left.id.localeCompare(right.id)
    }),
  )
  return sorted
}

const toSidebarSession = (session: MainChatSession, fallbackAgentId: string): SidebarBotChatSession => ({
  id: session.id,
  agentId: normalizeId(session.customAgentId) || fallbackAgentId,
  title: session.title?.trim() || '',
  preview: formatSessionPreview(session),
  updatedAt: session.updatedAt || session.createdAt || '',
  pinned: Boolean(session.pinnedAt?.trim()),
  running: session.agentRunningStatus === 'thinking' || session.agentRunningStatus === 'executing',
})

export const buildSidebarBotChatEntries = (params: {
  agents: readonly AgentRecord[]
  sessions: readonly MainChatSession[]
  primaryAgentId?: string
  currentUserId?: string
  workspaceId?: string
}): SidebarBotChatEntry[] => {
  const currentUserId = normalizeId(params.currentUserId)
  const workspaceId = normalizeId(params.workspaceId)

  // Server already scopes /api/agents to the current account; re-check workspace/account visibility
  // defensively once the viewer is known so private or out-of-workspace Bots never leak in.
  const uniqueAgents: AgentRecord[] = []
  const seenAgentIds = new Set<string>()
  for (const agent of params.agents) {
    const agentId = normalizeId(agent.id)
    if (!agentId || seenAgentIds.has(agentId) || isMainAgentRecord(agent)) continue
    const config = readCustomAgentConfig(agent.config)
    if (
      currentUserId
      && !isCustomAgentVisibleInWorkspace(config, {
        userId: currentUserId,
        ownerUserId: agent.ownerUserId,
        workspaceId: workspaceId || undefined,
      })
    ) {
      continue
    }
    seenAgentIds.add(agentId)
    uniqueAgents.push(agent)
  }

  const primaryAgentId = normalizeId(params.primaryAgentId) || resolvePrimaryAgentId(uniqueAgents)
  const knownAgentIds = new Set(uniqueAgents.map((agent) => normalizeId(agent.id)))
  const isAgentEnabled = (agent: AgentRecord) => isCustomAgentEnabled(readCustomAgentConfig(agent.config))

  const visibleSessions = sortSidebarSessions(
    params.sessions.filter((session) => {
      if (!isMainChatSessionVisibleInWorkspace(session, workspaceId || undefined)) {
        return false
      }
      const sessionAgentId = normalizeId(session.customAgentId)
      if (!sessionAgentId) {
        // Legacy org-level sessions created before per-Bot sessions belong to the primary Bot.
        return Boolean(primaryAgentId)
      }
      if (knownAgentIds.has(sessionAgentId)) {
        return true
      }
      // Historical/external Bot sessions stay visible only when owned by the current viewer.
      return Boolean(currentUserId && normalizeId(session.ownerUserId) === currentUserId)
    }),
  )

  const sessionsByAgentId = new Map<string, MainChatSession[]>()
  const unknownAgentIds: string[] = []
  const unknownAgentIdSet = new Set<string>()
  for (const session of visibleSessions) {
    const sessionAgentId = normalizeId(session.customAgentId) || primaryAgentId
    if (!sessionAgentId) continue
    sessionsByAgentId.set(sessionAgentId, [...(sessionsByAgentId.get(sessionAgentId) ?? []), session])
    if (!knownAgentIds.has(sessionAgentId) && !unknownAgentIdSet.has(sessionAgentId)) {
      unknownAgentIdSet.add(sessionAgentId)
      unknownAgentIds.push(sessionAgentId)
    }
  }

  const enabledAgents = uniqueAgents
    .filter(isAgentEnabled)
    .sort((left, right) => {
      const leftPrimary = normalizeId(left.id) === primaryAgentId
      const rightPrimary = normalizeId(right.id) === primaryAgentId
      if (leftPrimary !== rightPrimary) return leftPrimary ? -1 : 1
      return 0
    })
  const historicalAgents = uniqueAgents.filter((agent) => !isAgentEnabled(agent) && (sessionsByAgentId.get(normalizeId(agent.id))?.length ?? 0) > 0)

  const agentEntries: SidebarBotChatEntry[] = [...enabledAgents, ...historicalAgents].map((agent) => {
    const agentId = normalizeId(agent.id)
    const config = readCustomAgentConfig(agent.config)
    const enabled = isAgentEnabled(agent)
    const agentSessions = sessionsByAgentId.get(agentId) ?? []
    return {
      id: agentId,
      name: agent.name.trim() || agentId,
      role: config.role.trim(),
      avatarUrl: config.avatarUrl.trim(),
      isPrimary: agentId === primaryAgentId,
      isEnabled: enabled,
      canCreateSession: enabled,
      sessions: sortSidebarSessions(agentSessions).map((session) => toSidebarSession(session, agentId)),
    }
  })

  const unknownAgentEntries: SidebarBotChatEntry[] = unknownAgentIds.map((agentId) => {
    const agentSessions = sessionsByAgentId.get(agentId) ?? []
    return {
      id: agentId,
      name: resolveHistoricalAgentName(agentSessions, agentId),
      role: '',
      avatarUrl: '',
      isPrimary: agentId === primaryAgentId,
      isEnabled: false,
      canCreateSession: false,
      sessions: sortSidebarSessions(agentSessions).map((session) => toSidebarSession(session, agentId)),
    }
  })

  return [...agentEntries, ...unknownAgentEntries]
}

export const resolveActiveSidebarBotChat = (params: {
  currentPath: string
  routeAgentId?: string
  routeSessionId?: string
  selectedMainChatSessionId?: string
  selectedSidebarAgentId?: string
  sessions: readonly MainChatSession[]
}): { activeBotId: string; activeSessionId: string } => {
  if (params.currentPath !== '/chat') {
    return { activeBotId: '', activeSessionId: '' }
  }

  const routeSessionId = normalizeId(params.routeSessionId)
  const activeSessionId = routeSessionId || normalizeId(params.selectedMainChatSessionId)
  const activeSession = activeSessionId
    ? params.sessions.find((session) => session.id === activeSessionId)
    : undefined
  const activeBotId = normalizeId(params.routeAgentId)
    || normalizeId(activeSession?.customAgentId)
    || normalizeId(params.selectedSidebarAgentId)

  return { activeBotId, activeSessionId }
}
