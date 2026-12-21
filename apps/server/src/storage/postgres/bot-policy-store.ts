// [INPUT]: Owner-scoped bot_runtime_policies persistence requests.
// [OUTPUT]: Typed policy records plus Drizzle/Postgres read/upsert/delete methods.
// [POS]: Storage entrypoint for bot runtime placement policies (A1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { eq } from 'drizzle-orm'

import { botTargetFromParts, botTargetParts, type BotTarget } from '@shared/bot-placement'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { botRuntimePolicies } from './schema'

export interface BotRuntimePolicyRecord {
  botId: string
  ownerUserId: string
  defaultTarget: BotTarget
  allowAgentChoice: boolean
  allowedTargets?: BotTarget[]
  createdByUserId?: string
  updatedByUserId?: string
  createdAt: string
  updatedAt: string
}

export interface BotRuntimePolicyStore {
  getPolicy(botId: string): Promise<BotRuntimePolicyRecord | null>
  upsertPolicy(record: BotRuntimePolicyRecord): Promise<BotRuntimePolicyRecord>
  deletePolicy(botId: string): Promise<void>
}

type BotRuntimePolicyRow = typeof botRuntimePolicies.$inferSelect

const normalizeAllowedTargets = (value: unknown): BotTarget[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined
  }
  const targets: BotTarget[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const record = item as Record<string, unknown>
    const kind = typeof record.kind === 'string' ? record.kind : ''
    const targetId = typeof record.computerId === 'string'
      ? record.computerId
      : typeof record.executorId === 'string'
        ? record.executorId
        : null
    const target = botTargetFromParts(kind, targetId)
    if (target) {
      targets.push(target)
    }
  }
  return targets
}

const mapPolicyRow = (row: BotRuntimePolicyRow): BotRuntimePolicyRecord => {
  const defaultTarget = botTargetFromParts(row.defaultTargetKind, row.defaultTargetId)
  if (!defaultTarget) {
    throw new Error(`Invalid persisted bot_runtime_policies target: ${row.botId} (${row.defaultTargetKind})`)
  }
  return {
    botId: row.botId,
    ownerUserId: row.ownerUserId,
    defaultTarget,
    allowAgentChoice: row.allowAgentChoice === true,
    ...(row.allowedTargetsJson ? { allowedTargets: normalizeAllowedTargets(row.allowedTargetsJson) } : {}),
    ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
    ...(row.updatedByUserId ? { updatedByUserId: row.updatedByUserId } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export const createPostgresBotRuntimePolicyStore = (): BotRuntimePolicyStore => ({
  async getPolicy(botId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(botRuntimePolicies)
      .where(eq(botRuntimePolicies.botId, botId))
      .limit(1)
    return rows[0] ? mapPolicyRow(rows[0]) : null
  },

  async upsertPolicy(record) {
    await ensurePostgresReady()
    const { kind, targetId } = botTargetParts(record.defaultTarget)
    const values = {
      botId: record.botId,
      ownerUserId: record.ownerUserId,
      defaultTargetKind: kind,
      defaultTargetId: targetId,
      allowAgentChoice: record.allowAgentChoice,
      allowedTargetsJson: record.allowedTargets ?? null,
      createdByUserId: record.createdByUserId ?? null,
      updatedByUserId: record.updatedByUserId ?? null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
    const rows = await getDrizzleDb()
      .insert(botRuntimePolicies)
      .values(values)
      .onConflictDoUpdate({
        target: botRuntimePolicies.botId,
        set: {
          ownerUserId: values.ownerUserId,
          defaultTargetKind: values.defaultTargetKind,
          defaultTargetId: values.defaultTargetId,
          allowAgentChoice: values.allowAgentChoice,
          allowedTargetsJson: values.allowedTargetsJson,
          updatedByUserId: values.updatedByUserId,
          updatedAt: values.updatedAt,
        },
      })
      .returning()
    return mapPolicyRow(rows[0])
  },

  async deletePolicy(botId) {
    await ensurePostgresReady()
    await getDrizzleDb()
      .delete(botRuntimePolicies)
      .where(eq(botRuntimePolicies.botId, botId))
  },
})

export const postgresBotRuntimePolicyStore = createPostgresBotRuntimePolicyStore()
