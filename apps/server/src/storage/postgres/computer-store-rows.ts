// [INPUT]: Drizzle row types and SQL transaction helpers for Computer persistence.
// [OUTPUT]: Row mappers, audit insertion, unique conflict detection, and transactional cleanup helpers.
// [POS]: Internal storage row-mapping helpers shared by Computer core and desktop/lease stores.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, eq, isNull, or } from 'drizzle-orm'
import { cloneJson } from './helpers'
import { getDrizzleDb, type DrizzleDb } from './drizzle-db'
import {
  computerAuditLogs,
  computerBotBindings,
  computerControlLeases,
  computerDesktopSessions,
  computerDesktopViewers,
  computerEnrollments,
  computers,
} from './schema'
import type {
  ComputerAuditDraft,
  ComputerAuditLogRecord,
  ComputerBotBindingRecord,
  ComputerControlLeaseRecord,
  ComputerDesktopSessionRecord,
  ComputerDesktopViewerRecord,
  ComputerEnrollmentRecord,
  ComputerRecord,
} from './computer-store-types'

export type ComputerRow = typeof computers.$inferSelect
export type EnrollmentRow = typeof computerEnrollments.$inferSelect
export type DesktopSessionRow = typeof computerDesktopSessions.$inferSelect
export type ViewerRow = typeof computerDesktopViewers.$inferSelect
export type LeaseRow = typeof computerControlLeases.$inferSelect
export type BotBindingRow = typeof computerBotBindings.$inferSelect
export type AuditRow = typeof computerAuditLogs.$inferSelect
export type ComputerStoreTx = Parameters<Parameters<DrizzleDb['transaction']>[0]>[0]

export const mapComputerRow = (row: ComputerRow): ComputerRecord => ({
  id: row.id,
  ownerUserId: row.ownerUserId,
  name: row.name,
  platform: row.platform,
  osVersion: row.osVersion ?? undefined,
  arch: row.arch ?? undefined,
  approvalStatus: row.approvalStatus,
  approvalCodeHash: row.approvalCodeHash ?? undefined,
  approvalCodeExpiresAt: row.approvalCodeExpiresAt ?? undefined,
  approvalAttempts: row.approvalAttempts ?? 0,
  approvedAt: row.approvedAt ?? undefined,
  approvedByUserId: row.approvedByUserId ?? undefined,
  rejectedAt: row.rejectedAt ?? undefined,
  revokedAt: row.revokedAt ?? undefined,
  revokedByUserId: row.revokedByUserId ?? undefined,
  revokedReason: row.revokedReason ?? undefined,
  accessPolicy: row.accessPolicyJson,
  hostCapabilities: row.hostCapabilitiesJson ?? undefined,
  leaseEpoch: row.leaseEpoch ?? 0,
  lastSeenAt: row.lastSeenAt ?? undefined,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export const mapEnrollmentRow = (row: EnrollmentRow): ComputerEnrollmentRecord => ({
  id: row.id,
  ownerUserId: row.ownerUserId,
  codeHash: row.codeHash,
  createdByAuthSessionId: row.createdByAuthSessionId ?? undefined,
  expiresAt: row.expiresAt,
  consumedAt: row.consumedAt ?? undefined,
  consumedExecutorId: row.consumedExecutorId ?? undefined,
  createdAt: row.createdAt,
})

export const mapDesktopSessionRow = (row: DesktopSessionRow): ComputerDesktopSessionRecord => ({
  id: row.id,
  computerId: row.computerId,
  ownerUserId: row.ownerUserId,
  createdByUserId: row.createdByUserId,
  status: row.status,
  transport: row.transport,
  codec: row.codec,
  hostTunnelTokenHash: row.hostTunnelTokenHash,
  hostTunnelConnectionId: row.hostTunnelConnectionId ?? undefined,
  nodeId: row.nodeId ?? undefined,
  hostConnectedAt: row.hostConnectedAt ?? undefined,
  hostDisconnectedAt: row.hostDisconnectedAt ?? undefined,
  config: row.configJson,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  closedAt: row.closedAt ?? undefined,
  closeReason: row.closeReason ?? undefined,
})

export const mapViewerRow = (row: ViewerRow): ComputerDesktopViewerRecord => ({
  id: row.id,
  sessionId: row.sessionId,
  ownerUserId: row.ownerUserId,
  clientDeviceId: row.clientDeviceId ?? undefined,
  clientLabel: row.clientLabel ?? undefined,
  clientKind: row.clientKind ?? undefined,
  status: row.status,
  viewerTokenHash: row.viewerTokenHash,
  viewerTokenExpiresAt: row.viewerTokenExpiresAt ?? undefined,
  connectionId: row.connectionId ?? undefined,
  capabilities: row.capabilitiesJson ?? undefined,
  joinedAt: row.joinedAt,
  lastHeartbeatAt: row.lastHeartbeatAt ?? undefined,
  leftAt: row.leftAt ?? undefined,
})

export const mapLeaseRow = (row: LeaseRow): ComputerControlLeaseRecord => ({
  id: row.id,
  computerId: row.computerId,
  surface: row.surface,
  holderKind: row.holderKind ?? undefined,
  holderUserId: row.holderUserId ?? undefined,
  holderAgentId: row.holderAgentId ?? undefined,
  holderConnectionId: row.holderConnectionId ?? undefined,
  holderLabel: row.holderLabel ?? undefined,
  epoch: row.epoch,
  acquiredAt: row.acquiredAt,
  lastHeartbeatAt: row.lastHeartbeatAt,
  expiresAt: row.expiresAt,
  releasedAt: row.releasedAt ?? undefined,
  releaseReason: row.releaseReason ?? undefined,
})

export const mapBotBindingRow = (row: BotBindingRow): ComputerBotBindingRecord => ({
  id: row.id,
  computerId: row.computerId,
  agentId: row.agentId,
  ownerUserId: row.ownerUserId,
  status: row.status,
  permissions: row.permissionsJson,
  createdByUserId: row.createdByUserId,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  revokedAt: row.revokedAt ?? undefined,
  revokedByUserId: row.revokedByUserId ?? undefined,
  revokeReason: row.revokeReason ?? undefined,
})

export const mapAuditRow = (row: AuditRow): ComputerAuditLogRecord => ({
  id: row.id,
  computerId: row.computerId,
  sessionId: row.sessionId ?? undefined,
  viewerId: row.viewerId ?? undefined,
  leaseId: row.leaseId ?? undefined,
  actorType: row.actorType,
  actorId: row.actorId ?? undefined,
  eventType: row.eventType,
  surface: row.surface ?? undefined,
  metadata: row.metadataJson ?? undefined,
  ip: row.ip ?? undefined,
  userAgent: row.userAgent ?? undefined,
  createdAt: row.createdAt,
})

export const cloneRecord = <T,>(value: T): T => cloneJson(value)

export const isUniqueViolation = (error: unknown) => {
  if (!error || typeof error !== 'object') {
    return false
  }
  const direct = (error as { code?: string }).code
  const cause = (error as { cause?: { code?: string } }).cause?.code
  return direct === '23505' || cause === '23505'
}

export const insertAuditLog = async (tx: ComputerStoreTx, record: ComputerAuditDraft) => {
  await tx.insert(computerAuditLogs).values({
    id: record.id,
    computerId: record.computerId,
    sessionId: record.sessionId ?? null,
    viewerId: record.viewerId ?? null,
    leaseId: record.leaseId ?? null,
    actorType: record.actorType,
    actorId: record.actorId ?? null,
    eventType: record.eventType,
    surface: record.surface ?? null,
    metadataJson: record.metadata ?? null,
    ip: record.ip ?? null,
    userAgent: record.userAgent ?? null,
    createdAt: record.createdAt,
  })
}

export const findActiveLease = async (
  db: Pick<DrizzleDb, 'select'> | ComputerStoreTx,
  computerId: string,
  surface: string,
) => {
  const rows = await db
    .select()
    .from(computerControlLeases)
    .where(and(
      eq(computerControlLeases.computerId, computerId),
      eq(computerControlLeases.surface, surface),
      isNull(computerControlLeases.releasedAt),
    ))
    .limit(1)
  return rows[0] ?? null
}

export const sameLeaseHolder = (
  lease: ComputerControlLeaseRecord,
  input: {
    holderKind: 'human' | 'agent'
    holderUserId?: string
    holderAgentId?: string
    holderConnectionId?: string
  },
) => (
  lease.holderKind === input.holderKind
  && (lease.holderUserId ?? undefined) === (input.holderUserId ?? undefined)
  && (lease.holderAgentId ?? undefined) === (input.holderAgentId ?? undefined)
  && (lease.holderConnectionId ?? undefined) === (input.holderConnectionId ?? undefined)
  && Boolean(lease.holderConnectionId)
)

export const updateComputerRowFields = async (
  tx: ComputerStoreTx,
  computerId: string,
  set: Partial<typeof computers.$inferInsert>,
) => {
  if (Object.keys(set).length === 0) {
    const rows = await tx.select().from(computers).where(eq(computers.id, computerId)).limit(1)
    return rows[0] ? mapComputerRow(rows[0]) : null
  }
  const rows = await tx.update(computers).set(set).where(eq(computers.id, computerId)).returning()
  return rows[0] ? mapComputerRow(rows[0]) : null
}

export const revokeSessionArtifactsInTx = async (tx: ComputerStoreTx, computerId: string, at: string, reason: string) => {
  await tx
    .update(computerBotBindings)
    .set({
      status: 'revoked',
      revokedAt: at,
      revokeReason: reason,
      updatedAt: at,
    })
    .where(and(
      eq(computerBotBindings.computerId, computerId),
      isNull(computerBotBindings.revokedAt),
    ))
  const closedSessions = await tx
    .update(computerDesktopSessions)
    .set({
      status: 'closed',
      closedAt: at,
      closeReason: reason,
      updatedAt: at,
    })
    .where(and(
      eq(computerDesktopSessions.computerId, computerId),
      isNull(computerDesktopSessions.closedAt),
    ))
    .returning()
  for (const session of closedSessions) {
    await tx
      .update(computerDesktopViewers)
      .set({ status: 'revoked', leftAt: at })
      .where(and(
        eq(computerDesktopViewers.sessionId, session.id),
        or(eq(computerDesktopViewers.status, 'connecting'), eq(computerDesktopViewers.status, 'connected'), eq(computerDesktopViewers.status, 'disconnected')),
      ))
  }
  await tx
    .update(computerControlLeases)
    .set({ releasedAt: at, releaseReason: reason })
    .where(and(
      eq(computerControlLeases.computerId, computerId),
      isNull(computerControlLeases.releasedAt),
    ))
  return closedSessions.map(mapDesktopSessionRow)
}
