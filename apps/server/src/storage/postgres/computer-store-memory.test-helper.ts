// [INPUT]: Test calls matching the ComputerStore interface.
// [OUTPUT]: In-memory ComputerStore with the same transactional/unique semantics as the Postgres store.
// [POS]: Focused test fixture for service and store semantics without requiring Postgres.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerAuditLogRecord,
  ComputerBotBindingRecord,
  ComputerControlLeaseRecord,
  ComputerDesktopSessionRecord,
  ComputerDesktopViewerRecord,
  ComputerEnrollmentRecord,
  ComputerRecord,
  ComputerStore,
  ConsumeComputerEnrollmentResult,
} from './computer-store'
import { parseComputerAuditCursor } from './computer-store'

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

type MemoryState = {
  computers: Map<string, ComputerRecord>
  enrollments: Map<string, ComputerEnrollmentRecord>
  sessions: Map<string, ComputerDesktopSessionRecord>
  viewers: Map<string, ComputerDesktopViewerRecord>
  leases: Map<string, ComputerControlLeaseRecord>
  bindings: Map<string, ComputerBotBindingRecord>
  audits: ComputerAuditLogRecord[]
}

const createState = (): MemoryState => ({
  computers: new Map(),
  enrollments: new Map(),
  sessions: new Map(),
  viewers: new Map(),
  leases: new Map(),
  bindings: new Map(),
  audits: [],
})

export const createInMemoryComputerStore = () => {
  const state = createState()

  const closeSessionArtifacts = (computerId: string, at: string, reason: string) => {
    const closed: ComputerDesktopSessionRecord[] = []
    for (const session of state.sessions.values()) {
      if (session.computerId !== computerId || session.closedAt) {
        continue
      }
      session.status = 'closed'
      session.closedAt = at
      session.closeReason = reason
      session.updatedAt = at
      closed.push(clone(session))
      for (const viewer of state.viewers.values()) {
        if (
          viewer.sessionId === session.id
          && (viewer.status === 'connecting' || viewer.status === 'connected' || viewer.status === 'disconnected')
        ) {
          viewer.status = 'revoked'
          viewer.leftAt = at
        }
      }
    }
    for (const lease of state.leases.values()) {
      if (lease.computerId === computerId && !lease.releasedAt) {
        lease.releasedAt = at
        lease.releaseReason = reason
      }
    }
    return closed
  }

  const findActiveLease = (computerId: string, surface: string) => {
    for (const lease of state.leases.values()) {
      if (lease.computerId === computerId && lease.surface === surface && !lease.releasedAt) {
        return lease
      }
    }
    return null
  }

  const appendAudit = (record: ComputerAuditLogRecord) => {
    state.audits.push(clone(record))
  }

  const sameHolder = (lease: ComputerControlLeaseRecord, input: {
    holderKind: 'human' | 'agent'
    holderUserId?: string
    holderAgentId?: string
    holderConnectionId?: string
  }) => (
    lease.holderKind === input.holderKind
    && lease.holderUserId === input.holderUserId
    && lease.holderAgentId === input.holderAgentId
    && lease.holderConnectionId === input.holderConnectionId
    && Boolean(lease.holderConnectionId)
  )

  const store: ComputerStore = {
    async createEnrollment(record) {
      state.enrollments.set(record.id, clone(record))
      return clone(record)
    },

    async consumeEnrollment(codeHash, consumedAt): Promise<ConsumeComputerEnrollmentResult> {
      const record = [...state.enrollments.values()].find((item) => item.codeHash === codeHash)
      if (!record) {
        return { status: 'missing' }
      }
      if (record.consumedAt) {
        return { status: 'used', record: clone(record) }
      }
      if (new Date(record.expiresAt).getTime() <= new Date(consumedAt).getTime()) {
        return { status: 'expired', record: clone(record) }
      }
      record.consumedAt = consumedAt
      return { status: 'consumed', record: clone(record) }
    },

    async getComputer(computerId) {
      const record = state.computers.get(computerId)
      return record ? clone(record) : null
    },

    async listComputersByOwner(ownerUserId) {
      return [...state.computers.values()]
        .filter((record) => record.ownerUserId === ownerUserId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(clone)
    },

    async createOrUpdateComputer(record, audit) {
      const existing = state.computers.get(record.id)
      const next = clone({
        ...record,
        createdAt: existing?.createdAt ?? record.createdAt,
      })
      state.computers.set(record.id, next)
      if (audit) {
        appendAudit(audit)
      }
      return clone(next)
    },

    async deleteComputer(computerId) {
      return state.computers.delete(computerId)
    },

    async updateComputerFields(computerId, patch) {
      const current = state.computers.get(computerId)
      if (!current) {
        return null
      }
      Object.assign(current, patch)
      return clone(current)
    },

    async recordApprovalAttempt(params) {
      const current = state.computers.get(params.computerId)
      if (!current) {
        return null
      }
      current.approvalAttempts = params.attempts
      current.updatedAt = params.updatedAt
      return clone(current)
    },

    async updateApprovalCode(params) {
      const current = state.computers.get(params.computerId)
      if (!current) {
        return null
      }
      current.approvalCodeHash = params.approvalCodeHash
      current.approvalCodeExpiresAt = params.approvalCodeExpiresAt
      current.approvalAttempts = 0
      current.updatedAt = params.updatedAt
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async approveComputer(params) {
      const current = state.computers.get(params.computerId)
      if (!current || current.ownerUserId !== params.ownerUserId || current.approvalStatus !== 'pending_approval') {
        return null
      }
      current.approvalStatus = 'approved'
      current.approvedAt = params.approvedAt
      current.approvedByUserId = params.approvedByUserId
      current.approvalCodeHash = undefined
      current.approvalCodeExpiresAt = undefined
      current.approvalAttempts = 0
      current.accessPolicy = {
        allowRemoteDesktop: params.allowRemoteDesktop,
        allowAgentControl: params.allowAgentControl === true,
      }
      current.updatedAt = params.approvedAt
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async rejectComputer(params) {
      const current = state.computers.get(params.computerId)
      if (!current || current.ownerUserId !== params.ownerUserId || current.approvalStatus !== 'pending_approval') {
        return null
      }
      current.approvalStatus = 'rejected'
      current.rejectedAt = params.rejectedAt
      current.approvalCodeHash = undefined
      current.approvalCodeExpiresAt = undefined
      current.approvalAttempts = 0
      current.updatedAt = params.rejectedAt
      closeSessionArtifacts(params.computerId, params.rejectedAt, 'computer_rejected')
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async revokeComputer(params) {
      const current = state.computers.get(params.computerId)
      if (!current || current.ownerUserId !== params.ownerUserId || current.approvalStatus === 'revoked') {
        return null
      }
      current.approvalStatus = 'revoked'
      current.revokedAt = params.revokedAt
      current.revokedByUserId = params.revokedByUserId
      current.revokedReason = params.reason
      current.approvalCodeHash = undefined
      current.approvalCodeExpiresAt = undefined
      current.approvalAttempts = 0
      current.updatedAt = params.revokedAt
      closeSessionArtifacts(params.computerId, params.revokedAt, 'computer_revoked')
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async getActiveDesktopSession(computerId) {
      const active = [...state.sessions.values()].find((session) => session.computerId === computerId && !session.closedAt)
      return active ? clone(active) : null
    },

    async getDesktopSession(sessionId) {
      const record = state.sessions.get(sessionId)
      return record ? clone(record) : null
    },

    async createDesktopSession(record) {
      const conflict = [...state.sessions.values()].some((session) => session.computerId === record.computerId && !session.closedAt)
      if (conflict || state.sessions.has(record.id)) {
        return null
      }
      state.sessions.set(record.id, clone(record))
      return clone(record)
    },

    async updateDesktopSession(sessionId, patch) {
      const current = state.sessions.get(sessionId)
      if (!current) {
        return null
      }
      Object.assign(current, patch)
      return clone(current)
    },

    async closeDesktopSession(params) {
      const current = state.sessions.get(params.sessionId)
      if (!current || current.closedAt) {
        return null
      }
      current.status = 'closed'
      current.closedAt = params.closedAt
      current.closeReason = params.reason
      current.updatedAt = params.closedAt
      for (const viewer of state.viewers.values()) {
        if (viewer.sessionId === current.id && (viewer.status === 'connecting' || viewer.status === 'connected' || viewer.status === 'disconnected')) {
          viewer.status = 'revoked'
          viewer.leftAt = params.closedAt
        }
      }
      for (const lease of state.leases.values()) {
        if (lease.computerId === current.computerId && !lease.releasedAt) {
          lease.releasedAt = params.closedAt
          lease.releaseReason = 'session_closed'
        }
      }
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async closeActiveDesktopSessions(params) {
      const closed = closeSessionArtifacts(params.computerId, params.closedAt, params.reason)
      if (params.audit) {
        appendAudit(params.audit)
      }
      return closed.map(clone)
    },

    async closeAllActiveDesktopSessions(params) {
      const computerIds = new Set<string>()
      for (const session of state.sessions.values()) {
        if (!session.closedAt) {
          computerIds.add(session.computerId)
        }
      }
      const closed: ComputerDesktopSessionRecord[] = []
      for (const computerId of computerIds) {
        closed.push(...closeSessionArtifacts(computerId, params.closedAt, params.reason))
      }
      return closed.map(clone)
    },

    async markActiveDesktopSessionsHostDisconnected(params) {
      const changed: ComputerDesktopSessionRecord[] = []
      for (const session of state.sessions.values()) {
        if (session.computerId === params.computerId && !session.closedAt) {
          session.status = 'waiting_host'
          session.hostDisconnectedAt = params.at
          session.updatedAt = params.at
          changed.push(clone(session))
        }
      }
      for (const lease of state.leases.values()) {
        if (lease.computerId === params.computerId && !lease.releasedAt) {
          lease.releasedAt = params.at
          lease.releaseReason = 'host_disconnected'
        }
      }
      return changed
    },

    async createViewer(record) {
      state.viewers.set(record.id, clone(record))
      return clone(record)
    },

    async getViewer(viewerId) {
      const record = state.viewers.get(viewerId)
      return record ? clone(record) : null
    },

    async updateViewer(viewerId, patch) {
      const current = state.viewers.get(viewerId)
      if (!current) {
        return null
      }
      Object.assign(current, patch)
      return clone(current)
    },

    async listViewersForSession(sessionId) {
      return [...state.viewers.values()]
        .filter((viewer) => viewer.sessionId === sessionId)
        .sort((left, right) => left.joinedAt.localeCompare(right.joinedAt))
        .map(clone)
    },

    async revokeViewer(params) {
      const current = state.viewers.get(params.viewerId)
      if (!current) {
        return null
      }
      current.status = 'revoked'
      current.leftAt = params.leftAt
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async getActiveControlLease(computerId, surface = 'pointer') {
      const active = findActiveLease(computerId, surface)
      return active ? clone(active) : null
    },

    async acquireControlLease(input) {
      const computer = state.computers.get(input.computerId)
      if (!computer) {
        return { ok: false, reason: 'computer_not_found' }
      }
      const active = findActiveLease(input.computerId, input.surface)
      if (active) {
        if (sameHolder(active, input)) {
          return { ok: true, lease: clone(active), idempotent: true }
        }
        return { ok: false, reason: 'control_busy', holder: clone(active) }
      }
      computer.leaseEpoch += 1
      const lease: ComputerControlLeaseRecord = {
        id: input.leaseId,
        computerId: input.computerId,
        surface: input.surface,
        holderKind: input.holderKind,
        holderUserId: input.holderUserId,
        holderAgentId: input.holderAgentId,
        holderConnectionId: input.holderConnectionId,
        holderLabel: input.holderLabel,
        epoch: computer.leaseEpoch,
        acquiredAt: input.acquiredAt,
        lastHeartbeatAt: input.acquiredAt,
        expiresAt: input.expiresAt,
      }
      state.leases.set(lease.id, clone(lease))
      if (input.audit) {
        appendAudit({
          ...input.audit,
          leaseId: lease.id,
          metadata: {
            ...(input.audit.metadata ?? {}),
            epoch: lease.epoch,
            holderKind: lease.holderKind,
            holderConnectionId: lease.holderConnectionId,
          },
        })
      }
      return { ok: true, lease: clone(lease), idempotent: false }
    },

    async takeoverControlLease(input) {
      const computer = state.computers.get(input.computerId)
      if (!computer) {
        return { ok: false, reason: 'computer_not_found' }
      }
      const active = findActiveLease(input.computerId, input.surface)
      let previousLease: ComputerControlLeaseRecord | undefined
      if (active) {
        active.releasedAt = input.acquiredAt
        active.releaseReason = 'takeover'
        previousLease = clone(active)
      }
      computer.leaseEpoch += 1
      const lease: ComputerControlLeaseRecord = {
        id: input.leaseId,
        computerId: input.computerId,
        surface: input.surface,
        holderKind: input.holderKind,
        holderUserId: input.holderUserId,
        holderAgentId: input.holderAgentId,
        holderConnectionId: input.holderConnectionId,
        holderLabel: input.holderLabel,
        epoch: computer.leaseEpoch,
        acquiredAt: input.acquiredAt,
        lastHeartbeatAt: input.acquiredAt,
        expiresAt: input.expiresAt,
      }
      state.leases.set(lease.id, clone(lease))
      if (input.audit) {
        appendAudit({
          ...input.audit,
          leaseId: lease.id,
          metadata: {
            ...(input.audit.metadata ?? {}),
            epoch: lease.epoch,
            previousLeaseId: previousLease?.id,
            previousEpoch: previousLease?.epoch,
          },
        })
      }
      return { ok: true, lease: clone(lease), previousLease }
    },

    async releaseControlLease(input) {
      const active = findActiveLease(input.computerId, input.surface)
      if (!active) {
        return null
      }
      if (input.leaseId && active.id !== input.leaseId) {
        return null
      }
      if (input.holderConnectionId && active.holderConnectionId !== input.holderConnectionId) {
        return null
      }
      active.releasedAt = input.releasedAt
      active.releaseReason = input.reason
      if (input.audit) {
        appendAudit({
          ...input.audit,
          leaseId: active.id,
          metadata: {
            ...(input.audit.metadata ?? {}),
            epoch: active.epoch,
            releaseReason: input.reason,
          },
        })
      }
      return clone(active)
    },

    async heartbeatControlLease(params) {
      const active = findActiveLease(params.computerId, params.surface)
      if (
        !active
        || active.id !== params.leaseId
        || active.epoch !== params.epoch
      ) {
        return null
      }
      active.lastHeartbeatAt = params.heartbeatAt
      active.expiresAt = params.expiresAt
      return clone(active)
    },

    async releaseActiveLeasesForComputer(params) {
      const released: ComputerControlLeaseRecord[] = []
      for (const lease of state.leases.values()) {
        if (lease.computerId === params.computerId && !lease.releasedAt) {
          lease.releasedAt = params.releasedAt
          lease.releaseReason = params.reason
          released.push(clone(lease))
        }
      }
      if (params.audit) {
        appendAudit(params.audit)
      }
      return released
    },

    async releaseAllActiveLeases(params) {
      const released: ComputerControlLeaseRecord[] = []
      for (const lease of state.leases.values()) {
        if (!lease.releasedAt) {
          lease.releasedAt = params.releasedAt
          lease.releaseReason = params.reason
          released.push(clone(lease))
        }
      }
      return released
    },

    async createBotBinding(record, audit) {
      const activeConflict = [...state.bindings.values()].find((item) => (
        item.agentId === record.agentId && !item.revokedAt
      ))
      if (activeConflict) {
        return { ok: false, reason: 'agent_already_bound', binding: clone(activeConflict) }
      }
      state.bindings.set(record.id, clone(record))
      if (audit) {
        appendAudit(audit)
      }
      return { ok: true, binding: clone(record) }
    },

    async getBotBinding(bindingId) {
      const record = state.bindings.get(bindingId)
      return record ? clone(record) : null
    },

    async getActiveBotBindingForAgent(agentId) {
      const record = [...state.bindings.values()].find((item) => item.agentId === agentId && !item.revokedAt)
      return record ? clone(record) : null
    },

    async listBotBindingsForComputer(computerId) {
      return [...state.bindings.values()]
        .filter((item) => item.computerId === computerId)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(clone)
    },

    async listActiveBotBindingsForOwner(ownerUserId) {
      return [...state.bindings.values()]
        .filter((item) => item.ownerUserId === ownerUserId && !item.revokedAt)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(clone)
    },

    async updateBotBinding(input) {
      const current = state.bindings.get(input.bindingId)
      if (!current) {
        return null
      }
      if (input.permissions !== undefined) current.permissions = clone(input.permissions)
      if (input.status !== undefined) current.status = input.status
      if (input.revokedAt !== undefined) current.revokedAt = input.revokedAt
      if (input.revokedByUserId !== undefined) current.revokedByUserId = input.revokedByUserId
      if (input.revokeReason !== undefined) current.revokeReason = input.revokeReason
      current.updatedAt = input.updatedAt
      if (input.audit) {
        appendAudit(input.audit)
      }
      return clone(current)
    },

    async revokeBotBinding(params) {
      const current = state.bindings.get(params.bindingId)
      if (!current || current.revokedAt) {
        return null
      }
      current.status = 'revoked'
      current.revokedAt = params.revokedAt
      current.revokedByUserId = params.revokedByUserId
      current.revokeReason = params.reason
      current.updatedAt = params.revokedAt
      if (params.audit) {
        appendAudit(params.audit)
      }
      return clone(current)
    },

    async revokeActiveBotBindingsForComputer(params) {
      const revoked: ComputerBotBindingRecord[] = []
      for (const binding of state.bindings.values()) {
        if (binding.computerId === params.computerId && !binding.revokedAt) {
          binding.status = 'revoked'
          binding.revokedAt = params.revokedAt
          binding.revokedByUserId = params.revokedByUserId
          binding.revokeReason = params.reason
          binding.updatedAt = params.revokedAt
          revoked.push(clone(binding))
        }
      }
      return revoked
    },

    async appendAuditLog(record) {
      appendAudit(record)
    },

    async listAuditLogs(params) {
      const limit = Math.max(1, Math.min(200, Math.floor(params.limit ?? 50)))
      const cursor = parseComputerAuditCursor(params.cursor ? `${params.cursor.createdAt}|${params.cursor.id}` : undefined)
      const sorted = [...state.audits]
        .filter((item) => item.computerId === params.computerId)
        .filter((item) => {
          if (!cursor) {
            return true
          }
          if (item.createdAt < cursor.createdAt) {
            return true
          }
          return item.createdAt === cursor.createdAt && item.id < cursor.id
        })
        .sort((left, right) => {
          const byTime = right.createdAt.localeCompare(left.createdAt)
          return byTime !== 0 ? byTime : right.id.localeCompare(left.id)
        })
      const hasMore = sorted.length > limit
      const items = sorted.slice(0, limit).map(clone)
      const last = items[items.length - 1]
      return {
        items,
        nextCursor: hasMore && last ? `${last.createdAt}|${last.id}` : undefined,
      }
    },
  }

  return {
    store,
    state,
  }
}
