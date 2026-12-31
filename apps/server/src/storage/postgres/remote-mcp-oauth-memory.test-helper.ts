/**
 * [INPUT]: Remote MCP OAuth connection inserts/patches.
 * [OUTPUT]: In-memory implementation of RemoteMcpOAuthStore for focused tests without Postgres.
 * [POS]: Test helper for remote MCP OAuth service/route assertions (encrypted payload checks).
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  RemoteMcpOAuthConnectionPatch,
  RemoteMcpOAuthConnectionRecord,
  RemoteMcpOAuthConnectionInsert,
  RemoteMcpOAuthStore,
} from './remote-mcp-oauth-store'

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const createInMemoryRemoteMcpOAuthStore = () => {
  const rows = new Map<string, RemoteMcpOAuthConnectionRecord>()

  const store: RemoteMcpOAuthStore = {
    async insertConnection(record: RemoteMcpOAuthConnectionInsert) {
      const row = clone(record) as RemoteMcpOAuthConnectionRecord
      rows.set(row.id, row)
      return clone(row)
    },
    async upsertConnection(record: RemoteMcpOAuthConnectionInsert) {
      const existing = [...rows.values()].find((item) => (
        item.ownerUserId === record.ownerUserId && item.serverUrl === record.serverUrl
      ))
      if (!existing) {
        return store.insertConnection(record)
      }
      const next = {
        ...existing,
        ...record,
        id: existing.id,
        ownerUserId: existing.ownerUserId,
        serverUrl: existing.serverUrl,
        createdAt: existing.createdAt,
      } as RemoteMcpOAuthConnectionRecord
      rows.set(existing.id, next)
      return clone(next)
    },
    async getConnectionById(id: string) {
      const row = rows.get(id)
      return row ? clone(row) : null
    },
    async getConnectionByOwnerAndServer(ownerUserId: string, serverUrl: string) {
      const row = [...rows.values()].find((item) => (
        item.ownerUserId === ownerUserId && item.serverUrl === serverUrl
      ))
      return row ? clone(row) : null
    },
    async listConnectionsForUser(ownerUserId: string, workspaceId?: string) {
      return [...rows.values()]
        .filter((item) => item.ownerUserId === ownerUserId)
        .filter((item) => !workspaceId?.trim() || item.workspaceId === workspaceId.trim())
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(clone)
    },
    async listConnectedConnectionsForUser(ownerUserId: string) {
      return [...rows.values()]
        .filter((item) => item.ownerUserId === ownerUserId && item.status === 'connected')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(clone)
    },
    async updateConnection(id: string, patch: RemoteMcpOAuthConnectionPatch) {
      const existing = rows.get(id)
      if (!existing) {
        return null
      }
      const next = { ...existing, ...patch, id: existing.id } as RemoteMcpOAuthConnectionRecord
      rows.set(id, next)
      return clone(next)
    },
    async deleteConnection(id: string) {
      return rows.delete(id)
    },
  }

  return { store, rows }
}
