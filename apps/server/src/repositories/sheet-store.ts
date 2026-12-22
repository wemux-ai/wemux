// [INPUT]: Sheet audit, confirmation and version-history rows.
// [OUTPUT]: CRUD helpers for sheet_audit_events, sheet_confirmations and sheet_versions.
// [POS]: Storage layer for the T-87 sheet MVP; authorization lives in services/sheet-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import type { SheetAuditEventRecord, SheetConfirmationRecord, SheetVersionMeta } from '@shared/types'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { sheetAuditEvents, sheetConfirmations, sheetVersions } from '../storage/postgres/schema-core'

const nowIso = () => new Date().toISOString()

const mapConfirmation = (row: typeof sheetConfirmations.$inferSelect): SheetConfirmationRecord => ({
  id: row.id,
  fileId: row.fileId,
  workspaceId: row.workspaceId,
  action: row.action,
  payloadHash: row.payloadHash,
  requestedByType: row.requestedByType,
  requestedById: row.requestedById,
  requestedByAgentId: row.requestedByAgentId,
  status: row.status,
  decidedBy: row.decidedBy,
  decidedAt: row.decidedAt,
  expiresAt: row.expiresAt,
  createdAt: row.createdAt,
})

export const appendSheetAudit = async (input: {
  workspaceId: string | null
  fileId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: SheetAuditEventRecord['action']
  summary?: Record<string, unknown>
}): Promise<void> => {
  await getDrizzleDb().insert(sheetAuditEvents).values({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    fileId: input.fileId,
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    summary: input.summary ?? {},
    createdAt: nowIso(),
  })
}

export const listSheetAudit = async (fileId: string, limit = 100): Promise<SheetAuditEventRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(sheetAuditEvents)
    .where(eq(sheetAuditEvents.fileId, fileId))
    .orderBy(desc(sheetAuditEvents.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500))
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    fileId: row.fileId,
    actorType: row.actorType,
    actorId: row.actorId,
    action: row.action,
    summary: row.summary ?? {},
    createdAt: row.createdAt,
  }))
}

export const insertSheetConfirmation = async (input: {
  fileId: string
  workspaceId: string | null
  action: SheetConfirmationRecord['action']
  payloadHash: string
  requestedByType: 'user' | 'agent'
  requestedById: string
  requestedByAgentId: string | null
  expiresAt: string
}): Promise<SheetConfirmationRecord> => {
  const row: typeof sheetConfirmations.$inferInsert = {
    id: randomUUID(),
    fileId: input.fileId,
    workspaceId: input.workspaceId,
    action: input.action,
    payloadHash: input.payloadHash,
    requestedByType: input.requestedByType,
    requestedById: input.requestedById,
    requestedByAgentId: input.requestedByAgentId,
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    expiresAt: input.expiresAt,
    createdAt: nowIso(),
  }
  const inserted = await getDrizzleDb().insert(sheetConfirmations).values(row).returning()
  return mapConfirmation(inserted[0]!)
}

export const listPendingSheetConfirmationsForFile = async (fileId: string): Promise<SheetConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(sheetConfirmations)
    .where(and(
      eq(sheetConfirmations.fileId, fileId),
      eq(sheetConfirmations.status, 'pending'),
      gt(sheetConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(sheetConfirmations.createdAt))
    .limit(50)
  return rows.map(mapConfirmation)
}

export const listPendingSheetConfirmationsByScope = async (workspaceId: string | null, limit = 50): Promise<SheetConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(sheetConfirmations)
    .where(and(
      workspaceId === null ? isNull(sheetConfirmations.workspaceId) : eq(sheetConfirmations.workspaceId, workspaceId),
      eq(sheetConfirmations.status, 'pending'),
      gt(sheetConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(sheetConfirmations.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50))
  return rows.map(mapConfirmation)
}

export const getSheetConfirmationById = async (confirmationId: string): Promise<SheetConfirmationRecord | null> => {
  const rows = await getDrizzleDb().select().from(sheetConfirmations).where(eq(sheetConfirmations.id, confirmationId)).limit(1)
  return rows[0] ? mapConfirmation(rows[0]) : null
}

export const decideSheetConfirmationRow = async (input: {
  confirmationId: string
  status: 'approved' | 'rejected'
  decidedBy: string
}): Promise<SheetConfirmationRecord | null> => {
  const updated = await getDrizzleDb()
    .update(sheetConfirmations)
    .set({ status: input.status, decidedBy: input.decidedBy, decidedAt: nowIso() })
    .where(and(eq(sheetConfirmations.id, input.confirmationId), eq(sheetConfirmations.status, 'pending')))
    .returning()
  return updated[0] ? mapConfirmation(updated[0]) : null
}

export const consumeSheetConfirmation = async (confirmationId: string): Promise<boolean> => {
  const updated = await getDrizzleDb()
    .update(sheetConfirmations)
    .set({ status: 'consumed' })
    .where(and(eq(sheetConfirmations.id, confirmationId), eq(sheetConfirmations.status, 'approved')))
    .returning({ id: sheetConfirmations.id })
  return updated.length > 0
}

export const insertSheetVersion = async (input: {
  driveFileId: string
  workspaceId: string | null
  version: number
  snapshotJson: Record<string, unknown>
  updatedBy: string
}): Promise<void> => {
  await getDrizzleDb().insert(sheetVersions).values({
    id: randomUUID(),
    driveFileId: input.driveFileId,
    workspaceId: input.workspaceId,
    version: input.version,
    snapshotJson: input.snapshotJson,
    updatedBy: input.updatedBy,
    createdAt: nowIso(),
  })
}

export const listSheetVersionMetas = async (driveFileId: string): Promise<SheetVersionMeta[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(sheetVersions)
    .where(eq(sheetVersions.driveFileId, driveFileId))
    .orderBy(desc(sheetVersions.version))
    .limit(100)
  return rows.map((row) => ({
    version: row.version,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    byteSize: JSON.stringify(row.snapshotJson).length,
  }))
}

export const getSheetVersionSnapshot = async (
  driveFileId: string,
  version: number,
): Promise<{ version: number; snapshotJson: Record<string, unknown>; updatedBy: string; createdAt: string } | null> => {
  const rows = await getDrizzleDb()
    .select()
    .from(sheetVersions)
    .where(and(eq(sheetVersions.driveFileId, driveFileId), eq(sheetVersions.version, version)))
    .limit(1)
  const row = rows[0]
  if (!row) return null
  return {
    version: row.version,
    snapshotJson: row.snapshotJson,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
  }
}
