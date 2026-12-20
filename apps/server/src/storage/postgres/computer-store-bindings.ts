// [INPUT]: BOT <-> Computer binding CRUD requests and optional audit drafts.
// [OUTPUT]: Drizzle implementation for computer_bot_bindings with active-per-BOT uniqueness semantics.
// [POS]: Postgres persistence for P2 BOT Computer bindings.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, desc, eq, isNull } from 'drizzle-orm'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { computerBotBindings } from './schema'
import type { ComputerStore } from './computer-store-types'
import { cloneRecord, insertAuditLog, isUniqueViolation, mapBotBindingRow } from './computer-store-rows'

export const createComputerBindingMethods = (): Pick<
  ComputerStore,
  | 'createBotBinding'
  | 'getBotBinding'
  | 'getActiveBotBindingForAgent'
  | 'listBotBindingsForComputer'
  | 'listActiveBotBindingsForOwner'
  | 'updateBotBinding'
  | 'revokeBotBinding'
  | 'revokeActiveBotBindingsForComputer'
> => ({
  async createBotBinding(record, audit) {
    await ensurePostgresReady()
    try {
      return await getDrizzleDb().transaction(async (tx) => {
        const rows = await tx
          .insert(computerBotBindings)
          .values({
            id: record.id,
            computerId: record.computerId,
            agentId: record.agentId,
            ownerUserId: record.ownerUserId,
            status: record.status,
            permissionsJson: record.permissions,
            createdByUserId: record.createdByUserId,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            revokedAt: record.revokedAt ?? null,
            revokedByUserId: record.revokedByUserId ?? null,
            revokeReason: record.revokeReason ?? null,
          })
          .returning()
        if (audit) {
          await insertAuditLog(tx, audit)
        }
        return { ok: true as const, binding: cloneRecord(mapBotBindingRow(rows[0])) }
      })
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error
      }
      const existing = await getDrizzleDb()
        .select()
        .from(computerBotBindings)
        .where(and(
          eq(computerBotBindings.agentId, record.agentId),
          isNull(computerBotBindings.revokedAt),
        ))
        .limit(1)
      return {
        ok: false as const,
        reason: 'agent_already_bound' as const,
        ...(existing[0] ? { binding: cloneRecord(mapBotBindingRow(existing[0])) } : {}),
      }
    }
  },

  async getBotBinding(bindingId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerBotBindings)
      .where(eq(computerBotBindings.id, bindingId))
      .limit(1)
    return rows[0] ? cloneRecord(mapBotBindingRow(rows[0])) : null
  },

  async getActiveBotBindingForAgent(agentId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerBotBindings)
      .where(and(
        eq(computerBotBindings.agentId, agentId),
        isNull(computerBotBindings.revokedAt),
      ))
      .limit(1)
    return rows[0] ? cloneRecord(mapBotBindingRow(rows[0])) : null
  },

  async listBotBindingsForComputer(computerId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerBotBindings)
      .where(eq(computerBotBindings.computerId, computerId))
      .orderBy(desc(computerBotBindings.updatedAt))
    return rows.map((row) => cloneRecord(mapBotBindingRow(row)))
  },

  async listActiveBotBindingsForOwner(ownerUserId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerBotBindings)
      .where(and(
        eq(computerBotBindings.ownerUserId, ownerUserId),
        isNull(computerBotBindings.revokedAt),
      ))
      .orderBy(desc(computerBotBindings.updatedAt))
    return rows.map((row) => cloneRecord(mapBotBindingRow(row)))
  },

  async updateBotBinding(input) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const set: Partial<typeof computerBotBindings.$inferInsert> = {
        updatedAt: input.updatedAt,
      }
      if (input.permissions !== undefined) set.permissionsJson = input.permissions
      if (input.status !== undefined) set.status = input.status
      if (input.revokedAt !== undefined) set.revokedAt = input.revokedAt
      if (input.revokedByUserId !== undefined) set.revokedByUserId = input.revokedByUserId
      if (input.revokeReason !== undefined) set.revokeReason = input.revokeReason
      const rows = await tx
        .update(computerBotBindings)
        .set(set)
        .where(eq(computerBotBindings.id, input.bindingId))
        .returning()
      if (!rows[0]) {
        return null
      }
      if (input.audit) {
        await insertAuditLog(tx, input.audit)
      }
      return cloneRecord(mapBotBindingRow(rows[0]))
    })
  },

  async revokeBotBinding(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerBotBindings)
        .set({
          status: 'revoked',
          revokedAt: params.revokedAt,
          revokedByUserId: params.revokedByUserId ?? null,
          revokeReason: params.reason ?? null,
          updatedAt: params.revokedAt,
        })
        .where(and(
          eq(computerBotBindings.id, params.bindingId),
          isNull(computerBotBindings.revokedAt),
        ))
        .returning()
      if (!rows[0]) {
        return null
      }
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapBotBindingRow(rows[0]))
    })
  },

  async revokeActiveBotBindingsForComputer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerBotBindings)
        .set({
          status: 'revoked',
          revokedAt: params.revokedAt,
          revokedByUserId: params.revokedByUserId ?? null,
          revokeReason: params.reason ?? null,
          updatedAt: params.revokedAt,
        })
        .where(and(
          eq(computerBotBindings.computerId, params.computerId),
          isNull(computerBotBindings.revokedAt),
        ))
        .returning()
      return rows.map((row) => cloneRecord(mapBotBindingRow(row)))
    })
  },
})
