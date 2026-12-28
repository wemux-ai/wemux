// [INPUT]: Owner/Bot scoped attribution queries and placement audit records.
// [OUTPUT]: PostgreSQL-backed audit_logs append/list and approval_requests projection reads for A3.
// [POS]: Storage adapter for Bot attribution projections; audit_logs stays the single audit truth.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { and, desc, eq, inArray, or } from 'drizzle-orm'

import type { BotPlacementSnapshot } from '@shared/bot-placement'
import type { AuditLogRecord, AuditActorType, ApprovalRequestRecord, ApprovalRequestStatus, RiskLevel } from './governance-store'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { saveAuditLogAndWait } from './governance-store'
import { approvalRequests, auditLogs } from './schema'

type AuditLogRow = typeof auditLogs.$inferSelect
type ApprovalRequestRow = typeof approvalRequests.$inferSelect

const mapAuditRow = (row: AuditLogRow): AuditLogRecord => ({
  id: row.id,
  workspaceId: row.workspaceId ?? undefined,
  projectId: row.projectId ?? undefined,
  taskId: row.taskId ?? undefined,
  conversationId: row.conversationId ?? undefined,
  agentSessionId: row.agentSessionId ?? undefined,
  approvalRequestId: row.approvalRequestId ?? undefined,
  channelBindingId: row.channelBindingId ?? undefined,
  botId: row.botId ?? undefined,
  ownerUserId: row.ownerUserId ?? undefined,
  placement: (row.placementJson ?? undefined) as BotPlacementSnapshot | undefined,
  eventType: row.eventType,
  actorType: row.actorType as AuditActorType,
  actorId: row.actorId ?? undefined,
  payload: row.payloadJson ?? undefined,
  createdAt: row.createdAt,
})

const mapApprovalRow = (row: ApprovalRequestRow): ApprovalRequestRecord => ({
  id: row.id,
  workspaceId: row.workspaceId ?? undefined,
  agentActionId: row.agentActionId,
  requestedByAgentSessionId: row.requestedByAgentSessionId,
  approverUserId: row.approverUserId ?? undefined,
  title: row.title,
  detail: row.detail ?? undefined,
  status: row.status as ApprovalRequestStatus,
  riskLevel: row.riskLevel as RiskLevel,
  expiresAt: row.expiresAt ?? undefined,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export interface PostgresBotAttributionStore {
  listAuditLogs(ownerUserId: string, botId: string): Promise<AuditLogRecord[]>
  appendAuditLog(record: AuditLogRecord): Promise<void>
  listApprovalRequests(params: {
    ownerUserId: string
    botId: string
    botSessionIds: string[]
    botWorkspaceIds: string[]
  }): Promise<ApprovalRequestRecord[]>
}

export const createPostgresBotAttributionStore = (): PostgresBotAttributionStore => ({
  async listAuditLogs(ownerUserId, botId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(auditLogs)
      .where(and(
        eq(auditLogs.ownerUserId, ownerUserId),
        eq(auditLogs.botId, botId),
      ))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1000)
    return rows.map(mapAuditRow)
  },

  async appendAuditLog(record) {
    await saveAuditLogAndWait(record)
  },

  async listApprovalRequests(params) {
    await ensurePostgresReady()
    const conditions = [eq(approvalRequests.approverUserId, params.ownerUserId)]
    if (params.botSessionIds.length > 0) {
      conditions.push(inArray(approvalRequests.requestedByAgentSessionId, params.botSessionIds))
    }
    if (params.botWorkspaceIds.length > 0) {
      conditions.push(inArray(approvalRequests.workspaceId, params.botWorkspaceIds))
    }
    const rows = await getDrizzleDb()
      .select()
      .from(approvalRequests)
      .where(conditions.length === 1 ? conditions[0] : or(...conditions)!)
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1000)
    return rows.map(mapApprovalRow)
  },
})

export const postgresBotAttributionStore = createPostgresBotAttributionStore()
