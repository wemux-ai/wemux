/**
 * [INPUT]: Drizzle schema and authenticated owner scope for remote MCP OAuth connections.
 * [OUTPUT]: Encrypted remote MCP OAuth connection persistence plus an injectable store contract.
 * [POS]: Postgres store for remote_mcp_oauth_connections; encryption/redaction stays in the service layer.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { and, desc, eq } from 'drizzle-orm'
import { getDrizzleDb } from './drizzle-db'
import { remoteMcpOAuthConnections } from './schema-core'

export type RemoteMcpOAuthConnectionRecord = typeof remoteMcpOAuthConnections.$inferSelect
export type RemoteMcpOAuthConnectionInsert = typeof remoteMcpOAuthConnections.$inferInsert
export type RemoteMcpOAuthConnectionPatch = Partial<Omit<RemoteMcpOAuthConnectionInsert, 'id' | 'ownerUserId' | 'serverUrl' | 'createdAt'>>

export type RemoteMcpOAuthStore = {
  insertConnection(record: RemoteMcpOAuthConnectionInsert): Promise<RemoteMcpOAuthConnectionRecord>
  upsertConnection(record: RemoteMcpOAuthConnectionInsert): Promise<RemoteMcpOAuthConnectionRecord>
  getConnectionById(id: string): Promise<RemoteMcpOAuthConnectionRecord | null>
  getConnectionByOwnerAndServer(ownerUserId: string, serverUrl: string): Promise<RemoteMcpOAuthConnectionRecord | null>
  listConnectionsForUser(ownerUserId: string, workspaceId?: string): Promise<RemoteMcpOAuthConnectionRecord[]>
  listConnectedConnectionsForUser(ownerUserId: string): Promise<RemoteMcpOAuthConnectionRecord[]>
  updateConnection(id: string, patch: RemoteMcpOAuthConnectionPatch): Promise<RemoteMcpOAuthConnectionRecord | null>
  deleteConnection(id: string): Promise<boolean>
}

export const insertRemoteMcpOAuthConnectionRecord = async (
  record: RemoteMcpOAuthConnectionInsert,
): Promise<RemoteMcpOAuthConnectionRecord> => {
  const db = getDrizzleDb()
  const rows = await db.insert(remoteMcpOAuthConnections).values(record).returning()
  return rows[0] ?? (record as RemoteMcpOAuthConnectionRecord)
}

export const upsertRemoteMcpOAuthConnectionRecord = async (
  record: RemoteMcpOAuthConnectionInsert,
): Promise<RemoteMcpOAuthConnectionRecord> => {
  const db = getDrizzleDb()
  const { id: _id, ownerUserId: _ownerUserId, serverUrl: _serverUrl, createdAt: _createdAt, ...mutable } = record
  const rows = await db
    .insert(remoteMcpOAuthConnections)
    .values(record)
    .onConflictDoUpdate({
      target: [remoteMcpOAuthConnections.ownerUserId, remoteMcpOAuthConnections.serverUrl],
      set: mutable,
    })
    .returning()
  return rows[0] ?? (record as RemoteMcpOAuthConnectionRecord)
}

export const getRemoteMcpOAuthConnectionRecord = async (
  id: string,
): Promise<RemoteMcpOAuthConnectionRecord | null> => {
  const db = getDrizzleDb()
  const rows = await db
    .select()
    .from(remoteMcpOAuthConnections)
    .where(eq(remoteMcpOAuthConnections.id, id))
    .limit(1)
  return rows[0] ?? null
}

export const getRemoteMcpOAuthConnectionRecordByOwnerAndServer = async (
  ownerUserId: string,
  serverUrl: string,
): Promise<RemoteMcpOAuthConnectionRecord | null> => {
  const db = getDrizzleDb()
  const rows = await db
    .select()
    .from(remoteMcpOAuthConnections)
    .where(and(
      eq(remoteMcpOAuthConnections.ownerUserId, ownerUserId),
      eq(remoteMcpOAuthConnections.serverUrl, serverUrl),
    ))
    .limit(1)
  return rows[0] ?? null
}

export const listRemoteMcpOAuthConnectionRecordsForUser = async (
  ownerUserId: string,
  workspaceId?: string,
): Promise<RemoteMcpOAuthConnectionRecord[]> => {
  const db = getDrizzleDb()
  const rows = await db
    .select()
    .from(remoteMcpOAuthConnections)
    .where(workspaceId?.trim()
      ? and(eq(remoteMcpOAuthConnections.ownerUserId, ownerUserId), eq(remoteMcpOAuthConnections.workspaceId, workspaceId.trim()))
      : eq(remoteMcpOAuthConnections.ownerUserId, ownerUserId))
    .orderBy(desc(remoteMcpOAuthConnections.updatedAt))
  return rows
}

export const listConnectedRemoteMcpOAuthConnectionRecordsForUser = async (
  ownerUserId: string,
): Promise<RemoteMcpOAuthConnectionRecord[]> => {
  const db = getDrizzleDb()
  const rows = await db
    .select()
    .from(remoteMcpOAuthConnections)
    .where(and(
      eq(remoteMcpOAuthConnections.ownerUserId, ownerUserId),
      eq(remoteMcpOAuthConnections.status, 'connected'),
    ))
    .orderBy(desc(remoteMcpOAuthConnections.updatedAt))
  return rows
}

export const updateRemoteMcpOAuthConnectionRecord = async (
  id: string,
  patch: RemoteMcpOAuthConnectionPatch,
): Promise<RemoteMcpOAuthConnectionRecord | null> => {
  const db = getDrizzleDb()
  const rows = await db
    .update(remoteMcpOAuthConnections)
    .set(patch)
    .where(eq(remoteMcpOAuthConnections.id, id))
    .returning()
  return rows[0] ?? null
}

export const deleteRemoteMcpOAuthConnectionRecord = async (id: string): Promise<boolean> => {
  const db = getDrizzleDb()
  const rows = await db
    .delete(remoteMcpOAuthConnections)
    .where(eq(remoteMcpOAuthConnections.id, id))
    .returning({ id: remoteMcpOAuthConnections.id })
  return rows.length > 0
}

export const postgresRemoteMcpOAuthStore: RemoteMcpOAuthStore = {
  insertConnection: insertRemoteMcpOAuthConnectionRecord,
  upsertConnection: upsertRemoteMcpOAuthConnectionRecord,
  getConnectionById: getRemoteMcpOAuthConnectionRecord,
  getConnectionByOwnerAndServer: getRemoteMcpOAuthConnectionRecordByOwnerAndServer,
  listConnectionsForUser: listRemoteMcpOAuthConnectionRecordsForUser,
  listConnectedConnectionsForUser: listConnectedRemoteMcpOAuthConnectionRecordsForUser,
  updateConnection: updateRemoteMcpOAuthConnectionRecord,
  deleteConnection: deleteRemoteMcpOAuthConnectionRecord,
}
