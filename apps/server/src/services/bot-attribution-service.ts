// [INPUT]: Owner-scoped BOT audit logs, main/workspace sessions, tasks, agent tasks, usage, approvals, and computer audits.
// [OUTPUT]: Placement audit recording plus /work-items, /approvals, /audit projection queries with cursor pagination.
// [POS]: A3 attribution/audit read-model service; projections never duplicate truth and enforce owner isolation.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  BotApprovalProjection,
  BotAuditProjection,
  BotPlacementSnapshot,
  BotProjectionPage,
  BotWorkItemEntry,
  BotWorkItemKind,
  BotWorkItemProjection,
  BotPlacementSource,
  BotTarget,
  PlacementDecision,
  PlacementResolvedNode,
} from '@shared/types'
import type {
  MainChatSession,
  Task,
  WorkspaceSession,
} from '@shared/types'
import type { UsageEventRecord } from '@shared/usage-events'
import type { AgentTask } from '../repositories/agent'
import { getAgentTasks } from '../repositories/agent'
import { loadState } from '../storage/app-state-store'
import type { ApprovalRequestRecord, AuditActorType, AuditLogRecord } from '../storage/postgres/governance-store'
import { postgresBotAttributionStore, type PostgresBotAttributionStore } from '../storage/postgres/bot-attribution-store'
import { postgresComputerStore, type ComputerAuditLogRecord } from '../storage/postgres/computer-store'
import { listUsageEvents } from '../storage/postgres/usage-event-store'
import { listWorkspaces } from '../storage/distributed-task-store'
import { computerApprovalService } from './computer-approval-service'
import type { ComputerApprovalRequestRecord, ComputerPendingApprovalListResponse } from '@shared/types'

export interface BotPlacementAttributionContext {
  entry: BotWorkItemEntry
  workItemKind?: BotWorkItemKind
  workItemId?: string
  workspaceId?: string
  workspaceSessionId?: string
  taskId?: string
  conversationId?: string
  channelBindingId?: string
  /** Internal: allow secondary resolution to reuse the snapshot without writing a duplicate audit event. */
  recordAudit?: boolean
}

export interface RecordPlacementResolvedInput {
  ownerUserId: string
  botId: string
  context: BotPlacementAttributionContext
  decision: PlacementDecision
  snapshot: BotPlacementSnapshot
  actorType?: AuditActorType
  actorId?: string
}

export interface RecordPlacementDeniedInput {
  ownerUserId: string
  botId: string
  context?: BotPlacementAttributionContext
  code: string
  message: string
  target?: BotTarget | null
  source?: BotPlacementSource | null
  actorType?: AuditActorType
  actorId?: string
  decidedAt?: string
}

export interface BotPlacementAttributionSink {
  recordPlacementResolved(input: RecordPlacementResolvedInput): Promise<void>
  recordPlacementDenied(input: RecordPlacementDeniedInput): Promise<void>
}

export interface BotAttributionSources {
  listMainChatSessions(ownerUserId: string): Promise<MainChatSession[]> | MainChatSession[]
  listWorkspaceSessions(ownerUserId: string): Promise<WorkspaceSession[]> | WorkspaceSession[]
  listTasks(ownerUserId: string): Promise<Task[]> | Task[]
  listAgentTasks(botId: string): Promise<AgentTask[]> | AgentTask[]
  listUsageEvents(ownerUserId: string, botId: string): Promise<UsageEventRecord[]> | UsageEventRecord[]
  listApprovalRequests(params: {
    ownerUserId: string
    botId: string
    mainChatSessions: MainChatSession[]
    workspaceSessions: WorkspaceSession[]
  }): Promise<ApprovalRequestRecord[]> | ApprovalRequestRecord[]
  listComputerAudits(ownerUserId: string, botId: string): Promise<ComputerAuditLogRecord[]> | ComputerAuditLogRecord[]
  listComputerApprovals(ownerUserId: string, botId: string): Promise<ComputerApprovalRequestRecord[]> | ComputerApprovalRequestRecord[]
}

export interface BotAttributionQuery {
  limit?: number
  cursor?: string | null
  entry?: string | null
  source?: string | null
  status?: string | null
  kind?: string | null
  type?: string | null
  eventType?: string | null
}

export interface ComputerApprovalProjectionSource {
  listPendingForBotOwner(
    ownerUserId: string,
    botId: string,
  ): ComputerPendingApprovalListResponse | Promise<ComputerPendingApprovalListResponse>
  listApprovalsForBotOwner?(
    ownerUserId: string,
    botId: string,
    limit?: number,
  ): ComputerApprovalRequestRecord[] | Promise<ComputerApprovalRequestRecord[]>
}

export interface BotAttributionServiceDependencies {
  store?: PostgresBotAttributionStore
  sources?: Partial<BotAttributionSources>
  approvals?: Partial<ComputerApprovalProjectionSource>
  now?: () => string
  generateId?: () => string
}

export const DEFAULT_BOT_PROJECTION_LIMIT = 20
export const MAX_BOT_PROJECTION_LIMIT = 100

const trim = (value?: string | null) => value?.trim() || ''

const resolveLimit = (value?: number | string | null) => {
  const parsed = typeof value === 'number' ? value : value ? Number.parseInt(value, 10) : Number.NaN
  if (!Number.isFinite(parsed)) return DEFAULT_BOT_PROJECTION_LIMIT
  return Math.max(1, Math.min(MAX_BOT_PROJECTION_LIMIT, Math.trunc(parsed)))
}

const encodeCursor = (createdAt: string, id: string) => Buffer.from(`${createdAt}|${id}`, 'utf8').toString('base64url')

export const decodeBotProjectionCursor = (cursor?: string | null): { createdAt: string; id: string } | null => {
  const normalized = trim(cursor)
  if (!normalized) return null
  try {
    const decoded = Buffer.from(normalized, 'base64url').toString('utf8')
    const separator = decoded.indexOf('|')
    if (separator <= 0 || separator === decoded.length - 1) return null
    return {
      createdAt: decoded.slice(0, separator),
      id: decoded.slice(separator + 1),
    }
  } catch {
    return null
  }
}

export const isValidBotProjectionCursor = (cursor?: string | null) => (
  !trim(cursor) || decodeBotProjectionCursor(cursor) !== null
)

const paginate = <T extends { id: string; createdAt: string }>(
  items: T[],
  query: BotAttributionQuery,
): BotProjectionPage<T> => {
  const limit = resolveLimit(query.limit)
  const cursor = decodeBotProjectionCursor(query.cursor)
  const sorted = [...items].sort((left, right) => (
    right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
  ))
  const filtered = cursor
    ? sorted.filter((item) => (
        item.createdAt < cursor.createdAt
        || (item.createdAt === cursor.createdAt && item.id < cursor.id)
      ))
    : sorted
  const page = filtered.slice(0, limit)
  const hasMore = filtered.length > limit
  const last = page[page.length - 1]
  return {
    items: page,
    limit,
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeCursor(last.createdAt, last.id) } : {}),
  }
}

const isPlacementSnapshot = (value: unknown): value is BotPlacementSnapshot => (
  Boolean(value)
  && typeof value === 'object'
  && typeof (value as BotPlacementSnapshot).botId === 'string'
  && typeof (value as BotPlacementSnapshot).source === 'string'
  && Boolean((value as BotPlacementSnapshot).target)
  && Boolean((value as BotPlacementSnapshot).resolvedNode)
)

const readPlacement = (value: unknown): BotPlacementSnapshot | null => (
  isPlacementSnapshot(value) ? value : null
)

const placementFields = (placement: BotPlacementSnapshot | null, fallbackExecutorNodeId?: string | null) => ({
  placement,
  target: placement?.target ?? null,
  resolvedNode: placement?.resolvedNode ?? null,
  placementSource: placement?.source ?? null,
  executorNodeId: placement?.resolvedNode?.nodeId ?? (trim(fallbackExecutorNodeId) || null),
})

const mapMainChatWorkItem = (session: MainChatSession, botId: string): BotWorkItemProjection | null => {
  const placement = readPlacement(session.placement)
  const sessionBotId = trim(session.botId) || trim(session.customAgentId) || placement?.botId || ''
  if (sessionBotId !== botId) return null
  const isAgentRuntime = trim(session.externalConversationId).startsWith('agent-runtime:')
  if (isAgentRuntime) return null
  const entry: BotWorkItemEntry = placement?.entry ?? (session.sourceChannel ? 'channel' : 'main-chat')
  const createdAt = session.createdAt
  const updatedAt = session.updatedAt ?? createdAt
  return {
    id: session.id,
    botId,
    entry,
    kind: placement?.workItemKind ?? 'chat-turn',
    title: session.title,
    status: session.agentRunningStatus ?? 'idle',
    ...placementFields(placement, session.executorId),
    workspaceId: session.workspaceId,
    conversationId: session.id,
    createdAt,
    updatedAt,
    ...(session.createdAt ? { startedAt: session.createdAt } : {}),
  }
}

const mapWorkspaceSessionWorkItem = (session: WorkspaceSession, botId: string): BotWorkItemProjection | null => {
  const placement = readPlacement(session.placement)
  const sessionBotId = trim(session.customAgentId) || placement?.botId || ''
  if (sessionBotId !== botId) return null
  return {
    id: session.id,
    botId,
    entry: placement?.entry ?? 'workspace',
    kind: placement?.workItemKind ?? 'workspace-session-turn',
    title: session.title,
    status: session.agentRunningStatus || session.runtimeStatus || 'idle',
    ...placementFields(placement, session.executorNodeId),
    workspaceId: session.workspaceId,
    workspaceSessionId: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    startedAt: session.runtimeStartedAt ?? session.createdAt,
    completedAt: session.terminalReason ? session.updatedAt : undefined,
  }
}

const mapTaskWorkItem = (task: Task, botId: string): BotWorkItemProjection | null => {
  const placement = readPlacement(task.placement)
  const taskBotId = trim(task.botId) || trim(task.assigneeAgentId) || placement?.botId || ''
  if (taskBotId !== botId) return null
  const latestRun = task.executionHistory?.[0]
  return {
    id: task.id,
    botId,
    entry: placement?.entry ?? 'task',
    kind: placement?.workItemKind ?? 'project-task',
    title: task.title,
    status: task.status,
    ...placementFields(placement, latestRun?.executorNodeId),
    ...(latestRun?.workspaceId ? { workspaceId: latestRun.workspaceId } : {}),
    ...(latestRun?.workspaceSessionId ? { workspaceSessionId: latestRun.workspaceSessionId } : {}),
    taskId: task.id,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
  }
}

const mapAgentTaskWorkItem = (task: AgentTask, botId: string): BotWorkItemProjection | null => {
  if (task.agentId !== botId) return null
  const placement = readPlacement(task.payload.placement)
  const eventScope = task.payload.scope && typeof task.payload.scope === 'object'
    ? task.payload.scope as Record<string, unknown>
    : {}
  const payloadRecord = task.payload.payload && typeof task.payload.payload === 'object'
    ? task.payload.payload as Record<string, unknown>
    : {}
  const entry: BotWorkItemEntry = placement?.entry
    ?? (task.type.includes('heartbeat') || task.type.includes('cron') || typeof eventScope.scheduleId === 'string' ? 'cron' : 'agent-event')
  return {
    id: task.id,
    botId,
    entry,
    kind: placement?.workItemKind ?? (entry === 'cron' ? 'cron' : 'inbox-event'),
    title: task.type,
    status: task.status,
    ...placementFields(placement),
    ...(typeof eventScope.workspaceId === 'string' && eventScope.workspaceId.trim() ? { workspaceId: eventScope.workspaceId.trim() } : {}),
    ...(typeof eventScope.workspaceSessionId === 'string' && eventScope.workspaceSessionId.trim() ? { workspaceSessionId: eventScope.workspaceSessionId.trim() } : {}),
    ...(typeof eventScope.taskId === 'string' && eventScope.taskId.trim() ? { taskId: eventScope.taskId.trim() } : {}),
    ...(typeof task.payload.conversationKey === 'string' && task.payload.conversationKey.trim()
      ? { conversationId: task.payload.conversationKey.trim() }
      : {}),
    createdAt: task.createdAt,
    updatedAt: task.completedAt ?? task.startedAt ?? task.createdAt,
    ...(task.startedAt ? { startedAt: task.startedAt } : {}),
    ...(task.completedAt ? { completedAt: task.completedAt } : {}),
    ...(typeof payloadRecord.title === 'string'
      ? { title: payloadRecord.title }
      : typeof payloadRecord.name === 'string'
        ? { title: payloadRecord.name }
        : {}),
  }
}

const matchesFilters = (
  item: { entry?: string; placementSource?: string | null; status?: string; kind?: string; type?: string; eventType?: string },
  query: BotAttributionQuery,
) => {
  if (query.entry && item.entry !== query.entry) return false
  if (query.source && item.placementSource !== query.source) return false
  if (query.status && item.status !== query.status) return false
  if (query.kind && item.kind !== query.kind) return false
  if (query.type && (item.type ?? item.kind) !== query.type) return false
  if (query.eventType && item.eventType !== query.eventType) return false
  return true
}

const defaultSources = (deps: {
  store: PostgresBotAttributionStore
  approvals: Partial<ComputerApprovalProjectionSource>
}): BotAttributionSources => ({
  listMainChatSessions(ownerUserId) {
    return loadState().mainChatSessions.filter((session) => (
      (session.ownerUserId ?? session.placement?.ownerUserId) === ownerUserId
    ))
  },
  listWorkspaceSessions(ownerUserId) {
    const state = loadState()
    const ownedProjectIds = new Set(state.projects
      .filter((project) => project.createdById === ownerUserId)
      .map((project) => project.id))
    const ownedWorkspaceIds = new Set(listWorkspaces()
      .filter((workspace) => (
        workspace.ownerUserId === ownerUserId
        || ownedProjectIds.has(workspace.projectId)
      ))
      .map((workspace) => workspace.id))
    return state.workspaceSessions.filter((session) => (
      ownedWorkspaceIds.has(session.workspaceId)
      || session.placement?.ownerUserId === ownerUserId
    ))
  },
  listTasks(ownerUserId) {
    const state = loadState()
    const ownedProjectIds = new Set(state.projects
      .filter((project) => project.createdById === ownerUserId)
      .map((project) => project.id))
    return state.tasks.filter((task) => (
      ownedProjectIds.has(task.projectId)
      || task.placement?.ownerUserId === ownerUserId
    ))
  },
  listAgentTasks(botId) {
    return getAgentTasks(botId, Number.MAX_SAFE_INTEGER)
  },
  listUsageEvents(ownerUserId, botId) {
    return listUsageEvents({ userId: ownerUserId, botId, limit: 500 })
  },
  async listApprovalRequests(params) {
    const botSessionIds = params.mainChatSessions
      .filter((session) => (trim(session.customAgentId) || trim(session.botId) || session.placement?.botId) === params.botId)
      .map((session) => session.id)
    const botWorkspaceIds = params.workspaceSessions
      .filter((session) => (trim(session.customAgentId) || session.placement?.botId) === params.botId)
      .map((session) => session.id)
    return deps.store.listApprovalRequests({
      ownerUserId: params.ownerUserId,
      botId: params.botId,
      botSessionIds,
      botWorkspaceIds,
    })
  },
  async listComputerAudits(ownerUserId, botId) {
    const computers = await postgresComputerStore.listComputersByOwner(ownerUserId)
    const result: ComputerAuditLogRecord[] = []
    for (const computer of computers) {
      if (computer.ownerUserId !== ownerUserId) continue
      const page = await postgresComputerStore.listAuditLogs({ computerId: computer.id, limit: 200 }).catch(() => ({ items: [] }))
      result.push(...page.items.filter((item) => (
        item.metadata?.botId === botId
        || item.actorId === botId
      )))
    }
    return result
  },
  async listComputerApprovals(ownerUserId, botId) {
    if (typeof deps.approvals.listApprovalsForBotOwner === 'function') {
      return await deps.approvals.listApprovalsForBotOwner(ownerUserId, botId)
    }
    if (typeof deps.approvals.listPendingForBotOwner === 'function') {
      const page = await deps.approvals.listPendingForBotOwner(ownerUserId, botId)
      return page.approvals
    }
    return []
  },
})

export const createBotAttributionService = (deps: BotAttributionServiceDependencies = {}) => {
  const store = deps.store ?? postgresBotAttributionStore
  const approvals: Partial<ComputerApprovalProjectionSource> = deps.approvals ?? computerApprovalService
  const defaults = defaultSources({ store, approvals })
  const sources: BotAttributionSources = {
    listMainChatSessions: deps.sources?.listMainChatSessions ?? defaults.listMainChatSessions,
    listWorkspaceSessions: deps.sources?.listWorkspaceSessions ?? defaults.listWorkspaceSessions,
    listTasks: deps.sources?.listTasks ?? defaults.listTasks,
    listAgentTasks: deps.sources?.listAgentTasks ?? defaults.listAgentTasks,
    listUsageEvents: deps.sources?.listUsageEvents ?? defaults.listUsageEvents,
    listApprovalRequests: deps.sources?.listApprovalRequests ?? defaults.listApprovalRequests,
    listComputerAudits: deps.sources?.listComputerAudits ?? defaults.listComputerAudits,
    listComputerApprovals: deps.sources?.listComputerApprovals ?? defaults.listComputerApprovals,
  }
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())

  const appendAuditLog = async (record: AuditLogRecord) => {
    try {
      await store.appendAuditLog(record)
    } catch (error) {
      console.error('[bot-attribution] audit write failed', error instanceof Error ? error.message : String(error))
    }
  }

  const service = {
    async recordPlacementResolved(input: RecordPlacementResolvedInput): Promise<void> {
      if (input.context.recordAudit === false) return
      const snapshot = input.snapshot
      const actorType = input.actorType
        ?? (snapshot.source === 'explicit-user' ? 'user' : snapshot.source === 'agent-choice' ? 'agent' : 'system')
      const actorId = input.actorId
        ?? (actorType === 'user' ? input.ownerUserId : actorType === 'agent' ? input.botId : input.botId)
      const payload: Record<string, unknown> = {
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        entry: input.context.entry,
        ...(input.context.workItemKind ? { workItemKind: input.context.workItemKind } : {}),
        ...(input.context.workItemId ? { workItemId: input.context.workItemId } : {}),
        target: snapshot.target,
        resolvedNode: snapshot.resolvedNode,
        source: snapshot.source,
        fallback: snapshot.fallback,
        why: snapshot.why,
        decidedAt: snapshot.decidedAt,
        ...(input.context.workspaceId ? { workspaceId: input.context.workspaceId } : {}),
        ...(input.context.workspaceSessionId ? { workspaceSessionId: input.context.workspaceSessionId } : {}),
        ...(input.context.taskId ? { taskId: input.context.taskId } : {}),
        ...(input.context.conversationId ? { conversationId: input.context.conversationId } : {}),
        ...(input.context.channelBindingId ? { channelBindingId: input.context.channelBindingId } : {}),
      }
      await appendAuditLog({
        id: generateId(),
        createdAt: snapshot.decidedAt || now(),
        eventType: 'bot.placement.resolved',
        actorType,
        actorId,
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        placement: snapshot,
        ...(input.context.workspaceId ? { workspaceId: input.context.workspaceId } : {}),
        ...(input.context.taskId ? { taskId: input.context.taskId } : {}),
        ...(input.context.conversationId ? { conversationId: input.context.conversationId } : {}),
        ...(input.context.channelBindingId ? { channelBindingId: input.context.channelBindingId } : {}),
        payload,
      })
    },

    async recordPlacementDenied(input: RecordPlacementDeniedInput): Promise<void> {
      if (input.context?.recordAudit === false) return
      const createdAt = input.decidedAt ?? now()
      const actorType = input.actorType ?? 'system'
      const actorId = input.actorId ?? (actorType === 'user' ? input.ownerUserId : input.botId)
      const payload: Record<string, unknown> = {
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        ...(input.context?.entry ? { entry: input.context.entry } : {}),
        ...(input.context?.workItemKind ? { workItemKind: input.context.workItemKind } : {}),
        ...(input.context?.workItemId ? { workItemId: input.context.workItemId } : {}),
        ...(input.target ? { target: input.target } : {}),
        ...(input.source ? { source: input.source } : {}),
        status: 'denied',
        errorCode: input.code,
        message: input.message,
        decidedAt: createdAt,
      }
      await appendAuditLog({
        id: generateId(),
        createdAt,
        eventType: 'bot.placement.denied',
        actorType,
        actorId,
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        ...(input.context?.workspaceId ? { workspaceId: input.context.workspaceId } : {}),
        ...(input.context?.taskId ? { taskId: input.context.taskId } : {}),
        ...(input.context?.conversationId ? { conversationId: input.context.conversationId } : {}),
        ...(input.context?.channelBindingId ? { channelBindingId: input.context.channelBindingId } : {}),
        payload,
      })
    },

    async listWorkItems(
      ownerUserId: string,
      botId: string,
      query: BotAttributionQuery = {},
    ): Promise<BotProjectionPage<BotWorkItemProjection>> {
      const [mainChatSessions, workspaceSessions, tasks, agentTasks] = await Promise.all([
        sources.listMainChatSessions(ownerUserId),
        sources.listWorkspaceSessions(ownerUserId),
        sources.listTasks(ownerUserId),
        sources.listAgentTasks(botId),
      ])
      const items: BotWorkItemProjection[] = []
      const seen = new Set<string>()
      const push = (item: BotWorkItemProjection | null) => {
        if (!item || seen.has(item.id)) return
        if (item.placement?.ownerUserId && item.placement.ownerUserId !== ownerUserId) return
        if (!matchesFilters(item, query)) return
        seen.add(item.id)
        items.push(item)
      }
      for (const session of mainChatSessions) {
        if ((session.ownerUserId ?? session.placement?.ownerUserId) !== ownerUserId) continue
        push(mapMainChatWorkItem(session, botId))
      }
      for (const session of workspaceSessions) {
        push(mapWorkspaceSessionWorkItem(session, botId))
      }
      for (const task of tasks) {
        push(mapTaskWorkItem(task, botId))
      }
      for (const task of agentTasks) {
        push(mapAgentTaskWorkItem(task, botId))
      }
      return paginate(items, query)
    },

    async listApprovals(
      ownerUserId: string,
      botId: string,
      query: BotAttributionQuery = {},
    ): Promise<BotProjectionPage<BotApprovalProjection>> {
      const mainChatSessions = (await sources.listMainChatSessions(ownerUserId)).filter((session) => (
        (session.ownerUserId ?? session.placement?.ownerUserId) === ownerUserId
      ))
      const workspaceSessions = (await sources.listWorkspaceSessions(ownerUserId)).filter((session) => (
        !session.placement?.ownerUserId || session.placement.ownerUserId === ownerUserId
      ))
      const [approvalRequests, computerApprovals] = await Promise.all([
        sources.listApprovalRequests({ ownerUserId, botId, mainChatSessions, workspaceSessions }),
        sources.listComputerApprovals(ownerUserId, botId),
      ])
      const items: BotApprovalProjection[] = []
      const seen = new Set<string>()
      const push = (item: BotApprovalProjection | null) => {
        if (!item || seen.has(item.id)) return
        if (!matchesFilters(item, query)) return
        seen.add(item.id)
        items.push(item)
      }
      for (const approval of computerApprovals) {
        if (approval.ownerUserId !== ownerUserId || approval.botId !== botId) continue
        const approvalStatus = approval.status ?? 'pending'
        push({
          id: approval.approvalId,
          botId,
          kind: 'computer-approval',
          status: approvalStatus,
          title: approval.title,
          computerId: approval.computerId,
          tool: approval.tool,
          ...(approval.sessionId ? { sessionId: approval.sessionId } : {}),
          ...(approval.workspaceId ? { workspaceId: approval.workspaceId } : {}),
          ...(approval.workspaceSessionId ? { workspaceSessionId: approval.workspaceSessionId } : {}),
          createdAt: approval.createdAt,
          ...(approval.updatedAt ? { updatedAt: approval.updatedAt } : {}),
          expiresAt: approval.expiresAt,
          detail: {
            reason: approval.reason,
            prompt: approval.prompt,
            argsSummary: approval.argsSummary,
            ...(approval.resolvedBy ? { resolvedBy: approval.resolvedBy } : {}),
            ...(approval.resolvedAt ? { resolvedAt: approval.resolvedAt } : {}),
          },
        })
      }
      const botSessionIds = new Set(mainChatSessions
        .filter((session) => (trim(session.customAgentId) || trim(session.botId) || session.placement?.botId) === botId)
        .map((session) => session.id))
      const botWorkspaceSessionIds = new Set(workspaceSessions
        .filter((session) => (trim(session.customAgentId) || session.placement?.botId) === botId)
        .map((session) => session.id))
      for (const approval of approvalRequests) {
        const belongsToBot = botSessionIds.has(approval.requestedByAgentSessionId)
          || (approval.workspaceId ? botWorkspaceSessionIds.has(approval.workspaceId) : false)
        const ownerMatches = approval.approverUserId ? approval.approverUserId === ownerUserId : belongsToBot
        if (!belongsToBot || !ownerMatches) continue
        push({
          id: approval.id,
          botId,
          kind: 'approval-request',
          status: approval.status,
          title: approval.title,
          ...(approval.workspaceId ? { workspaceId: approval.workspaceId } : {}),
          riskLevel: approval.riskLevel,
          createdAt: approval.createdAt,
          updatedAt: approval.updatedAt,
          ...(approval.expiresAt ? { expiresAt: approval.expiresAt } : {}),
          detail: {
            agentActionId: approval.agentActionId,
            requestedByAgentSessionId: approval.requestedByAgentSessionId,
            ...(approval.detail ? { detail: approval.detail } : {}),
          },
        })
      }
      return paginate(items, query)
    },

    async listAudit(
      ownerUserId: string,
      botId: string,
      query: BotAttributionQuery = {},
    ): Promise<BotProjectionPage<BotAuditProjection>> {
      const [auditLogs, computerAudits] = await Promise.all([
        store.listAuditLogs(ownerUserId, botId),
        sources.listComputerAudits(ownerUserId, botId),
      ])
      const items: BotAuditProjection[] = []
      const seen = new Set<string>()
      const push = (item: BotAuditProjection | null) => {
        if (!item || seen.has(item.id)) return
        if (!matchesFilters(item, query)) return
        seen.add(item.id)
        items.push(item)
      }
      for (const log of auditLogs) {
        if (log.ownerUserId && log.ownerUserId !== ownerUserId) continue
        if (log.botId && log.botId !== botId) continue
        const payload = log.payload ?? {}
        const entry = typeof payload.entry === 'string' ? payload.entry as BotWorkItemEntry : undefined
        const workItemKind = typeof payload.workItemKind === 'string' ? payload.workItemKind as BotWorkItemKind : undefined
        const workItemId = typeof payload.workItemId === 'string' ? payload.workItemId : undefined
        const errorCode = typeof payload.errorCode === 'string' ? payload.errorCode : undefined
        const message = typeof payload.message === 'string' ? payload.message : undefined
        const placement = readPlacement(log.placement ?? payload.placement)
        const isPlacement = log.eventType === 'bot.placement.resolved' || log.eventType === 'bot.placement.denied'
        push({
          id: log.id,
          botId,
          kind: isPlacement ? 'placement' : 'audit',
          eventType: log.eventType,
          actorType: log.actorType,
          actorId: log.actorId,
          ...(isPlacement ? { status: log.eventType === 'bot.placement.denied' ? 'denied' as const : 'resolved' as const } : {}),
          ...(placement ? { placement } : {}),
          ...(entry ? { entry } : {}),
          ...(workItemKind ? { workItemKind } : {}),
          ...(workItemId ? { workItemId } : {}),
          ...(errorCode ? { errorCode } : {}),
          ...(message ? { message } : {}),
          ...(log.workspaceId ? { workspaceId: log.workspaceId } : {}),
          ...(log.taskId ? { taskId: log.taskId } : {}),
          ...(log.conversationId ? { conversationId: log.conversationId } : {}),
          ...(log.channelBindingId ? { channelBindingId: log.channelBindingId } : {}),
          payload: log.payload,
          createdAt: log.createdAt,
        })
      }
      for (const audit of computerAudits) {
        const botIdMatches = audit.metadata?.botId === botId || audit.actorId === botId
        if (!botIdMatches) continue
        push({
          id: `computer:${audit.id}`,
          botId,
          kind: 'computer',
          eventType: audit.eventType,
          actorType: audit.actorType,
          actorId: audit.actorId,
          computerId: audit.computerId,
          ...(typeof audit.metadata?.workspaceId === 'string' ? { workspaceId: audit.metadata.workspaceId } : {}),
          ...(typeof audit.metadata?.workspaceSessionId === 'string' ? { workspaceSessionId: audit.metadata.workspaceSessionId } : {}),
          payload: audit.metadata,
          createdAt: audit.createdAt,
        })
      }
      return paginate(items, query)
    },
  }

  return service
}

export type BotAttributionService = ReturnType<typeof createBotAttributionService>

export const botAttributionService = createBotAttributionService()
