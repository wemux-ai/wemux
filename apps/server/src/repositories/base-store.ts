// [INPUT]: Postgres/Drizzle connection and lightweight base table ids.
// [OUTPUT]: CRUD persistence helpers for bases, base_fields, base_records, base_views, base_confirmations, base_audit_events.
// [POS]: Storage layer for T-87 lightweight base prototype; contains no authorization logic (see base-service.ts).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import type {
  BaseConfirmationRecord,
  BaseFieldRecord,
  BaseRecordRecord,
  BaseTableRecord,
  BaseViewRecord,
} from '@shared/types'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import {
  baseAuditEvents,
  baseConfirmations,
  baseFields,
  baseRecords,
  bases,
  baseViews,
} from '../storage/postgres/schema-core'

type BaseRow = typeof bases.$inferSelect
type BaseFieldRow = typeof baseFields.$inferSelect
type BaseRecordRow = typeof baseRecords.$inferSelect
type BaseViewRow = typeof baseViews.$inferSelect
type BaseAuditEventRow = typeof baseAuditEvents.$inferSelect

const nowIso = () => new Date().toISOString()

const mapBase = (row: BaseRow): BaseTableRecord => ({
  id: row.id,
  driveFileId: row.driveFileId,
  workspaceId: row.workspaceId,
  title: row.title,
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const mapField = (row: BaseFieldRow): BaseFieldRecord => ({
  id: row.id,
  baseId: row.baseId,
  key: row.key,
  name: row.name,
  type: row.type,
  options: row.options ?? [],
  required: row.required,
  sortOrder: row.sortOrder,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const mapRecord = (row: BaseRecordRow): BaseRecordRecord => ({
  id: row.id,
  baseId: row.baseId,
  values: row.values ?? {},
  version: row.version,
  createdBy: row.createdBy,
  updatedBy: row.updatedBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const mapView = (row: BaseViewRow): BaseViewRecord => ({
  id: row.id,
  baseId: row.baseId,
  name: row.name,
  type: row.type,
  config: row.config ?? {},
  sortOrder: row.sortOrder,
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const mapConfirmation = (row: typeof baseConfirmations.$inferSelect): BaseConfirmationRecord => ({
  id: row.id,
  baseId: row.baseId,
  workspaceId: row.workspaceId,
  action: row.action,
  targetType: row.targetType,
  targetId: row.targetId,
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

// ---------- bases ----------

export const insertBase = async (input: {
  id?: string
  driveFileId: string
  workspaceId: string | null
  title: string
  createdBy: string
}): Promise<BaseTableRecord> => {
  const now = nowIso()
  const row: BaseRow = {
    id: input.id ?? randomUUID(),
    driveFileId: input.driveFileId,
    workspaceId: input.workspaceId,
    title: input.title,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(bases).values(row)
  return mapBase(row)
}

export const getBaseById = async (baseId: string): Promise<BaseTableRecord | null> => {
  const rows = await getDrizzleDb().select().from(bases).where(eq(bases.id, baseId)).limit(1)
  return rows[0] ? mapBase(rows[0]) : null
}

export const getBaseByDriveFileId = async (driveFileId: string): Promise<BaseTableRecord | null> => {
  const rows = await getDrizzleDb().select().from(bases).where(eq(bases.driveFileId, driveFileId)).limit(1)
  return rows[0] ? mapBase(rows[0]) : null
}

export const updateBaseTitle = async (baseId: string, title: string): Promise<void> => {
  await getDrizzleDb().update(bases).set({ title, updatedAt: nowIso() }).where(eq(bases.id, baseId))
}

export const listBasesByScope = async (workspaceId: string | null, userId: string): Promise<BaseTableRecord[]> => {
  const condition = workspaceId
    ? eq(bases.workspaceId, workspaceId)
    : and(sql`${bases.workspaceId} is null`, eq(bases.createdBy, userId))
  const rows = await getDrizzleDb().select().from(bases).where(condition).orderBy(desc(bases.updatedAt))
  return rows.map(mapBase)
}

export const touchBase = async (baseId: string): Promise<void> => {
  await getDrizzleDb().update(bases).set({ updatedAt: nowIso() }).where(eq(bases.id, baseId))
}

// ---------- fields ----------

export const listBaseFields = async (baseId: string): Promise<BaseFieldRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseFields)
    .where(eq(baseFields.baseId, baseId))
    .orderBy(asc(baseFields.sortOrder), asc(baseFields.createdAt))
  return rows.map(mapField)
}

export const insertBaseField = async (input: {
  baseId: string
  key: string
  name: string
  type: BaseFieldRecord['type']
  options?: BaseFieldRecord['options']
  required?: boolean
  sortOrder: number
}): Promise<BaseFieldRecord> => {
  const now = nowIso()
  const row: BaseFieldRow = {
    id: randomUUID(),
    baseId: input.baseId,
    key: input.key,
    name: input.name,
    type: input.type,
    options: input.options ?? [],
    required: input.required ?? false,
    sortOrder: input.sortOrder,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(baseFields).values(row)
  return mapField(row)
}

export const updateBaseFieldRow = async (input: {
  baseId: string
  key: string
  name?: string
  required?: boolean
}): Promise<BaseFieldRecord | null> => {
  const patch: Record<string, unknown> = { updatedAt: nowIso() }
  if (input.name !== undefined) patch.name = input.name
  if (input.required !== undefined) patch.required = input.required
  const rows = await getDrizzleDb()
    .update(baseFields)
    .set(patch)
    .where(and(eq(baseFields.baseId, input.baseId), eq(baseFields.key, input.key)))
    .returning()
  return rows[0] ? mapField(rows[0]) : null
}

export const deleteBaseFieldRow = async (baseId: string, key: string): Promise<boolean> => {
  const rows = await getDrizzleDb()
    .delete(baseFields)
    .where(and(eq(baseFields.baseId, baseId), eq(baseFields.key, key)))
    .returning({ id: baseFields.id })
  return rows.length > 0
}

// ---------- records ----------

export const listBaseRecords = async (baseId: string): Promise<BaseRecordRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseRecords)
    .where(eq(baseRecords.baseId, baseId))
    .orderBy(asc(baseRecords.createdAt), asc(baseRecords.id))
  return rows.map(mapRecord)
}

export const getBaseRecordById = async (baseId: string, recordId: string): Promise<BaseRecordRecord | null> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseRecords)
    .where(and(eq(baseRecords.baseId, baseId), eq(baseRecords.id, recordId)))
    .limit(1)
  return rows[0] ? mapRecord(rows[0]) : null
}

export const insertBaseRecord = async (input: {
  baseId: string
  values: Record<string, unknown>
  actorId: string
}): Promise<BaseRecordRecord> => {
  const now = nowIso()
  const row: BaseRecordRow = {
    id: randomUUID(),
    baseId: input.baseId,
    values: input.values,
    version: 1,
    createdBy: input.actorId,
    updatedBy: input.actorId,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(baseRecords).values(row)
  return mapRecord(row)
}

/** Optimistic-concurrency update: only succeeds when the stored version matches expectedVersion. */
export const updateBaseRecord = async (input: {
  baseId: string
  recordId: string
  values: Record<string, unknown>
  actorId: string
  expectedVersion: number
}): Promise<BaseRecordRecord | null> => {
  const updated = await getDrizzleDb()
    .update(baseRecords)
    .set({
      values: input.values,
      version: input.expectedVersion + 1,
      updatedBy: input.actorId,
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(baseRecords.baseId, input.baseId),
        eq(baseRecords.id, input.recordId),
        eq(baseRecords.version, input.expectedVersion),
      ),
    )
    .returning()
  return updated[0] ? mapRecord(updated[0]) : null
}

export const deleteBaseRecord = async (baseId: string, recordId: string): Promise<boolean> => {
  const deleted = await getDrizzleDb()
    .delete(baseRecords)
    .where(and(eq(baseRecords.baseId, baseId), eq(baseRecords.id, recordId)))
    .returning({ id: baseRecords.id })
  return deleted.length > 0
}

// ---------- views ----------

export const listBaseViews = async (baseId: string): Promise<BaseViewRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseViews)
    .where(eq(baseViews.baseId, baseId))
    .orderBy(asc(baseViews.sortOrder), asc(baseViews.createdAt))
  return rows.map(mapView)
}

export const insertBaseView = async (input: {
  baseId: string
  name: string
  config: BaseViewRecord['config']
  sortOrder: number
  createdBy: string
}): Promise<BaseViewRecord> => {
  const now = nowIso()
  const row: BaseViewRow = {
    id: randomUUID(),
    baseId: input.baseId,
    name: input.name,
    type: 'grid',
    config: input.config ?? {},
    sortOrder: input.sortOrder,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(baseViews).values(row)
  return mapView(row)
}

// ---------- confirmations ----------

export const insertBaseConfirmation = async (input: {
  baseId: string
  workspaceId: string | null
  action: BaseConfirmationRecord['action']
  targetType?: BaseConfirmationRecord['targetType']
  targetId: string
  payloadHash: string
  requestedByType: 'user' | 'agent'
  requestedById: string
  requestedByAgentId: string | null
  expiresAt: string
}): Promise<BaseConfirmationRecord> => {
  const row: typeof baseConfirmations.$inferInsert = {
    id: randomUUID(),
    baseId: input.baseId,
    workspaceId: input.workspaceId,
    action: input.action,
    targetType: input.targetType ?? 'record',
    targetId: input.targetId,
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
  const inserted = await getDrizzleDb().insert(baseConfirmations).values(row).returning()
  return mapConfirmation(inserted[0]!)
}

export const listPendingBaseConfirmationsForBase = async (baseId: string): Promise<BaseConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseConfirmations)
    .where(and(
      eq(baseConfirmations.baseId, baseId),
      eq(baseConfirmations.status, 'pending'),
      gt(baseConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(baseConfirmations.createdAt))
    .limit(50)
  return rows.map(mapConfirmation)
}

export const listPendingBaseConfirmationsByScope = async (workspaceId: string | null, limit = 50): Promise<BaseConfirmationRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseConfirmations)
    .where(and(
      workspaceId === null ? isNull(baseConfirmations.workspaceId) : eq(baseConfirmations.workspaceId, workspaceId),
      eq(baseConfirmations.status, 'pending'),
      gt(baseConfirmations.expiresAt, nowIso()),
    ))
    .orderBy(desc(baseConfirmations.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50))
  return rows.map(mapConfirmation)
}

export const getBaseConfirmationById = async (confirmationId: string): Promise<BaseConfirmationRecord | null> => {
  const rows = await getDrizzleDb()
    .select()
    .from(baseConfirmations)
    .where(eq(baseConfirmations.id, confirmationId))
    .limit(1)
  return rows[0] ? mapConfirmation(rows[0]) : null
}

export const decideBaseConfirmation = async (input: {
  confirmationId: string
  status: 'approved' | 'rejected'
  decidedBy: string
}): Promise<BaseConfirmationRecord | null> => {
  const updated = await getDrizzleDb()
    .update(baseConfirmations)
    .set({ status: input.status, decidedBy: input.decidedBy, decidedAt: nowIso() })
    .where(and(eq(baseConfirmations.id, input.confirmationId), eq(baseConfirmations.status, 'pending')))
    .returning()
  return updated[0] ? mapConfirmation(updated[0]) : null
}

/** Atomically consume an approved confirmation so it can be used at most once. */
export const consumeBaseConfirmation = async (confirmationId: string): Promise<boolean> => {
  const updated = await getDrizzleDb()
    .update(baseConfirmations)
    .set({ status: 'consumed' })
    .where(and(eq(baseConfirmations.id, confirmationId), eq(baseConfirmations.status, 'approved')))
    .returning({ id: baseConfirmations.id })
  return updated.length > 0
}

// ---------- audit ----------

export const appendBaseAudit = async (input: {
  workspaceId: string | null
  baseId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: BaseAuditEventRow['action']
  targetType: string
  targetId: string
  summary?: Record<string, unknown>
}): Promise<void> => {
  await getDrizzleDb().insert(baseAuditEvents).values({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    baseId: input.baseId,
    actorType: input.actorType,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    summary: input.summary ?? {},
    createdAt: nowIso(),
  })
}

export const listBaseAudit = async (baseId: string, limit = 100): Promise<BaseAuditEventRow[]> => {
  return getDrizzleDb()
    .select()
    .from(baseAuditEvents)
    .where(eq(baseAuditEvents.baseId, baseId))
    .orderBy(desc(baseAuditEvents.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500))
}
