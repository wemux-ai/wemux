/**
 * [INPUT]: Per-user encrypted Composio connection rows from Drizzle/Postgres or an in-memory test store.
 * [OUTPUT]: Connection store CRUD contract keyed by userId; raw token fields are always ciphertext.
 * [POS]: Persistence boundary for Composio Connect OAuth connections; one row per user for isolation.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { eq } from 'drizzle-orm'
import { getDrizzleDb } from '../../storage/postgres/drizzle-db'
import { ensurePostgresReady } from '../../storage/postgres/db'
import { composioConnections } from '../../storage/postgres/schema'

export type ComposioConnectionRecord = {
  id: string
  userId: string
  clientId: string
  clientSecretEncrypted: string | null
  redirectUri: string
  tokenEndpoint: string
  mcpUrl: string
  accessTokenEncrypted: string
  refreshTokenEncrypted: string | null
  tokenExpiresAt: string | null
  scopes: string | null
  createdAt: string
  updatedAt: string
}

export type ComposioConnectionStore = {
  getByUserId: (userId: string) => Promise<ComposioConnectionRecord | null>
  upsert: (record: ComposioConnectionRecord) => Promise<void>
  deleteByUserId: (userId: string) => Promise<boolean>
}

export const createInMemoryComposioConnectionStore = (): {
  store: ComposioConnectionStore
  records: Map<string, ComposioConnectionRecord>
} => {
  const records = new Map<string, ComposioConnectionRecord>()
  const store: ComposioConnectionStore = {
    getByUserId: async (userId) => {
      const record = records.get(userId)
      return record ? { ...record } : null
    },
    upsert: async (record) => {
      records.set(record.userId, { ...record })
    },
    deleteByUserId: async (userId) => records.delete(userId),
  }
  return { store, records }
}

export const createPostgresComposioConnectionStore = (): ComposioConnectionStore => ({
  getByUserId: async (userId) => {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(composioConnections)
      .where(eq(composioConnections.userId, userId))
      .limit(1)
    return rows[0] ?? null
  },
  upsert: async (record) => {
    await ensurePostgresReady()
    await getDrizzleDb()
      .insert(composioConnections)
      .values(record)
      .onConflictDoUpdate({
        target: composioConnections.userId,
        set: {
          clientId: record.clientId,
          clientSecretEncrypted: record.clientSecretEncrypted,
          redirectUri: record.redirectUri,
          tokenEndpoint: record.tokenEndpoint,
          mcpUrl: record.mcpUrl,
          accessTokenEncrypted: record.accessTokenEncrypted,
          refreshTokenEncrypted: record.refreshTokenEncrypted,
          tokenExpiresAt: record.tokenExpiresAt,
          scopes: record.scopes,
          updatedAt: record.updatedAt,
        },
      })
  },
  deleteByUserId: async (userId) => {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .delete(composioConnections)
      .where(eq(composioConnections.userId, userId))
      .returning({ id: composioConnections.id })
    return rows.length > 0
  },
})
