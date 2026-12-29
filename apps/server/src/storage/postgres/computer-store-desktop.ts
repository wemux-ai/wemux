// [INPUT]: Desktop session, viewer, and control lease persistence requests.
// [OUTPUT]: Drizzle implementation methods for sessions/viewers/leases with CAS and active-uniqueness semantics.
// [POS]: Desktop session/viewer/control lease persistence methods (Postgres).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, asc, eq, isNull, or } from 'drizzle-orm'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { computerControlLeases, computerDesktopSessions, computerDesktopViewers, computers } from './schema'
import type { ComputerControlLeaseRecord, ComputerStore } from './computer-store-types'
import {
  cloneRecord,
  findActiveLease,
  insertAuditLog,
  isUniqueViolation,
  mapDesktopSessionRow,
  mapLeaseRow,
  mapViewerRow,
  revokeSessionArtifactsInTx,
  sameLeaseHolder,
} from './computer-store-rows'

export const createComputerDesktopMethods = (): Pick<ComputerStore, 'getActiveDesktopSession' | 'getDesktopSession' | 'createDesktopSession' | 'updateDesktopSession' | 'closeDesktopSession' | 'closeActiveDesktopSessions' | 'closeAllActiveDesktopSessions' | 'markActiveDesktopSessionsHostDisconnected' | 'createViewer' | 'getViewer' | 'updateViewer' | 'listViewersForSession' | 'revokeViewer' | 'getActiveControlLease' | 'acquireControlLease' | 'takeoverControlLease' | 'releaseControlLease' | 'heartbeatControlLease' | 'releaseActiveLeasesForComputer' | 'releaseAllActiveLeases'> => ({
  async getActiveDesktopSession(computerId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerDesktopSessions)
      .where(and(
        eq(computerDesktopSessions.computerId, computerId),
        isNull(computerDesktopSessions.closedAt),
      ))
      .limit(1)
    return rows[0] ? cloneRecord(mapDesktopSessionRow(rows[0])) : null
  },

  async getDesktopSession(sessionId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerDesktopSessions)
      .where(eq(computerDesktopSessions.id, sessionId))
      .limit(1)
    return rows[0] ? cloneRecord(mapDesktopSessionRow(rows[0])) : null
  },

  async createDesktopSession(record) {
    await ensurePostgresReady()
    try {
      const rows = await getDrizzleDb()
        .insert(computerDesktopSessions)
        .values({
          id: record.id,
          computerId: record.computerId,
          ownerUserId: record.ownerUserId,
          createdByUserId: record.createdByUserId,
          status: record.status,
          transport: record.transport,
          codec: record.codec,
          hostTunnelTokenHash: record.hostTunnelTokenHash,
          hostTunnelConnectionId: record.hostTunnelConnectionId ?? null,
          nodeId: record.nodeId ?? null,
          hostConnectedAt: record.hostConnectedAt ?? null,
          hostDisconnectedAt: record.hostDisconnectedAt ?? null,
          configJson: record.config,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          closedAt: record.closedAt ?? null,
          closeReason: record.closeReason ?? null,
        })
        .returning()
      return rows[0] ? cloneRecord(mapDesktopSessionRow(rows[0])) : null
    } catch (error) {
      if (isUniqueViolation(error)) {
        return null
      }
      throw error
    }
  },

  async updateDesktopSession(sessionId, patch) {
    await ensurePostgresReady()
    const set: Partial<typeof computerDesktopSessions.$inferInsert> = {}
    if (patch.status !== undefined) set.status = patch.status
    if (patch.codec !== undefined) set.codec = patch.codec
    if (patch.hostTunnelTokenHash !== undefined) set.hostTunnelTokenHash = patch.hostTunnelTokenHash
    if (patch.hostTunnelConnectionId !== undefined) set.hostTunnelConnectionId = patch.hostTunnelConnectionId
    if (patch.nodeId !== undefined) set.nodeId = patch.nodeId
    if (patch.hostConnectedAt !== undefined) set.hostConnectedAt = patch.hostConnectedAt
    if (patch.hostDisconnectedAt !== undefined) set.hostDisconnectedAt = patch.hostDisconnectedAt
    if (patch.config !== undefined) set.configJson = patch.config
    if (patch.updatedAt !== undefined) set.updatedAt = patch.updatedAt
    const rows = Object.keys(set).length === 0
      ? await getDrizzleDb().select().from(computerDesktopSessions).where(eq(computerDesktopSessions.id, sessionId)).limit(1)
      : await getDrizzleDb().update(computerDesktopSessions).set(set).where(eq(computerDesktopSessions.id, sessionId)).returning()
    return rows[0] ? cloneRecord(mapDesktopSessionRow(rows[0])) : null
  },

  async closeDesktopSession(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerDesktopSessions)
        .set({
          status: 'closed',
          closedAt: params.closedAt,
          closeReason: params.reason,
          updatedAt: params.closedAt,
        })
        .where(and(
          eq(computerDesktopSessions.id, params.sessionId),
          isNull(computerDesktopSessions.closedAt),
        ))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      await tx
        .update(computerDesktopViewers)
        .set({ status: 'revoked', leftAt: params.closedAt })
        .where(and(
          eq(computerDesktopViewers.sessionId, params.sessionId),
          or(eq(computerDesktopViewers.status, 'connecting'), eq(computerDesktopViewers.status, 'connected'), eq(computerDesktopViewers.status, 'disconnected')),
        ))
      await tx
        .update(computerControlLeases)
        .set({ releasedAt: params.closedAt, releaseReason: 'session_closed' })
        .where(and(
          eq(computerControlLeases.computerId, row.computerId),
          isNull(computerControlLeases.releasedAt),
        ))
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapDesktopSessionRow(row))
    })
  },

  async closeActiveDesktopSessions(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const sessions = await revokeSessionArtifactsInTx(tx, params.computerId, params.closedAt, params.reason)
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return sessions.map((session) => cloneRecord(session))
    })
  },

  async closeAllActiveDesktopSessions(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const activeComputerRows = await tx
        .selectDistinct({ computerId: computerDesktopSessions.computerId })
        .from(computerDesktopSessions)
        .where(isNull(computerDesktopSessions.closedAt))
      const closedSessions = []
      for (const active of activeComputerRows) {
        const closed = await revokeSessionArtifactsInTx(tx, active.computerId, params.closedAt, params.reason)
        closedSessions.push(...closed)
      }
      return closedSessions.map((session) => cloneRecord(session))
    })
  },

  async markActiveDesktopSessionsHostDisconnected(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerDesktopSessions)
        .set({
          status: 'waiting_host',
          hostDisconnectedAt: params.at,
          updatedAt: params.at,
        })
        .where(and(
          eq(computerDesktopSessions.computerId, params.computerId),
          isNull(computerDesktopSessions.closedAt),
        ))
        .returning()
      await tx
        .update(computerControlLeases)
        .set({ releasedAt: params.at, releaseReason: 'host_disconnected' })
        .where(and(
          eq(computerControlLeases.computerId, params.computerId),
          isNull(computerControlLeases.releasedAt),
        ))
      return rows.map((row) => cloneRecord(mapDesktopSessionRow(row)))
    })
  },

  async createViewer(record) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .insert(computerDesktopViewers)
      .values({
        id: record.id,
        sessionId: record.sessionId,
        ownerUserId: record.ownerUserId,
        clientDeviceId: record.clientDeviceId ?? null,
        clientLabel: record.clientLabel ?? null,
        clientKind: record.clientKind ?? null,
        status: record.status,
        viewerTokenHash: record.viewerTokenHash,
        viewerTokenExpiresAt: record.viewerTokenExpiresAt ?? null,
        connectionId: record.connectionId ?? null,
        capabilitiesJson: record.capabilities ?? null,
        joinedAt: record.joinedAt,
        lastHeartbeatAt: record.lastHeartbeatAt ?? null,
        leftAt: record.leftAt ?? null,
      })
      .returning()
    return cloneRecord(mapViewerRow(rows[0]))
  },

  async getViewer(viewerId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerDesktopViewers)
      .where(eq(computerDesktopViewers.id, viewerId))
      .limit(1)
    return rows[0] ? cloneRecord(mapViewerRow(rows[0])) : null
  },

  async updateViewer(viewerId, patch) {
    await ensurePostgresReady()
    const set: Partial<typeof computerDesktopViewers.$inferInsert> = {}
    if (patch.status !== undefined) set.status = patch.status
    if (patch.viewerTokenHash !== undefined) set.viewerTokenHash = patch.viewerTokenHash
    if (patch.viewerTokenExpiresAt !== undefined) set.viewerTokenExpiresAt = patch.viewerTokenExpiresAt
    if (patch.connectionId !== undefined) set.connectionId = patch.connectionId
    if (patch.capabilities !== undefined) set.capabilitiesJson = patch.capabilities
    if (patch.lastHeartbeatAt !== undefined) set.lastHeartbeatAt = patch.lastHeartbeatAt
    if (patch.leftAt !== undefined) set.leftAt = patch.leftAt
    const rows = Object.keys(set).length === 0
      ? await getDrizzleDb().select().from(computerDesktopViewers).where(eq(computerDesktopViewers.id, viewerId)).limit(1)
      : await getDrizzleDb().update(computerDesktopViewers).set(set).where(eq(computerDesktopViewers.id, viewerId)).returning()
    return rows[0] ? cloneRecord(mapViewerRow(rows[0])) : null
  },

  async listViewersForSession(sessionId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerDesktopViewers)
      .where(eq(computerDesktopViewers.sessionId, sessionId))
      .orderBy(asc(computerDesktopViewers.joinedAt), asc(computerDesktopViewers.id))
    return rows.map((row) => cloneRecord(mapViewerRow(row)))
  },

  async revokeViewer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerDesktopViewers)
        .set({ status: 'revoked', leftAt: params.leftAt })
        .where(eq(computerDesktopViewers.id, params.viewerId))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return cloneRecord(mapViewerRow(row))
    })
  },

  async getActiveControlLease(computerId, surface = 'pointer') {
    await ensurePostgresReady()
    const row = await findActiveLease(getDrizzleDb(), computerId, surface)
    return row ? cloneRecord(mapLeaseRow(row)) : null
  },

  async acquireControlLease(input) {
    await ensurePostgresReady()
    try {
      return await getDrizzleDb().transaction(async (tx) => {
        const computerRows = await tx
          .select({ id: computers.id, leaseEpoch: computers.leaseEpoch })
          .from(computers)
          .where(eq(computers.id, input.computerId))
          .limit(1)
        if (!computerRows[0]) {
          return { ok: false as const, reason: 'computer_not_found' as const }
        }
        const activeRow = await findActiveLease(tx, input.computerId, input.surface)
        if (activeRow) {
          const active = mapLeaseRow(activeRow)
          if (sameLeaseHolder(active, input)) {
            return { ok: true as const, lease: cloneRecord(active), idempotent: true }
          }
          return { ok: false as const, reason: 'control_busy' as const, holder: cloneRecord(active) }
        }
        const epochRows = await tx
          .update(computers)
          .set({ leaseEpoch: computerRows[0].leaseEpoch + 1 })
          .where(eq(computers.id, input.computerId))
          .returning({ leaseEpoch: computers.leaseEpoch })
        const epoch = epochRows[0]?.leaseEpoch ?? computerRows[0].leaseEpoch + 1
        const leaseRows = await tx
          .insert(computerControlLeases)
          .values({
            id: input.leaseId,
            computerId: input.computerId,
            surface: input.surface,
            holderKind: input.holderKind,
            holderUserId: input.holderUserId ?? null,
            holderAgentId: input.holderAgentId ?? null,
            holderConnectionId: input.holderConnectionId ?? null,
            holderLabel: input.holderLabel ?? null,
            epoch,
            acquiredAt: input.acquiredAt,
            lastHeartbeatAt: input.acquiredAt,
            expiresAt: input.expiresAt,
            releasedAt: null,
            releaseReason: null,
          })
          .returning()
        const lease = cloneRecord(mapLeaseRow(leaseRows[0]))
        if (input.audit) {
          await insertAuditLog(tx, {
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
        return { ok: true as const, lease, idempotent: false }
      })
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error
      }
      const activeRow = await findActiveLease(getDrizzleDb(), input.computerId, input.surface)
      if (activeRow) {
        return { ok: false, reason: 'control_busy', holder: cloneRecord(mapLeaseRow(activeRow)) }
      }
      return { ok: false, reason: 'computer_not_found' }
    }
  },

  async takeoverControlLease(input) {
    await ensurePostgresReady()
    try {
      return await getDrizzleDb().transaction(async (tx) => {
        const computerRows = await tx
          .select({ id: computers.id, leaseEpoch: computers.leaseEpoch })
          .from(computers)
          .where(eq(computers.id, input.computerId))
          .limit(1)
        if (!computerRows[0]) {
          return { ok: false as const, reason: 'computer_not_found' as const }
        }
        const activeRow = await findActiveLease(tx, input.computerId, input.surface)
        let previousLease: ComputerControlLeaseRecord | undefined
        if (activeRow) {
          const releasedRows = await tx
            .update(computerControlLeases)
            .set({
              releasedAt: input.acquiredAt,
              releaseReason: 'takeover',
            })
            .where(and(
              eq(computerControlLeases.id, activeRow.id),
              isNull(computerControlLeases.releasedAt),
            ))
            .returning()
          previousLease = releasedRows[0] ? cloneRecord(mapLeaseRow(releasedRows[0])) : cloneRecord(mapLeaseRow(activeRow))
        }
        const epochRows = await tx
          .update(computers)
          .set({ leaseEpoch: computerRows[0].leaseEpoch + 1 })
          .where(eq(computers.id, input.computerId))
          .returning({ leaseEpoch: computers.leaseEpoch })
        const epoch = epochRows[0]?.leaseEpoch ?? computerRows[0].leaseEpoch + 1
        const leaseRows = await tx
          .insert(computerControlLeases)
          .values({
            id: input.leaseId,
            computerId: input.computerId,
            surface: input.surface,
            holderKind: input.holderKind,
            holderUserId: input.holderUserId ?? null,
            holderAgentId: input.holderAgentId ?? null,
            holderConnectionId: input.holderConnectionId ?? null,
            holderLabel: input.holderLabel ?? null,
            epoch,
            acquiredAt: input.acquiredAt,
            lastHeartbeatAt: input.acquiredAt,
            expiresAt: input.expiresAt,
            releasedAt: null,
            releaseReason: null,
          })
          .returning()
        const lease = cloneRecord(mapLeaseRow(leaseRows[0]))
        if (input.audit) {
          await insertAuditLog(tx, {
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
        return { ok: true as const, lease, previousLease }
      })
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: 'taken_over' }
      }
      throw error
    }
  },

  async releaseControlLease(input) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const activeRow = await findActiveLease(tx, input.computerId, input.surface)
      if (!activeRow) {
        return null
      }
      const active = mapLeaseRow(activeRow)
      if (input.leaseId && active.id !== input.leaseId) {
        return null
      }
      if (input.holderConnectionId && active.holderConnectionId !== input.holderConnectionId) {
        return null
      }
      const rows = await tx
        .update(computerControlLeases)
        .set({
          releasedAt: input.releasedAt,
          releaseReason: input.reason,
        })
        .where(and(
          eq(computerControlLeases.id, active.id),
          isNull(computerControlLeases.releasedAt),
        ))
        .returning()
      const row = rows[0]
      if (!row) {
        return null
      }
      if (input.audit) {
        await insertAuditLog(tx, {
          ...input.audit,
          leaseId: row.id,
          metadata: {
            ...(input.audit.metadata ?? {}),
            epoch: row.epoch,
            releaseReason: input.reason,
          },
        })
      }
      return cloneRecord(mapLeaseRow(row))
    })
  },

  async heartbeatControlLease(params) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .update(computerControlLeases)
      .set({
        lastHeartbeatAt: params.heartbeatAt,
        expiresAt: params.expiresAt,
      })
      .where(and(
        eq(computerControlLeases.computerId, params.computerId),
        eq(computerControlLeases.surface, params.surface),
        eq(computerControlLeases.id, params.leaseId),
        eq(computerControlLeases.epoch, params.epoch),
        isNull(computerControlLeases.releasedAt),
      ))
      .returning()
    return rows[0] ? cloneRecord(mapLeaseRow(rows[0])) : null
  },

  async releaseActiveLeasesForComputer(params) {
    await ensurePostgresReady()
    return getDrizzleDb().transaction(async (tx) => {
      const rows = await tx
        .update(computerControlLeases)
        .set({ releasedAt: params.releasedAt, releaseReason: params.reason })
        .where(and(
          eq(computerControlLeases.computerId, params.computerId),
          isNull(computerControlLeases.releasedAt),
        ))
        .returning()
      if (params.audit) {
        await insertAuditLog(tx, params.audit)
      }
      return rows.map((row) => cloneRecord(mapLeaseRow(row)))
    })
  },

  async releaseAllActiveLeases(params) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .update(computerControlLeases)
      .set({ releasedAt: params.releasedAt, releaseReason: params.reason })
      .where(isNull(computerControlLeases.releasedAt))
      .returning()
    return rows.map((row) => cloneRecord(mapLeaseRow(row)))
  },
})
