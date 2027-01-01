// [INPUT]: Structured bot interruption / node offline diagnostic inputs and owner-scoped list filters.
// [OUTPUT]: Redacted, bounded bot_runtime_events rows + cursor-paginated reads.
// [POS]: Persistence boundary for Bot runtime diagnostics (migration 0015).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, desc, eq, lt, or } from 'drizzle-orm'
import {
  redactBotDiagnosticText,
  sanitizeBotRuntimeEventMetadata,
  type BotInterruptionReason,
  type BotRuntimeEventCursor,
  type BotRuntimeEventInput,
  type BotRuntimeEventKind,
  type BotRuntimeEventRecord,
} from '@shared/types'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { botRuntimeEvents } from './schema'

type BotRuntimeEventRow = typeof botRuntimeEvents.$inferSelect

const optionalText = (value?: string | null) => {
  const normalized = value?.trim()
  return normalized ? normalized : undefined
}

const mapRow = (row: BotRuntimeEventRow): BotRuntimeEventRecord => ({
  id: row.id,
  occurredAt: row.occurredAt,
  kind: row.kind,
  reason: row.reason,
  surface: row.surface,
  ...(row.sessionId ? { sessionId: row.sessionId } : {}),
  ...(row.botId ? { botId: row.botId } : {}),
  ...(row.nodeId ? { nodeId: row.nodeId } : {}),
  ...(row.executorName ? { executorName: row.executorName } : {}),
  ...(row.requestId ? { requestId: row.requestId } : {}),
  ...(row.taskId ? { taskId: row.taskId } : {}),
  ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
  ...(row.ownerUserId ? { ownerUserId: row.ownerUserId } : {}),
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  summary: row.summary,
  ...(row.metadataJson ? { metadata: row.metadataJson } : {}),
  createdAt: row.createdAt,
})

export const recordBotRuntimeEvent = async (input: BotRuntimeEventInput): Promise<BotRuntimeEventRecord> => {
  await ensurePostgresReady()
  const now = new Date().toISOString()
  const metadata = sanitizeBotRuntimeEventMetadata(input.metadata)
  const row: BotRuntimeEventRow = {
    id: crypto.randomUUID(),
    occurredAt: optionalText(input.occurredAt) ?? now,
    kind: input.kind,
    reason: input.reason,
    surface: input.surface,
    sessionId: optionalText(input.sessionId) ?? null,
    botId: optionalText(input.botId) ?? null,
    nodeId: optionalText(input.nodeId) ?? null,
    executorName: optionalText(input.executorName) ?? null,
    requestId: optionalText(input.requestId) ?? null,
    taskId: optionalText(input.taskId) ?? null,
    workspaceId: optionalText(input.workspaceId) ?? null,
    ownerUserId: optionalText(input.ownerUserId) ?? null,
    errorCode: optionalText(input.errorCode) ?? null,
    summary: redactBotDiagnosticText(input.summary) || '未提供诊断摘要',
    metadataJson: metadata ?? null,
    createdAt: now,
  }
  await getDrizzleDb().insert(botRuntimeEvents).values(row)
  return mapRow(row)
}

export const listBotRuntimeEvents = async (params: {
  ownerUserId?: string
  botId?: string
  sessionId?: string
  nodeId?: string
  kind?: BotRuntimeEventKind
  reason?: BotInterruptionReason
  limit?: number
  cursor?: BotRuntimeEventCursor | null
}): Promise<{ events: BotRuntimeEventRecord[]; nextCursor: BotRuntimeEventCursor | null }> => {
  await ensurePostgresReady()
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 200)
  const filters = []
  if (params.ownerUserId) {
    filters.push(eq(botRuntimeEvents.ownerUserId, params.ownerUserId))
  }
  if (params.botId) {
    filters.push(eq(botRuntimeEvents.botId, params.botId))
  }
  if (params.sessionId) {
    filters.push(eq(botRuntimeEvents.sessionId, params.sessionId))
  }
  if (params.nodeId) {
    filters.push(eq(botRuntimeEvents.nodeId, params.nodeId))
  }
  if (params.kind) {
    filters.push(eq(botRuntimeEvents.kind, params.kind))
  }
  if (params.reason) {
    filters.push(eq(botRuntimeEvents.reason, params.reason))
  }
  if (params.cursor) {
    filters.push(or(
      lt(botRuntimeEvents.occurredAt, params.cursor.occurredAt),
      and(eq(botRuntimeEvents.occurredAt, params.cursor.occurredAt), lt(botRuntimeEvents.id, params.cursor.id)),
    ))
  }

  const query = filters.length > 0
    ? getDrizzleDb()
        .select()
        .from(botRuntimeEvents)
        .where(and(...filters))
        .orderBy(desc(botRuntimeEvents.occurredAt), desc(botRuntimeEvents.id))
        .limit(limit + 1)
    : getDrizzleDb()
        .select()
        .from(botRuntimeEvents)
        .orderBy(desc(botRuntimeEvents.occurredAt), desc(botRuntimeEvents.id))
        .limit(limit + 1)

  const rows = await query
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const events = pageRows.map(mapRow)
  const last = events.at(-1)
  return {
    events,
    nextCursor: hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  }
}
