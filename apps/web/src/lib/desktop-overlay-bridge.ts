// [INPUT]: Main-chat sessions, Bot catalog, and narrow overlay commands from the desktop preload bridge.
// [OUTPUT]: Sanitized overlay snapshots (id/name/status/updatedAt/canStop/locale plus an opaque stopTargetKey for main), active main-chat session lookup, and open-chat/stop-bot command resolution bound to the clicked state and deadline.
// [POS]: Web-side adapter for the macOS dynamic island and left Agent dock; reuses the existing main chat route and stopMainChatSession entry.
// [PROTOCOL]: Never publish messages, prompts, titles, paths, tokens, or raw session ids; stopTargetKey is a one-way fingerprint consumed by main and stripped before any overlay renderer. Never handle approval/rejection commands.

import { isCustomAgentEnabled, readCustomAgentConfig, resolvePrimaryAgentId } from '@shared/custom-agent'
import type { AgentRecord, AgentRunningStatus, MainChatSession } from '@shared/types'

export const PRIMARY_OVERLAY_AGENT_ID = '__primary_agent__'
export const MAX_OVERLAY_BOTS = 24

export type DesktopOverlayStatus = 'running' | 'waiting' | 'completed' | 'error' | 'idle'

export type DesktopOverlayStopTarget = {
  status: 'running' | 'waiting'
  updatedAt: number
}

export type DesktopOverlayBot = {
  id: string
  name: string
  status: DesktopOverlayStatus
  updatedAt: number
  canStop: boolean
  // Opaque target fingerprint for main; sanitized away before overlay renderers.
  stopTargetKey?: string
}

export type DesktopOverlaySnapshot = {
  locale: 'zh' | 'en'
  bots: DesktopOverlayBot[]
}

export type DesktopOverlayCommand = {
  id: string
  type: 'open-chat' | 'stop-bot'
  botId: string
  expiresAt?: number
  expected?: DesktopOverlayStopTarget
  stopTargetKey?: string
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

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n
const FNV_PRIME = 0x100000001b3n
const FNV_MASK_64 = 0xffffffffffffffffn
const STOP_TARGET_KEY_PATTERN = /^[a-f0-9]{16}$/
const STOP_STATUSES = new Set<DesktopOverlayStatus>(['running', 'waiting'])

const hashOverlayStopTarget = (value: string) => {
  let hash = FNV_OFFSET_BASIS
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index))
    hash = (hash * FNV_PRIME) & FNV_MASK_64
  }
  return hash.toString(16).padStart(16, '0')
}

export const buildDesktopOverlayStopTargetKey = (
  session: Pick<MainChatSession, 'id' | 'customAgentId' | 'botId' | 'agentRunningStatus' | 'createdAt' | 'updatedAt'>,
  primaryAgentId?: string | null,
) => {
  const agentId = resolveOverlaySessionAgentId(session, primaryAgentId)
  const status = mapOverlayStatus(session.agentRunningStatus)
  const updatedAt = parseOverlayTimestamp(session.updatedAt || session.createdAt, 0)
  const createdAt = parseOverlayTimestamp(session.createdAt, 0)
  return hashOverlayStopTarget(['overlay-stop-v1', agentId, session.id, status, updatedAt, createdAt].join('\u0000'))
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

export const buildDesktopOverlaySnapshot = ({
  locale,
  agents,
  primaryAgentId,
  mainChatSessions,
  selectedMainChatSessionId,
  nowMs = Date.now(),
}: {
  locale: 'zh' | 'en' | string
  agents: readonly AgentRecord[]
  primaryAgentId?: string | null
  mainChatSessions: readonly MainChatSession[]
  selectedMainChatSessionId?: string | null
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
    .map((bot) => {
      if (!bot.canStop) return bot
      const targetSession = findActiveMainChatSessionForBot({
        mainChatSessions,
        botId: bot.id,
        primaryAgentId: resolvedPrimaryAgentId,
        selectedMainChatSessionId,
      })
      const stopTargetKey = targetSession
        ? buildDesktopOverlayStopTargetKey(targetSession, resolvedPrimaryAgentId)
        : ''
      return stopTargetKey
        ? { ...bot, canStop: true, stopTargetKey }
        : { ...bot, canStop: false }
    })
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

const parseExpectedStopTarget = (value: unknown): DesktopOverlayStopTarget | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const expected = value as { status?: unknown; updatedAt?: unknown }
  if (!STOP_STATUSES.has(expected.status as DesktopOverlayStatus)) return null
  if (typeof expected.updatedAt !== 'number' || !Number.isFinite(expected.updatedAt) || expected.updatedAt <= 0) {
    return null
  }
  return {
    status: expected.status as DesktopOverlayStopTarget['status'],
    updatedAt: Math.floor(expected.updatedAt),
  }
}

const resolveStopCommand = (
  candidate: Record<string, unknown>,
  botId: string,
  context: {
    mainChatSessions: readonly MainChatSession[]
    primaryAgentId?: string | null
    selectedMainChatSessionId?: string | null
    nowMs?: number
    seenCommandIds?: Set<string>
  },
): ResolvedDesktopOverlayCommand => {
  const commandId = typeof candidate.id === 'string' ? candidate.id.trim() : ''
  if (!commandId) return { ok: false, error: 'invalid_command' }
  const seen = context.seenCommandIds
  if (seen?.has(commandId)) return { ok: false, error: 'duplicate_command' }
  // Consume the id before any validation so a rejected command cannot be
  // retried later under the same identity when the target happens to match.
  seen?.add(commandId)

  const nowMs = typeof context.nowMs === 'number' && Number.isFinite(context.nowMs) ? context.nowMs : Date.now()
  const expiresAt = candidate.expiresAt
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    return { ok: false, error: 'invalid_command' }
  }
  if (expiresAt <= nowMs) return { ok: false, error: 'command_expired' }

  const expected = parseExpectedStopTarget(candidate.expected)
  const stopTargetKey = typeof candidate.stopTargetKey === 'string' && STOP_TARGET_KEY_PATTERN.test(candidate.stopTargetKey)
    ? candidate.stopTargetKey
    : ''
  if (!expected || !stopTargetKey) return { ok: false, error: 'invalid_command' }

  const activeSessions = context.mainChatSessions.filter((session) => (
    resolveOverlaySessionAgentId(session, context.primaryAgentId) === botId
    && isActiveOverlayStatus(mapOverlayStatus(session.agentRunningStatus))
  ))
  if (activeSessions.length === 0) return { ok: false, error: 'no_active_session' }

  const currentSnapshot = buildDesktopOverlaySnapshot({
    locale: 'zh',
    agents: [],
    primaryAgentId: context.primaryAgentId,
    mainChatSessions: context.mainChatSessions,
    selectedMainChatSessionId: context.selectedMainChatSessionId,
    nowMs,
  })
  const currentBot = currentSnapshot.bots.find((bot) => bot.id === botId)
  if (
    !currentBot
    || currentBot.canStop !== true
    || currentBot.status !== expected.status
    || currentBot.updatedAt !== expected.updatedAt
  ) {
    return { ok: false, error: 'stop_target_changed' }
  }

  // Never fall back to the selected or most recent active session. The opaque
  // key must match exactly one active session that existed at click time.
  const matchingSessions = activeSessions.filter((session) => (
    buildDesktopOverlayStopTargetKey(session, context.primaryAgentId) === stopTargetKey
  ))
  if (matchingSessions.length === 0) return { ok: false, error: 'stop_target_changed' }
  if (matchingSessions.length > 1) return { ok: false, error: 'stop_target_unconfirmed' }
  return { ok: true, action: 'stop-bot', botId, sessionId: matchingSessions[0].id }
}

export const resolveDesktopOverlayCommand = (
  command: unknown,
  context: {
    mainChatSessions: readonly MainChatSession[]
    primaryAgentId?: string | null
    selectedMainChatSessionId?: string | null
    nowMs?: number
    seenCommandIds?: Set<string>
  },
): ResolvedDesktopOverlayCommand => {
  if (!command || typeof command !== 'object' || Array.isArray(command)) {
    return { ok: false, error: 'invalid_command' }
  }
  const candidate = command as Record<string, unknown>
  const botId = typeof candidate.botId === 'string' ? candidate.botId.trim() : ''
  if (!botId) return { ok: false, error: 'invalid_bot_id' }
  if (candidate.type === 'open-chat') {
    return { ok: true, action: 'open-chat', botId }
  }
  if (candidate.type === 'stop-bot') {
    return resolveStopCommand(candidate, botId, context)
  }
  return { ok: false, error: 'unsupported_command' }
}

export const buildMainChatRouteForBot = (botId: string) => (
  `/chat?agentId=${encodeURIComponent(botId.trim())}`
)
