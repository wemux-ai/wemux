// [INPUT]: In-memory audit/approval records implementing PostgresBotAttributionStore.
// [OUTPUT]: Deterministic Bot attribution store fixture for route/service tests without Postgres.
// [POS]: Focused test helper for A3 attribution projections.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { PostgresBotAttributionStore } from './bot-attribution-store'
import type { ApprovalRequestRecord, AuditLogRecord } from './governance-store'

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const createInMemoryBotAttributionStore = () => {
  const state = {
    auditLogs: [] as AuditLogRecord[],
    approvalRequests: [] as ApprovalRequestRecord[],
  }

  const store: PostgresBotAttributionStore = {
    async listAuditLogs(ownerUserId, botId) {
      return state.auditLogs
        .filter((record) => record.ownerUserId === ownerUserId && record.botId === botId)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
        .map(clone)
    },
    async appendAuditLog(record) {
      state.auditLogs.unshift(clone(record))
    },
    async listApprovalRequests(params) {
      const sessionIds = new Set(params.botSessionIds)
      const workspaceIds = new Set(params.botWorkspaceIds)
      return state.approvalRequests
        .filter((record) => (
          record.approverUserId === params.ownerUserId
          || sessionIds.has(record.requestedByAgentSessionId)
          || (record.workspaceId ? workspaceIds.has(record.workspaceId) : false)
        ))
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .map(clone)
    },
  }

  return { store, state }
}
