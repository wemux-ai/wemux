// [INPUT]: Computer/enrollment/audit persistence requests from the registry service.
// [OUTPUT]: Drizzle implementation methods for computers, enrollment consumption, approval state, and audit logs.
// [POS]: Core Computer registry persistence methods (Postgres).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, asc, desc, eq, gt, isNull, lt, or } from 'drizzle-orm'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { computerAuditLogs, computerEnrollments, computers } from './schema'
import type { ComputerStore } from './computer-store-types'
import {
  cloneRecord,
  insertAuditLog,
  mapAuditRow,
  mapComputerRow,
  mapEnrollmentRow,
  revokeSessionArtifactsInTx,
  updateComputerRowFields,
} from './computer-store-rows'

export const createComputerCoreMethods = (): Pick<ComputerStore, 'createEnrollment' | 'consumeEnrollment' | 'getComputer' | 'listComputersByOwner' | 'createOrUpdateComputer' | 'deleteComputer' | 'updateComputerFields' | 'recordApprovalAttempt' | 'updateApprovalCode' | 'approveComputer' | 'rejectComputer' | 'revokeComputer' | 'appendAuditLog' | 'listAuditLogs'> => ({
  async createEnrollment(record) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .insert(computerEnrollments)
      .values({
        id: record.id,
        ownerUserId: record.ownerUserId,
        codeHash: record.codeHash,
        createdByAuthSessionId: record.createdByAuthSessionId ?? null,
        expiresAt: record.expiresAt,
        consumedAt: record.consumedAt ?? null,
        consumedExecutorId: record.consumedExecutorId ?? null,
        createdAt: record.createdAt,
      })
      .returning()
    return cloneRecord(mapEnrollmentRow(rows[0]))
  },

  async consumeEnrollment(codeHash, consumedAt) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(computerEnrollments)
        .where(eq(computerEnrollments.codeHash, codeHash))
        .limit(1)
      const existingRow = existingRows[0]
      if (!existingRow) {
        return { status: 'missing' as const }
      }
      const existingRecord = mapEnrollmentRow(existingRow)
      if (existingRecord.consumedAt) {
        return { status: 'used' as const, record: cloneRecord(existingRecord) }
      }
      if (new Date(existingRecord.expiresAt).getTime() <= new Date(consumedAt).getTime()) {
        return { status: 'expired' as const, record: cloneRecord(existingRecord) }
      }

      const updatedRows = await tx
        .update(computerEnrollments)
        .set({ consumedAt })
        .where(and(
          eq(computerEnrollments.codeHash, codeHash),
          isNull(computerEnrollments.consumedAt),
          gt(computerEnrollments.expiresAt, consumedAt),
        ))
        .returning()
      if (updatedRows[0]) {
        return { status: 'consumed' as const, record: cloneRecord(mapEnrollmentRow(updatedRows[0])) }
      }
      const latestRows = await tx
        .select()
        .from(computerEnrollments)
        .where(eq(computerEnrollments.codeHash, codeHash))
        .limit(1)
      const latest = latestRows[0] ? mapEnrollmentRow(latestRows[0]) : null
      if (!latest) {
        return { status: 'missing' as const }
      }
      if (latest.consumedAt) {
        return { status: 'used' as const, record: cloneRecord(latest) }
      }
      return { status: 'expired' as const, record: cloneRecord(latest) }
    })
  },

  async getComputer(computerId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computers)
      .where(eq(computers.id, computerId))
      .limit(1)
    return rows[0] ? cloneRecord(mapComputerRow(rows[0])) : null
  },

  async listComputersByOwner(ownerUserId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computers)
      .where(eq(computers.ownerUserId, ownerUserId))
      .orderBy(desc(computers.updatedAt), asc(computers.id))
    return rows.map((row) => cloneRecord(mapComputerRow(row)))
  },

  async createOrUpdateComputer(record, audit) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(computers)
        .where(eq(computers.id, record.id))
        .limit(1)
      const existing = existingRows[0]
      const values = {
        ownerUserId: record.ownerUserId,
        name: record.name,
        platform: record.platform,
        osVersion: record.osVersion ?? null,
        arch: record.arch ?? null,
        approvalStatus: record.approvalStatus,
        approvalCodeHash: record.approvalCodeHash ?? null,
        approvalCodeExpiresAt: record.approvalCodeExpiresAt ?? null,
        approvalAttempts: record.approvalAttempts,
        approvedAt: record.approvedAt ?? null,
        approvedByUserId: record.approvedByUserId ?? null,
        rejectedAt: record.rejectedAt ?? null,
        revokedAt: record.revokedAt ?? null,
        revokedByUserId: record.revokedByUserId ?? null,
        revokedReason: record.revokedReason ?? null,
        accessPolicyJson: record.accessPolicy,
        hostCapabilitiesJson: record.hostCapabilities ?? null,
        leaseEpoch: record.leaseEpoch,
        lastSeenAt: record.lastSeenAt ?? null,
        createdAt: existing?.createdAt ?? record.createdAt,
        updatedAt: record.updatedAt,
      }
      const rows = existing
        ? await tx.update(computers).set(values).where(eq(computers.id, record.id)).returning()
        : await tx.insert(computers).values({ id: record.id, ...values }).returning()
      if (audit) {
        await insertAuditLog(tx, audit)
      }
      return cloneRecord(mapComputerRow(rows[0]))
    })
  },

  async deleteComputer(computerId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .delete(computers)
      .where(eq(computers.id, computerId))
      .returning({ id: computers.id })
    return rows.length > 0
  },

  async updateComputerFields(computerId, patch) {
    await ensurePostgresReady()
    const set: Partial<typeof computers.$inferInsert> = {}
    if (patch.name !== undefined) set.name = patch.name
    if (patch.platform !== undefined) set.platform = patch.platform
    if (patch.osVersion !== undefined) set.osVersion = patch.osVersion
    if (patch.arch !== undefined) set.arch = patch.arch
    if (patch.accessPolicy !== undefined) set.accessPolicyJson = patch.accessPolicy
    if (patch.hostCapabilities !== undefined) set.hostCapabilitiesJson = patch.hostCapabilities
    if (patch.lastSeenAt !== undefined) set.lastSeenAt = patch.lastSeenAt
    if (patch.updatedAt !== undefined) set.updatedAt = patch.updatedAt
    return getDrizzleDb().transaction(async (tx) => updateComputerRowFields(tx, computerId, set))
  },

  async recordApprovalAttempt(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => updateComputerRowFields(tx, params.computerId, {
      approvalAttempts: params.attempts,
      updatedAt: params.updatedAt,
    }))
  },

  async updateApprovalCode(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const next = await updateComputerRowFields(tx, params.computerId, {
        approvalCodeHash: params.approvalCodeHash,
        approvalCodeExpiresAt: params.approvalCodeExpiresAt,
        approvalAttempts: 0,
        updatedAt: params.updatedAt,
      })
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return next
    })
  },

  async approveComputer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computers)
        .set({
          approvalStatus: 'approved',
          approvedAt: params.approvedAt,
          approvedByUserId: params.approvedByUserId,
          approvalCodeHash: null,
          approvalCodeExpiresAt: null,
          approvalAttempts: 0,
          accessPolicyJson: {
            allowRemoteDesktop: params.allowRemoteDesktop,
            allowAgentControl: params.allowAgentControl === true,
          },
          updatedAt: params.approvedAt,
        })
        .where(and(
          eq(computers.id, params.computerId),
          eq(computers.ownerUserId, params.ownerUserId),
          eq(computers.approvalStatus, 'pending_approval'),
        ))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapComputerRow(row))
    })
  },

  async rejectComputer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computers)
        .set({
          approvalStatus: 'rejected',
          rejectedAt: params.rejectedAt,
          approvalCodeHash: null,
          approvalCodeExpiresAt: null,
          approvalAttempts: 0,
          updatedAt: params.rejectedAt,
        })
        .where(and(
          eq(computers.id, params.computerId),
          eq(computers.ownerUserId, params.ownerUserId),
          eq(computers.approvalStatus, 'pending_approval'),
        ))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      await revokeSessionArtifactsInTx(tx, params.computerId, params.rejectedAt, 'computer_rejected')
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapComputerRow(row))
    })
  },

  async revokeComputer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computers)
        .set({
          approvalStatus: 'revoked',
          revokedAt: params.revokedAt,
          revokedByUserId: params.revokedByUserId ?? null,
          revokedReason: params.reason ?? null,
          approvalCodeHash: null,
          approvalCodeExpiresAt: null,
          approvalAttempts: 0,
          updatedAt: params.revokedAt,
        })
        .where(and(
          eq(computers.id, params.computerId),
          eq(computers.ownerUserId, params.ownerUserId),
          or(
            eq(computers.approvalStatus, 'pending_approval'),
            eq(computers.approvalStatus, 'approved'),
            eq(computers.approvalStatus, 'rejected'),
          ),
        ))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      await revokeSessionArtifactsInTx(tx, params.computerId, params.revokedAt, 'computer_revoked')
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapComputerRow(row))
    })
  },


  async appendAuditLog(record) {
    await ensurePostgresReady()
    await getDrizzleDb().insert(computerAuditLogs).values({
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
  },

  async listAuditLogs(params) {
    await ensurePostgresReady()
    const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)))
    const baseCondition = eq(computerAuditLogs.computerId, params.computerId)
    const cursorCondition = params.cursor
      ? or(
          lt(computerAuditLogs.createdAt, params.cursor.createdAt),
          and(
            eq(computerAuditLogs.createdAt, params.cursor.createdAt),
            lt(computerAuditLogs.id, params.cursor.id),
          ),
        )
      : undefined
    const rows = await getDrizzleDb()
      .select()
      .from(computerAuditLogs)
      .where(cursorCondition ? and(baseCondition, cursorCondition) : baseCondition)
      .orderBy(desc(computerAuditLogs.createdAt), desc(computerAuditLogs.id))
      .limit(limit + 1)
    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const items = pageRows.map((row) => cloneRecord(mapAuditRow(row)))
    return {
      items,
      nextCursor: hasMore && items.length > 0 ? `${items[items.length - 1].createdAt}|${items[items.length - 1].id}` : undefined,
    }
  },
})
