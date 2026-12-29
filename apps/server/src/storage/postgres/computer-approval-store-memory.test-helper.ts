// [INPUT]: Approval persistence calls matching ComputerApprovalStore.
// [OUTPUT]: In-memory approval store with the same unique-pending/atomic-transition semantics as Postgres.
// [POS]: Focused test fixture for A4 approval persistence without requiring Postgres.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  CancelPendingApprovalsInput,
  ComputerApprovalStore,
  CreatePendingApprovalInput,
  CreatePendingApprovalResult,
  ListPendingApprovalsInput,
  PersistedComputerApprovalRecord,
  TransitionPendingApprovalInput,
} from './computer-approval-store'

export type InMemoryComputerApprovalStore = {
  store: ComputerApprovalStore
  state: {
    approvals: Map<string, PersistedComputerApprovalRecord>
    transitionCalls: number
  }
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const sortByCreatedAt = (records: PersistedComputerApprovalRecord[]) => (
  [...records].sort((left, right) => (
    left.createdAt.localeCompare(right.createdAt) || left.approvalId.localeCompare(right.approvalId)
  ))
)

export const createInMemoryComputerApprovalStore = (): InMemoryComputerApprovalStore => {
  const state = {
    approvals: new Map<string, PersistedComputerApprovalRecord>(),
    transitionCalls: 0,
  }

  const store: ComputerApprovalStore = {
    async createPendingApproval(input: CreatePendingApprovalInput): Promise<CreatePendingApprovalResult> {
      if (state.approvals.has(input.approvalId)) {
        return { ok: false, reason: 'duplicate_pending' }
      }
      for (const existing of state.approvals.values()) {
        if (existing.interactionId === input.interactionId) {
          return { ok: false, reason: 'duplicate_pending' }
        }
        if (existing.status === 'pending' && existing.botId === input.botId) {
          return { ok: false, reason: 'duplicate_pending' }
        }
      }
      const record: PersistedComputerApprovalRecord = {
        approvalId: input.approvalId,
        interactionId: input.interactionId,
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        computerId: input.computerId,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.workspaceSessionId ? { workspaceSessionId: input.workspaceSessionId } : {}),
        ...(input.promptRequestId ? { promptRequestId: input.promptRequestId } : {}),
        tool: input.tool,
        title: input.title,
        ...(input.prompt ? { prompt: input.prompt } : {}),
        reason: input.reason,
        argsSummary: clone(input.argsSummary),
        status: 'pending',
        ...(input.metadata ? { metadata: clone(input.metadata) } : {}),
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
        version: 1,
      }
      state.approvals.set(record.approvalId, record)
      return { ok: true, record: clone(record) }
    },

    async getApproval(approvalId) {
      const record = state.approvals.get(approvalId)
      return record ? clone(record) : null
    },

    async getApprovalByInteractionId(interactionId) {
      for (const record of state.approvals.values()) {
        if (record.interactionId === interactionId) return clone(record)
      }
      return null
    },

    async hasPendingApprovalForBot(botId) {
      for (const record of state.approvals.values()) {
        if (record.botId === botId && record.status === 'pending') return true
      }
      return false
    },

    async listPendingApprovals(input?: ListPendingApprovalsInput) {
      return sortByCreatedAt([...state.approvals.values()].filter((record) => (
        record.status === 'pending'
        && (!input?.ownerUserId || record.ownerUserId === input.ownerUserId)
        && (!input?.botId || record.botId === input.botId)
        && (!input?.computerId || record.computerId === input.computerId)
      ))).map(clone)
    },

    async listApprovalsForBotOwner(ownerUserId, botId, limit = 200) {
      const bounded = Math.max(1, Math.min(500, Math.floor(limit)))
      return [...state.approvals.values()]
        .filter((record) => record.ownerUserId === ownerUserId && record.botId === botId)
        .sort((left, right) => (
          right.createdAt.localeCompare(left.createdAt) || right.approvalId.localeCompare(left.approvalId)
        ))
        .slice(0, bounded)
        .map(clone)
    },

    async transitionPendingApproval(input: TransitionPendingApprovalInput) {
      const existing = state.approvals.get(input.approvalId)
      if (!existing || existing.status !== 'pending') return null
      if (input.expectedOwnerUserId && existing.ownerUserId !== input.expectedOwnerUserId) return null
      if (input.expectedBotId && existing.botId !== input.expectedBotId) return null
      state.transitionCalls += 1
      const next: PersistedComputerApprovalRecord = {
        ...existing,
        status: input.to,
        ...(input.resolvedBy ? { resolvedBy: input.resolvedBy } : {}),
        resolvedAt: input.resolvedAt,
        updatedAt: input.resolvedAt,
        version: existing.version + 1,
        ...(input.result !== undefined ? { result: clone(input.result) } : {}),
        ...(input.error !== undefined ? { error: clone(input.error) } : {}),
        ...(input.metadata !== undefined ? { metadata: clone(input.metadata) } : {}),
      }
      state.approvals.set(input.approvalId, next)
      return clone(next)
    },

    async cancelPendingApprovals(input: CancelPendingApprovalsInput) {
      if (!input.botId && !input.computerId && !input.sessionId) return []
      const updated: PersistedComputerApprovalRecord[] = []
      for (const [approvalId, existing] of state.approvals.entries()) {
        if (existing.status !== 'pending') continue
        if (input.botId && existing.botId !== input.botId) continue
        if (input.computerId && existing.computerId !== input.computerId) continue
        if (input.sessionId && existing.sessionId !== input.sessionId) continue
        const next: PersistedComputerApprovalRecord = {
          ...existing,
          status: 'canceled',
          resolvedBy: input.resolvedBy ?? 'system',
          resolvedAt: input.resolvedAt,
          updatedAt: input.resolvedAt,
          version: existing.version + 1,
          ...(input.metadata !== undefined ? { metadata: clone(input.metadata) } : {}),
        }
        state.approvals.set(approvalId, next)
        updated.push(clone(next))
      }
      return sortByCreatedAt(updated)
    },

    async expireOverduePending(now) {
      const updated: PersistedComputerApprovalRecord[] = []
      for (const [approvalId, existing] of state.approvals.entries()) {
        if (existing.status !== 'pending' || existing.expiresAt > now) continue
        const next: PersistedComputerApprovalRecord = {
          ...existing,
          status: 'expired',
          resolvedBy: 'system',
          resolvedAt: now,
          updatedAt: now,
          version: existing.version + 1,
        }
        state.approvals.set(approvalId, next)
        updated.push(clone(next))
      }
      return sortByCreatedAt(updated)
    },
  }

  return { store, state }
}
