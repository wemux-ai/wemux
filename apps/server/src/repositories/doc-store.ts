// [INPUT]: Doc mutation audit snapshots + agent confirmation flow inputs.
// [OUTPUT]: CRUD helpers for doc_audit_events and doc_confirmations.
// [POS]: Storage layer for T-87 Phase 1 docs MVP; authorization lives in services/doc-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { and, desc, eq, gt, isNull } from 'drizzle-orm'
import type { DocAuditEventRecord, DocConfirmationRecord } from '@shared/types'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { docAuditEvents, docConfirmations } from '../storage/postgres/schema-core'

const nowIso = () => new Date().toISOString()

const mapConfirmation = (row: typeof docConfirmations.$inferSelect): DocConfirmationRecord => ({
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

export const appendDocAudit = async (input: {
  workspaceId: string | null
  fileId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: DocAuditEventRecord['action']
  summary?: Record<string, unknown>
}): Promise<void> => {
  await getDrizzleDb().insert(docAuditEvents).values({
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

export const listDocAudit = async (fileId: string, limit = 100): Promise<DocAuditEventRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(docAuditEvents)
    .where(eq(docAuditEvents.fileId, fileId))
    .orderBy(desc(docAuditEvents.createdAt))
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

export const insertDocConfirmation = async (input: {
  fileId: string
  workspaceId: string | null
  action: DocConfirmationRecord['action']
  payloadHash: string
  requestedByType: 'user' | 'agent'
  requestedById: string
  requestedByAgentId: string | null
  expiresAt: string
}): Promise<DocConfirmationRecord> => {
  const row: typeof docConfirmations.$inferInsert = {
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
  const inserted = await getDrizzleDb().insert(docConfirmations).values(row).returning()
  return mapConfirmation(inserted[0]!)
}

export const listPendingDocConfirmationsForFile = async (fileId: string): Promise<DocConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(docConfirmations)
    .where(and(
      eq(docConfirmations.fileId, fileId),
      eq(docConfirmations.status, 'pending'),
      gt(docConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(docConfirmations.createdAt))
    .limit(50)
  return rows.map(mapConfirmation)
}

export const listPendingDocConfirmationsByScope = async (workspaceId: string | null, limit = 50): Promise<DocConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(docConfirmations)
    .where(and(
      workspaceId === null ? isNull(docConfirmations.workspaceId) : eq(docConfirmations.workspaceId, workspaceId),
      eq(docConfirmations.status, 'pending'),
      gt(docConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(docConfirmations.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50))
  return rows.map(mapConfirmation)
}

export const getDocConfirmationById = async (confirmationId: string): Promise<DocConfirmationRecord | null> => {
  const rows = await getDrizzleDb().select().from(docConfirmations).where(eq(docConfirmations.id, confirmationId)).limit(1)
  return rows[0] ? mapConfirmation(rows[0]) : null
}

export const decideDocConfirmationRow = async (input: {
  confirmationId: string
  status: 'approved' | 'rejected'
  decidedBy: string
}): Promise<DocConfirmationRecord | null> => {
  const updated = await getDrizzleDb()
    .update(docConfirmations)
    .set({ status: input.status, decidedBy: input.decidedBy, decidedAt: nowIso() })
    .where(and(eq(docConfirmations.id, input.confirmationId), eq(docConfirmations.status, 'pending')))
    .returning()
  return updated[0] ? mapConfirmation(updated[0]) : null
}

export const consumeDocConfirmation = async (confirmationId: string): Promise<boolean> => {
  const updated = await getDrizzleDb()
    .update(docConfirmations)
    .set({ status: 'consumed' })
    .where(and(eq(docConfirmations.id, confirmationId), eq(docConfirmations.status, 'approved')))
    .returning({ id: docConfirmations.id })
  return updated.length > 0
}
