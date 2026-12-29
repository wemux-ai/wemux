// [INPUT]: Main-chat sessions, Bot catalog, and narrow overlay commands from the desktop preload bridge.
// [OUTPUT]: Sanitized overlay snapshots (id/name/status/updatedAt/canStop/locale only), active main-chat session lookup, and open-chat/stop-bot command resolution.
// [POS]: Web-side adapter for the macOS dynamic island and left Agent dock; reuses the existing main chat route and stopMainChatSession entry.
// [PROTOCOL]: Never publish messages, prompts, titles, paths, tokens, or session ids; never handle approval/rejection commands.

import { isCustomAgentEnabled, readCustomAgentConfig, resolvePrimaryAgentId } from '@shared/custom-agent'
import type { AgentRecord, AgentRunningStatus, MainChatSession } from '@shared/types'

export const PRIMARY_OVERLAY_AGENT_ID = '__primary_agent__'
export const MAX_OVERLAY_BOTS = 24

export type DesktopOverlayStatus = 'running' | 'waiting' | 'completed' | 'error' | 'idle'

export type DesktopOverlayBot = {
  id: string
  name: string
  status: DesktopOverlayStatus
  updatedAt: number
  canStop: boolean
}

export type DesktopOverlaySnapshot = {
  locale: 'zh' | 'en'
  bots: DesktopOverlayBot[]
}

export type DesktopOverlayCommand = {
  id: string
  type: 'open-chat' | 'stop-bot'
  botId: string
}

export type DesktopOverlayCommandResult = {
  ok: boolean
  error?: string
}

export type ResolvedDesktopOverlayCommand =
  | { ok: true; action: 'open-chat'; botId: string }
  | { ok: true; action: 'stop-bot'; botId: string; sessionId: string }
  | { ok: false; error: string }

const STATUS_RANK: Record<DesktopOverlayStatus, number> = {
  waiting: 0,
  running: 1,
  error: 2,
  completed: 3,
  idle: 4,
}

export const mapOverlayStatus = (status?: AgentRunningStatus | string | null): DesktopOverlayStatus => {
  switch (status) {
    case 'thinking':
    case 'executing':
    case 'running':
      return 'running'
    case 'waiting':
      return 'waiting'
    case 'complete':
    case 'completed':
      return 'completed'
    case 'error':
      return 'error'
    case 'idle':
    default:
      return 'idle'
  }
}

export const isActiveOverlayStatus = (status: DesktopOverlayStatus) => (
  status === 'running' || status === 'waiting'
)

export const resolveOverlaySessionAgentId = (
  session: Pick<MainChatSession, 'customAgentId' | 'botId'>,
  primaryAgentId?: string | null,
) => {
  const explicit = session.customAgentId?.trim() || session.botId?.trim()
  if (explicit) return explicit
  return primaryAgentId?.trim() || PRIMARY_OVERLAY_AGENT_ID
}

const parseOverlayTimestamp = (value?: string | null, fallback = 0) => {
  if (!value) return fallback
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const compareSessionsByRecency = (left: MainChatSession, right: MainChatSession) => {
  const updatedCompare = parseOverlayTimestamp(right.updatedAt) - parseOverlayTimestamp(left.updatedAt)
  if (updatedCompare !== 0) return updatedCompare
  const createdCompare = parseOverlayTimestamp(right.createdAt) - parseOverlayTimestamp(left.createdAt)
  if (createdCompare !== 0) return createdCompare
  return left.id.localeCompare(right.id)
}

export const buildDesktopOverlaySnapshot = ({
  locale,
  agents,
  primaryAgentId,
  mainChatSessions,
  nowMs = Date.now(),
}: {
  locale: 'zh' | 'en' | string
  agents: readonly AgentRecord[]
  primaryAgentId?: string | null
  mainChatSessions: readonly MainChatSession[]
  nowMs?: number
}): DesktopOverlaySnapshot => {
  const resolvedPrimaryAgentId = primaryAgentId?.trim() || resolvePrimaryAgentId(agents)
  const agentNameById = new Map<string, string>()
  const botsById = new Map<string, DesktopOverlayBot>()

  for (const agent of agents) {
    const id = agent.id?.trim()
    if (!id) continue
    const name = agent.name?.trim() || 'Bot'
    agentNameById.set(id, name)
    if (agent.type?.trim().toLowerCase() === 'main') continue
    if (!isCustomAgentEnabled(readCustomAgentConfig(agent.config))) continue
    botsById.set(id, {
      id,
      name,
      status: 'idle',
      updatedAt: 0,
      canStop: false,
    })
  }

  for (const session of mainChatSessions) {
    const id = resolveOverlaySessionAgentId(session, resolvedPrimaryAgentId)
    if (!id) continue
    const status = mapOverlayStatus(session.agentRunningStatus)
    const updatedAt = parseOverlayTimestamp(session.updatedAt || session.createdAt, nowMs)
    const existing = botsById.get(id)
    const name = existing?.name || agentNameById.get(id) || 'Bot'
    if (!existing) {
      botsById.set(id, {
        id,
        name,
        status,
        updatedAt,
        canStop: isActiveOverlayStatus(status),
      })
      continue
    }
    const mergedStatus = STATUS_RANK[status] < STATUS_RANK[existing.status] ? status : existing.status
    botsById.set(id, {
      id,
      name,
      status: mergedStatus,
      updatedAt: Math.max(existing.updatedAt, updatedAt),
      canStop: isActiveOverlayStatus(mergedStatus),
    })
  }

  const bots = [...botsById.values()]
    .sort((left, right) => (
      STATUS_RANK[left.status] - STATUS_RANK[right.status]
      || right.updatedAt - left.updatedAt
      || left.name.localeCompare(right.name)
    ))
    .slice(0, MAX_OVERLAY_BOTS)

  return {
    locale: locale === 'en' ? 'en' : 'zh',
    bots,
  }
}

export const findActiveMainChatSessionForBot = ({
  mainChatSessions,
  botId,
  primaryAgentId,
  selectedMainChatSessionId,
}: {
  mainChatSessions: readonly MainChatSession[]
  botId: string
  primaryAgentId?: string | null
  selectedMainChatSessionId?: string | null
}): MainChatSession | null => {
  const normalizedBotId = botId.trim()
  if (!normalizedBotId) return null
  const activeSessions = mainChatSessions.filter((session) => {
    if (resolveOverlaySessionAgentId(session, primaryAgentId) !== normalizedBotId) return false
    return isActiveOverlayStatus(mapOverlayStatus(session.agentRunningStatus))
  })
  if (activeSessions.length === 0) return null
  const selected = selectedMainChatSessionId
    ? activeSessions.find((session) => session.id === selectedMainChatSessionId)
    : undefined
  if (selected) return selected
  return [...activeSessions].sort(compareSessionsByRecency)[0] ?? null
}

export const resolveDesktopOverlayCommand = (
  command: unknown,
  context: {
    mainChatSessions: readonly MainChatSession[]
    primaryAgentId?: string | null
    selectedMainChatSessionId?: string | null
  },
): ResolvedDesktopOverlayCommand => {
  if (!command || typeof command !== 'object' || Array.isArray(command)) {
    return { ok: false, error: 'invalid_command' }
  }
  const candidate = command as { type?: unknown; botId?: unknown }
  const botId = typeof candidate.botId === 'string' ? candidate.botId.trim() : ''
  if (!botId) return { ok: false, error: 'invalid_bot_id' }
  if (candidate.type === 'open-chat') {
    return { ok: true, action: 'open-chat', botId }
  }
  if (candidate.type === 'stop-bot') {
    const session = findActiveMainChatSessionForBot({
      mainChatSessions: context.mainChatSessions,
      botId,
      primaryAgentId: context.primaryAgentId,
      selectedMainChatSessionId: context.selectedMainChatSessionId,
    })
    if (!session) return { ok: false, error: 'no_active_session' }
    return { ok: true, action: 'stop-bot', botId, sessionId: session.id }
  }
  return { ok: false, error: 'unsupported_command' }
}

export const buildMainChatRouteForBot = (botId: string) => (
  `/chat?agentId=${encodeURIComponent(botId.trim())}`
)
