// [INPUT]: Viewer/host lease acquire/takeover/release/heartbeat requests, input frames, and disconnect events.
// [OUTPUT]: Server-authoritative Computer control lease state machine with epoch fencing, sweeper, input validation/translation, and audit.
// [POS]: Control-plane authority for single-controller remote desktop input leases (P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerAuditActorType,
  DesktopControlLostReason,
  DesktopInputEvent,
  DesktopLeaseRejectionReason,
  DesktopSurface,
  LeaseHolderDto,
  LeaseStateDto,
} from '@shared/types'
import {
  postgresComputerStore,
  type ComputerAuditDraft,
  type ComputerControlLeaseRecord,
  type ComputerStore,
} from '../storage/postgres/computer-store'
import type { ComputerActorContext } from './computer-registry-support'

export const COMPUTER_CONTROL_LEASE_SURFACE: DesktopSurface = 'pointer'
export const DEFAULT_COMPUTER_CONTROL_LEASE_TTL_MS = 5_000
export const DEFAULT_COMPUTER_CONTROL_LEASE_SWEEP_INTERVAL_MS = 1_000
export const DEFAULT_COMPUTER_CONTROL_LEASE_HEARTBEAT_PERSIST_INTERVAL_MS = 5_000
export const DEFAULT_INPUT_REJECTION_AUDIT_INTERVAL_MS = 1_000
export const MAX_DESKTOP_INPUT_COORDINATE = 65_536
export const MAX_DESKTOP_INPUT_WHEEL_DELTA = 65_536
export const MAX_DESKTOP_INPUT_KEY_CODE_LENGTH = 128
export const MAX_DESKTOP_INPUT_KEY_LENGTH = 64
export const MAX_DESKTOP_INPUT_MODIFIERS = 16
export const MAX_DESKTOP_INPUT_MODIFIER_LENGTH = 32
export const MAX_DESKTOP_INPUT_TEXT_LENGTH = 2_048

export type ComputerControlLeaseRequester = {
  kind: 'human' | 'agent'
  userId?: string
  agentId?: string
  connectionId: string
  label?: string
}

export type ComputerControlLeaseStateReason =
  | 'acquired'
  | 'idempotent'
  | 'takeover'
  | 'released'
  | 'heartbeat_timeout'
  | 'disconnected'
  | 'host_disconnected'
  | 'session_closed'
  | 'computer_revoked'
  | 'server_restart'

export type ComputerControlLeaseEvent =
  | {
      type: 'lease_state'
      computerId: string
      sessionId?: string
      surface: DesktopSurface
      lease: LeaseStateDto
      reason: ComputerControlLeaseStateReason
      releasedLease?: ComputerControlLeaseRecord
    }
  | {
      type: 'control_lost'
      computerId: string
      sessionId?: string
      surface: DesktopSurface
      leaseId: string
      epoch: number
      holderKind: 'human' | 'agent'
      holderUserId?: string
      holderAgentId?: string
      holderConnectionId?: string
      reason: DesktopControlLostReason
      newHolder?: LeaseHolderDto
    }

export type ComputerControlLeaseEventInput = ComputerControlLeaseEvent
export type ComputerControlLeaseListener = (event: ComputerControlLeaseEvent) => void | Promise<void>

export type AcquireComputerControlLeaseInput = {
  computerId: string
  sessionId?: string
  surface?: DesktopSurface
  requester: ComputerControlLeaseRequester
  context?: ComputerActorContext
  at?: string
}

export type AcquireComputerControlLeaseResult =
  | {
      ok: true
      idempotent: boolean
      lease: ComputerControlLeaseRecord
      state: LeaseStateDto
    }
  | {
      ok: false
      reason: DesktopLeaseRejectionReason | 'computer_not_found' | 'invalid_request' | 'invalid_surface'
      holder?: LeaseHolderDto
      humanHasPriority?: boolean
    }

export type TakeoverComputerControlLeaseInput = {
  computerId: string
  sessionId?: string
  surface?: DesktopSurface
  requester: ComputerControlLeaseRequester
  context?: ComputerActorContext
  at?: string
}

export type TakeoverComputerControlLeaseResult =
  | {
      ok: true
      idempotent: boolean
      lease: ComputerControlLeaseRecord
      state: LeaseStateDto
      previousLease?: ComputerControlLeaseRecord
    }
  | {
      ok: false
      reason: DesktopLeaseRejectionReason | 'computer_not_found' | 'invalid_request' | 'invalid_surface'
      holder?: LeaseHolderDto
    }

export type ReleaseComputerControlLeaseInput = {
  computerId: string
  sessionId?: string
  surface?: DesktopSurface
  leaseId?: string
  holderKind?: 'human' | 'agent'
  holderUserId?: string
  holderAgentId?: string
  holderConnectionId?: string
  force?: boolean
  reason?: string
  actorType?: ComputerAuditActorType
  actorId?: string
  context?: ComputerActorContext
  at?: string
}

export type ReleaseComputerControlLeaseResult =
  | {
      ok: true
      lease: ComputerControlLeaseRecord
      state: LeaseStateDto
      reason: string
    }
  | {
      ok: false
      reason: 'not_controller' | 'lease_expired' | 'invalid_surface'
    }

export type HeartbeatComputerControlLeaseInput = {
  computerId: string
  sessionId?: string
  surface?: DesktopSurface
  leaseId: string
  epoch: number
  holderKind?: 'human' | 'agent'
  holderUserId?: string
  holderAgentId?: string
  holderConnectionId?: string
  at?: string
}

export type HeartbeatComputerControlLeaseResult =
  | {
      ok: true
      lease: ComputerControlLeaseRecord
      state: LeaseStateDto
    }
  | {
      ok: false
      reason: 'lease_expired' | 'control_lost' | 'not_controller' | 'invalid_surface'
    }

export type ValidateDesktopInputParams = {
  computerId: string
  sessionId?: string
  viewerId: string
  surface?: DesktopSurface | string
  leaseId: string
  epoch: number
  seq: number
  event: unknown
  context?: ComputerActorContext
  at?: string
}

export type DesktopInputRejectionReason = 'not_controller' | 'control_lost' | 'lease_expired' | 'invalid_event'

export type ValidateDesktopInputResult =
  | {
      ok: true
      event: DesktopInputEvent
      lease: ComputerControlLeaseRecord
      state: LeaseStateDto
    }
  | {
      ok: false
      reason: DesktopInputRejectionReason
      protocolReason: 'not_controller' | 'control_lost' | 'lease_expired'
    }

export type ComputerControlLeaseServiceDependencies = {
  store?: ComputerStore
  now?: () => string
  generateId?: () => string
  leaseTtlMs?: number
  sweepIntervalMs?: number
  heartbeatPersistIntervalMs?: number
  inputRejectionAuditIntervalMs?: number
}

type MemoryLease = {
  leaseId: string
  computerId: string
  sessionId?: string
  surface: DesktopSurface
  holderKind: 'human' | 'agent'
  holderUserId?: string
  holderAgentId?: string
  holderConnectionId?: string
  holderLabel?: string
  epoch: number
  acquiredAt: string
  lastHeartbeatAt: string
  expiresAt: string
  lastPersistAtMs: number
  lastAcceptedSeq?: number
}

type InputRejectionAuditState = {
  pendingCount: number
  lastAuditAtMs: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

const isFiniteNumber = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value)
)

const isNonEmptyTrimmedString = (value: unknown, maxLength: number): value is string => (
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength
)

const isBoundedCoordinate = (value: unknown): value is number => (
  isFiniteNumber(value) && value >= 0 && value <= MAX_DESKTOP_INPUT_COORDINATE
)

const isBoundedWheelDelta = (value: unknown): value is number => (
  isFiniteNumber(value) && Math.abs(value) <= MAX_DESKTOP_INPUT_WHEEL_DELTA
)

const normalizeSurface = (surface: string | undefined): DesktopSurface | null => (
  surface === undefined || surface === COMPUTER_CONTROL_LEASE_SURFACE
    ? COMPUTER_CONTROL_LEASE_SURFACE
    : null
)

const normalizeRequester = (requester: ComputerControlLeaseRequester): ComputerControlLeaseRequester | null => {
  if (requester.kind !== 'human' && requester.kind !== 'agent') {
    return null
  }
  const connectionId = requester.connectionId?.trim()
  if (!connectionId) {
    return null
  }
  if (requester.kind === 'agent' && !requester.agentId?.trim()) {
    return null
  }
  if (requester.kind === 'human' && !requester.userId?.trim() && !requester.agentId?.trim()) {
    // Human viewers are keyed by owner userId; allow tests to omit it only when explicitly supplied as userId.
    return {
      ...requester,
      connectionId,
      userId: requester.connectionId,
    }
  }
  return {
    ...requester,
    connectionId,
    userId: requester.userId?.trim() || undefined,
    agentId: requester.agentId?.trim() || undefined,
    label: requester.label?.trim() || undefined,
  }
}

const sameMemoryHolder = (lease: MemoryLease, requester: ComputerControlLeaseRequester) => (
  lease.holderKind === requester.kind
  && (lease.holderUserId ?? undefined) === (requester.userId ?? undefined)
  && (lease.holderAgentId ?? undefined) === (requester.agentId ?? undefined)
  && (lease.holderConnectionId ?? undefined) === (requester.connectionId ?? undefined)
  && Boolean(lease.holderConnectionId)
)

const mapProtocolControlLostReason = (reason: string): DesktopControlLostReason | null => {
  if (reason === 'takeover') return 'takeover'
  if (reason === 'heartbeat_timeout') return 'heartbeat_timeout'
  if (reason === 'host_disconnected') return 'host_disconnected'
  if (reason === 'computer_revoked' || reason === 'computer_rejected') return 'computer_revoked'
  if (
    reason === 'session_closed'
    || reason === 'owner_closed'
    || reason === 'access_policy_changed'
    || reason === 'server_restart'
  ) return 'session_closed'
  if (reason === 'released' || reason === 'viewer_left') return 'released'
  if (reason === 'disconnected' || reason === 'viewer_revoked') return null
  return 'released'
}

const mapStateReason = (reason: string): ComputerControlLeaseStateReason => {
  if (reason === 'heartbeat_timeout') return 'heartbeat_timeout'
  if (reason === 'host_disconnected') return 'host_disconnected'
  if (reason === 'computer_revoked' || reason === 'computer_rejected') return 'computer_revoked'
  if (reason === 'session_closed' || reason === 'access_policy_changed' || reason === 'owner_closed') return 'session_closed'
  if (reason === 'disconnected' || reason === 'viewer_left' || reason === 'viewer_revoked') return 'disconnected'
  if (reason === 'server_restart') return 'server_restart'
  if (reason === 'takeover') return 'takeover'
  if (reason === 'acquired') return 'acquired'
  if (reason === 'idempotent') return 'idempotent'
  return 'released'
}

export const buildLeaseHolderDto = (
  lease: Pick<ComputerControlLeaseRecord, 'holderKind' | 'holderUserId' | 'holderAgentId' | 'holderConnectionId' | 'holderLabel'>,
): LeaseHolderDto | undefined => {
  if (!lease.holderKind) {
    return undefined
  }
  const id = lease.holderKind === 'agent'
    ? lease.holderAgentId ?? lease.holderConnectionId
    : lease.holderUserId ?? lease.holderConnectionId
  if (!id) {
    return undefined
  }
  return {
    kind: lease.holderKind,
    id,
    ...(lease.holderLabel ? { name: lease.holderLabel } : {}),
  }
}

export const buildLeaseStateDto = (
  lease: ComputerControlLeaseRecord | null,
  surface: DesktopSurface = COMPUTER_CONTROL_LEASE_SURFACE,
): LeaseStateDto => {
  if (!lease) {
    return { status: 'free', surface }
  }
  return {
    status: 'controlled',
    surface,
    leaseId: lease.id,
    epoch: lease.epoch,
    holder: buildLeaseHolderDto(lease),
    acquiredAt: lease.acquiredAt,
    expiresAt: lease.expiresAt,
  }
}

export const translateDesktopInputEvent = (raw: unknown): DesktopInputEvent | null => {
  if (!isRecord(raw) || typeof raw.kind !== 'string') {
    return null
  }

  if (raw.kind === 'pointer.move') {
    if (!isBoundedCoordinate(raw.x) || !isBoundedCoordinate(raw.y)) {
      return null
    }
    if (raw.displayId !== undefined && !isNonEmptyTrimmedString(raw.displayId, 128)) {
      return null
    }
    return {
      kind: 'pointer.move',
      x: raw.x,
      y: raw.y,
      ...(typeof raw.displayId === 'string' ? { displayId: raw.displayId.trim() } : {}),
    }
  }

  if (raw.kind === 'pointer.button') {
    if (
      !isBoundedCoordinate(raw.x)
      || !isBoundedCoordinate(raw.y)
      || (raw.button !== 'left' && raw.button !== 'right' && raw.button !== 'middle')
      || (raw.action !== 'down' && raw.action !== 'up')
    ) {
      return null
    }
    if (raw.displayId !== undefined && !isNonEmptyTrimmedString(raw.displayId, 128)) {
      return null
    }
    return {
      kind: 'pointer.button',
      x: raw.x,
      y: raw.y,
      button: raw.button,
      action: raw.action,
      ...(typeof raw.displayId === 'string' ? { displayId: raw.displayId.trim() } : {}),
    }
  }

  if (raw.kind === 'pointer.wheel') {
    if (
      !isBoundedCoordinate(raw.x)
      || !isBoundedCoordinate(raw.y)
      || !isBoundedWheelDelta(raw.deltaX)
      || !isBoundedWheelDelta(raw.deltaY)
    ) {
      return null
    }
    if (raw.displayId !== undefined && !isNonEmptyTrimmedString(raw.displayId, 128)) {
      return null
    }
    return {
      kind: 'pointer.wheel',
      x: raw.x,
      y: raw.y,
      deltaX: raw.deltaX,
      deltaY: raw.deltaY,
      ...(typeof raw.displayId === 'string' ? { displayId: raw.displayId.trim() } : {}),
    }
  }

  if (raw.kind === 'key.down' || raw.kind === 'key.up') {
    if (!isNonEmptyTrimmedString(raw.code, MAX_DESKTOP_INPUT_KEY_CODE_LENGTH)) {
      return null
    }
    if (raw.key !== undefined && !isNonEmptyTrimmedString(raw.key, MAX_DESKTOP_INPUT_KEY_LENGTH)) {
      return null
    }
    let modifiers: string[] | undefined
    if (raw.modifiers !== undefined) {
      if (
        !Array.isArray(raw.modifiers)
        || raw.modifiers.length > MAX_DESKTOP_INPUT_MODIFIERS
        || raw.modifiers.some((item) => !isNonEmptyTrimmedString(item, MAX_DESKTOP_INPUT_MODIFIER_LENGTH))
      ) {
        return null
      }
      modifiers = raw.modifiers.map((item) => item.trim())
    }
    return {
      kind: raw.kind,
      code: raw.code.trim(),
      ...(typeof raw.key === 'string' ? { key: raw.key.trim() } : {}),
      ...(modifiers ? { modifiers } : {}),
    }
  }

  if (raw.kind === 'text') {
    if (
      typeof raw.text !== 'string'
      || raw.text.length === 0
      || raw.text.length > MAX_DESKTOP_INPUT_TEXT_LENGTH
    ) {
      return null
    }
    return {
      kind: 'text',
      text: raw.text,
    }
  }

  return null
}

const toMemoryLease = (record: ComputerControlLeaseRecord, sessionId?: string): MemoryLease => ({
  leaseId: record.id,
  computerId: record.computerId,
  sessionId,
  surface: COMPUTER_CONTROL_LEASE_SURFACE,
  holderKind: record.holderKind === 'agent' ? 'agent' : 'human',
  holderUserId: record.holderUserId,
  holderAgentId: record.holderAgentId,
  holderConnectionId: record.holderConnectionId,
  holderLabel: record.holderLabel,
  epoch: record.epoch,
  acquiredAt: record.acquiredAt,
  lastHeartbeatAt: record.lastHeartbeatAt,
  expiresAt: record.expiresAt,
  lastPersistAtMs: Date.parse(record.lastHeartbeatAt) || 0,
})

const memoryToRecord = (lease: MemoryLease): ComputerControlLeaseRecord => ({
  id: lease.leaseId,
  computerId: lease.computerId,
  surface: lease.surface,
  holderKind: lease.holderKind,
  holderUserId: lease.holderUserId,
  holderAgentId: lease.holderAgentId,
  holderConnectionId: lease.holderConnectionId,
  holderLabel: lease.holderLabel,
  epoch: lease.epoch,
  acquiredAt: lease.acquiredAt,
  lastHeartbeatAt: lease.lastHeartbeatAt,
  expiresAt: lease.expiresAt,
})

export const createComputerControlLeaseService = (
  deps: ComputerControlLeaseServiceDependencies = {},
) => {
  const store = deps.store ?? postgresComputerStore
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const leaseTtlMs = deps.leaseTtlMs ?? DEFAULT_COMPUTER_CONTROL_LEASE_TTL_MS
  const sweepIntervalMs = deps.sweepIntervalMs ?? DEFAULT_COMPUTER_CONTROL_LEASE_SWEEP_INTERVAL_MS
  const heartbeatPersistIntervalMs = deps.heartbeatPersistIntervalMs ?? DEFAULT_COMPUTER_CONTROL_LEASE_HEARTBEAT_PERSIST_INTERVAL_MS
  const inputRejectionAuditIntervalMs = deps.inputRejectionAuditIntervalMs ?? DEFAULT_INPUT_REJECTION_AUDIT_INTERVAL_MS

  const activeLeases = new Map<string, MemoryLease>()
  const listeners = new Set<ComputerControlLeaseListener>()
  const inputRejectionAudits = new Map<string, InputRejectionAuditState>()
  const recentlyReleasedLeases = new Map<string, {
    connectionId?: string
    reason: string
    releasedAtMs: number
  }>()
  let sweepTimer: ReturnType<typeof setInterval> | null = null

  const leaseKey = (computerId: string, surface: DesktopSurface = COMPUTER_CONTROL_LEASE_SURFACE) => (
    `${computerId}:${surface}`
  )

  const nowMs = (at?: string) => {
    const parsed = Date.parse(at ?? now())
    return Number.isFinite(parsed) ? parsed : Date.now()
  }

  const isExpired = (lease: MemoryLease, atMs: number) => {
    const expiresAtMs = Date.parse(lease.expiresAt)
    return !Number.isFinite(expiresAtMs) || expiresAtMs <= atMs
  }

  const publish = async (event: ComputerControlLeaseEvent) => {
    for (const listener of listeners) {
      try {
        await listener(event)
      } catch (error) {
        console.error('[computer-control-lease] listener failed', {
          type: event.type,
          computerId: event.computerId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const createAuditDraft = (input: {
    computerId: string
    sessionId?: string
    viewerId?: string
    leaseId?: string
    actorType: ComputerAuditActorType
    actorId?: string
    eventType: string
    surface?: string
    metadata?: Record<string, unknown>
    context?: ComputerActorContext
    createdAt?: string
  }): ComputerAuditDraft => ({
    id: generateId(),
    computerId: input.computerId,
    sessionId: input.sessionId,
    viewerId: input.viewerId,
    leaseId: input.leaseId,
    actorType: input.actorType,
    actorId: input.actorId,
    eventType: input.eventType,
    surface: input.surface ?? COMPUTER_CONTROL_LEASE_SURFACE,
    metadata: input.metadata,
    ip: input.context?.ip,
    userAgent: input.context?.userAgent,
    createdAt: input.createdAt ?? now(),
  })

  const publishLeaseState = async (params: {
    computerId: string
    sessionId?: string
    lease: ComputerControlLeaseRecord | null
    reason: ComputerControlLeaseStateReason
    releasedLease?: ComputerControlLeaseRecord
  }) => {
    await publish({
      type: 'lease_state',
      computerId: params.computerId,
      sessionId: params.sessionId,
      surface: COMPUTER_CONTROL_LEASE_SURFACE,
      lease: buildLeaseStateDto(params.lease, COMPUTER_CONTROL_LEASE_SURFACE),
      reason: params.reason,
      ...(params.releasedLease ? { releasedLease: params.releasedLease } : {}),
    })
  }

  const publishControlLost = async (params: {
    lease: MemoryLease
    reason: DesktopControlLostReason
    newHolder?: LeaseHolderDto
  }) => {
    await publish({
      type: 'control_lost',
      computerId: params.lease.computerId,
      sessionId: params.lease.sessionId,
      surface: params.lease.surface,
      leaseId: params.lease.leaseId,
      epoch: params.lease.epoch,
      holderKind: params.lease.holderKind,
      holderUserId: params.lease.holderUserId,
      holderAgentId: params.lease.holderAgentId,
      holderConnectionId: params.lease.holderConnectionId,
      reason: params.reason,
      ...(params.newHolder ? { newHolder: params.newHolder } : {}),
    })
  }

  const persistRelease = async (params: {
    lease: MemoryLease
    at: string
    reason: string
    auditEventType: string
    actorType: ComputerAuditActorType
    actorId?: string
    context?: ComputerActorContext
    audit?: boolean
  }) => {
    const audit = params.audit === false ? undefined : createAuditDraft({
      computerId: params.lease.computerId,
      sessionId: params.lease.sessionId,
      viewerId: params.lease.holderKind === 'human' ? params.lease.holderConnectionId : undefined,
      actorType: params.actorType,
      actorId: params.actorId,
      eventType: params.auditEventType,
      metadata: { reason: params.reason },
      context: params.context,
      createdAt: params.at,
    })
    return store.releaseControlLease({
      computerId: params.lease.computerId,
      surface: params.lease.surface,
      leaseId: params.lease.leaseId,
      releasedAt: params.at,
      reason: params.reason,
      audit,
    })
  }

  const rememberReleasedLease = (params: {
    leaseId: string
    connectionId?: string
    reason: string
    atMs: number
  }) => {
    recentlyReleasedLeases.set(params.leaseId, {
      connectionId: params.connectionId,
      reason: params.reason,
      releasedAtMs: params.atMs,
    })
    if (recentlyReleasedLeases.size > 512) {
      const oldestKey = recentlyReleasedLeases.keys().next().value
      if (oldestKey) {
        recentlyReleasedLeases.delete(oldestKey)
      }
    }
  }

  const mapReleasedLeaseToInputRejection = (
    reason: string,
  ): Exclude<DesktopInputRejectionReason, 'invalid_event'> => {
    if (reason === 'heartbeat_timeout' || reason === 'host_disconnected' || reason === 'session_closed' || reason === 'access_policy_changed') {
      return 'lease_expired'
    }
    return 'control_lost'
  }

  const clearMemoryLease = (lease: MemoryLease) => {
    activeLeases.delete(leaseKey(lease.computerId, lease.surface))
  }

  const releaseMemoryLease = async (params: {
    lease: MemoryLease
    at: string
    reason: string
    auditEventType: string
    controlLostReason: DesktopControlLostReason | null
    stateReason?: ComputerControlLeaseStateReason
    actorType?: ComputerAuditActorType
    actorId?: string
    context?: ComputerActorContext
    persist?: boolean
    appendControlLostAudit?: boolean
  }) => {
    clearMemoryLease(params.lease)
    rememberReleasedLease({
      leaseId: params.lease.leaseId,
      connectionId: params.lease.holderConnectionId,
      reason: params.reason,
      atMs: nowMs(params.at),
    })
    let released = memoryToRecord({ ...params.lease, lastHeartbeatAt: params.at })
    if (params.persist !== false) {
      const persisted = await persistRelease({
        lease: params.lease,
        at: params.at,
        reason: params.reason,
        auditEventType: params.auditEventType,
        actorType: params.actorType ?? 'system',
        actorId: params.actorId,
        context: params.context,
      })
      if (persisted) {
        released = persisted
      }
    }
    if (params.appendControlLostAudit) {
      await store.appendAuditLog(createAuditDraft({
        computerId: params.lease.computerId,
        sessionId: params.lease.sessionId,
        viewerId: params.lease.holderKind === 'human' ? params.lease.holderConnectionId : undefined,
        leaseId: params.lease.leaseId,
        actorType: params.actorType ?? 'system',
        actorId: params.actorId,
        eventType: 'lease.control_lost',
        metadata: {
          reason: params.reason,
          previousLeaseId: params.lease.leaseId,
          previousEpoch: params.lease.epoch,
          holderKind: params.lease.holderKind,
          holderConnectionId: params.lease.holderConnectionId,
        },
        context: params.context,
        createdAt: params.at,
      }))
    }
    if (params.controlLostReason) {
      await publishControlLost({
        lease: params.lease,
        reason: params.controlLostReason,
      })
    }
    await publishLeaseState({
      computerId: params.lease.computerId,
      sessionId: params.lease.sessionId,
      lease: null,
      reason: params.stateReason ?? mapStateReason(params.reason),
      releasedLease: released,
    })
    return released
  }

  const expireMemoryLease = async (lease: MemoryLease, at: string) => {
    return releaseMemoryLease({
      lease,
      at,
      reason: 'heartbeat_timeout',
      auditEventType: 'lease.expired',
      controlLostReason: 'heartbeat_timeout',
      stateReason: 'heartbeat_timeout',
      actorType: 'system',
    })
  }

  const syncActiveLease = async (
    computerId: string,
    surface: DesktopSurface,
    at: string,
  ): Promise<MemoryLease | null> => {
    const key = leaseKey(computerId, surface)
    const existing = activeLeases.get(key)
    if (existing) {
      if (isExpired(existing, nowMs(at))) {
        await expireMemoryLease(existing, at)
        return null
      }
      return existing
    }

    const persisted = await store.getActiveControlLease(computerId, surface)
    if (!persisted) {
      return null
    }
    const hydrated = toMemoryLease(persisted)
    if (isExpired(hydrated, nowMs(at))) {
      await releaseMemoryLease({
        lease: hydrated,
        at,
        reason: 'heartbeat_timeout',
        auditEventType: 'lease.expired',
        controlLostReason: 'heartbeat_timeout',
        stateReason: 'heartbeat_timeout',
        actorType: 'system',
        persist: true,
      })
      return null
    }
    activeLeases.set(key, hydrated)
    return hydrated
  }

  const recordInputRejected = async (params: {
    computerId: string
    sessionId?: string
    viewerId?: string
    leaseId?: string
    reason: string
    context?: ComputerActorContext
    at?: string
  }) => {
    const at = params.at ?? now()
    const atMs = nowMs(at)
    const key = [
      params.computerId,
      params.sessionId ?? '',
      params.viewerId ?? '',
      params.reason,
    ].join(':')
    const existing = inputRejectionAudits.get(key)
    if (existing && atMs - existing.lastAuditAtMs < inputRejectionAuditIntervalMs) {
      existing.pendingCount += 1
      return
    }
    const count = (existing?.pendingCount ?? 0) + 1
    inputRejectionAudits.set(key, { pendingCount: 0, lastAuditAtMs: atMs })
    await store.appendAuditLog(createAuditDraft({
      computerId: params.computerId,
      sessionId: params.sessionId,
      viewerId: params.viewerId,
      leaseId: params.leaseId,
      actorType: 'system',
      eventType: 'input.rejected',
      metadata: {
        reason: params.reason,
        count,
      },
      context: params.context,
      createdAt: at,
    }))
  }

  const service = {
    subscribe(listener: ComputerControlLeaseListener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async acquire(input: AcquireComputerControlLeaseInput): Promise<AcquireComputerControlLeaseResult> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return { ok: false, reason: 'invalid_surface' }
      }
      const requester = normalizeRequester(input.requester)
      if (!requester) {
        return { ok: false, reason: 'invalid_request' }
      }
      const at = input.at ?? now()
      const atMs = nowMs(at)
      const active = await syncActiveLease(input.computerId, surface, at)
      if (active) {
        if (sameMemoryHolder(active, requester)) {
          const record = memoryToRecord(active)
          return {
            ok: true,
            idempotent: true,
            lease: record,
            state: buildLeaseStateDto(record, surface),
          }
        }
        const holderRecord = memoryToRecord(active)
        return {
          ok: false,
          reason: 'control_busy',
          holder: buildLeaseHolderDto(holderRecord),
          ...(requester.kind === 'agent' && active.holderKind === 'human'
            ? { humanHasPriority: true }
            : {}),
        }
      }

      const leaseId = generateId()
      const expiresAt = new Date(atMs + leaseTtlMs).toISOString()
      const audit = createAuditDraft({
        computerId: input.computerId,
        sessionId: input.sessionId,
        viewerId: requester.kind === 'human' ? requester.connectionId : undefined,
        actorType: requester.kind === 'agent' ? 'agent' : 'user',
        actorId: requester.kind === 'agent' ? requester.agentId : requester.userId,
        eventType: 'lease.acquired',
        metadata: {
          holderKind: requester.kind,
          holderLabel: requester.label,
        },
        context: input.context,
        createdAt: at,
      })
      const result = await store.acquireControlLease({
        leaseId,
        computerId: input.computerId,
        surface,
        holderKind: requester.kind,
        holderUserId: requester.kind === 'human' ? requester.userId : undefined,
        holderAgentId: requester.kind === 'agent' ? requester.agentId : undefined,
        holderConnectionId: requester.connectionId,
        holderLabel: requester.label,
        acquiredAt: at,
        expiresAt,
        audit,
      })
      if (!result.ok) {
        if (result.reason === 'computer_not_found') {
          return { ok: false, reason: 'computer_not_found' }
        }
        const holder = buildLeaseHolderDto(result.holder)
        return {
          ok: false,
          reason: 'control_busy',
          holder,
          ...(requester.kind === 'agent' && result.holder.holderKind === 'human'
            ? { humanHasPriority: true }
            : {}),
        }
      }

      const memory = toMemoryLease(result.lease, input.sessionId)
      activeLeases.set(leaseKey(input.computerId, surface), memory)
      if (!result.idempotent) {
        await publishLeaseState({
          computerId: input.computerId,
          sessionId: input.sessionId,
          lease: result.lease,
          reason: 'acquired',
        })
      }
      return {
        ok: true,
        idempotent: result.idempotent,
        lease: result.lease,
        state: buildLeaseStateDto(result.lease, surface),
      }
    },

    async takeover(input: TakeoverComputerControlLeaseInput): Promise<TakeoverComputerControlLeaseResult> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return { ok: false, reason: 'invalid_surface' }
      }
      const requester = normalizeRequester(input.requester)
      if (!requester) {
        return { ok: false, reason: 'invalid_request' }
      }
      if (requester.kind !== 'human') {
        const active = activeLeases.get(leaseKey(input.computerId, surface))
        if (active) {
          return {
            ok: false,
            reason: 'control_busy',
            holder: buildLeaseHolderDto(memoryToRecord(active)),
          }
        }
        const persisted = await store.getActiveControlLease(input.computerId, surface)
        return {
          ok: false,
          reason: 'control_busy',
          holder: persisted ? buildLeaseHolderDto(persisted) : undefined,
        }
      }

      const at = input.at ?? now()
      const atMs = nowMs(at)
      const active = await syncActiveLease(input.computerId, surface, at)
      if (active && sameMemoryHolder(active, requester)) {
        const record = memoryToRecord(active)
        return {
          ok: true,
          idempotent: true,
          lease: record,
          state: buildLeaseStateDto(record, surface),
        }
      }

      const leaseId = generateId()
      const expiresAt = new Date(atMs + leaseTtlMs).toISOString()
      const audit = createAuditDraft({
        computerId: input.computerId,
        sessionId: input.sessionId,
        viewerId: requester.connectionId,
        actorType: 'user',
        actorId: requester.userId,
        eventType: 'lease.takeover',
        metadata: {
          holderKind: requester.kind,
          holderLabel: requester.label,
        },
        context: input.context,
        createdAt: at,
      })
      const result = await store.takeoverControlLease({
        leaseId,
        computerId: input.computerId,
        surface,
        holderKind: 'human',
        holderUserId: requester.userId,
        holderConnectionId: requester.connectionId,
        holderLabel: requester.label,
        acquiredAt: at,
        expiresAt,
        audit,
      })
      if (!result.ok) {
        if (result.reason === 'computer_not_found') {
          return { ok: false, reason: 'computer_not_found' }
        }
        const latest = activeLeases.get(leaseKey(input.computerId, surface))
          ?? (await store.getActiveControlLease(input.computerId, surface))
        return {
          ok: false,
          reason: 'control_busy',
          holder: latest ? buildLeaseHolderDto(latest) : undefined,
        }
      }

      const previousMemory = activeLeases.get(leaseKey(input.computerId, surface))
      if (previousMemory) {
        // Preserve the previous lease session metadata for host/viewer notification.
        clearMemoryLease(previousMemory)
      }
      const nextMemory = toMemoryLease(result.lease, input.sessionId)
      activeLeases.set(leaseKey(input.computerId, surface), nextMemory)

      const previousRecord = result.previousLease
      if (previousRecord) {
        rememberReleasedLease({
          leaseId: previousRecord.id,
          connectionId: previousRecord.holderConnectionId ?? previousMemory?.holderConnectionId,
          reason: 'takeover',
          atMs,
        })
        const previousSessionId = previousMemory?.sessionId ?? input.sessionId
        const previousMemoryLease: MemoryLease = previousMemory ?? toMemoryLease(previousRecord, previousSessionId)
        const newHolder = buildLeaseHolderDto(result.lease)
        await store.appendAuditLog(createAuditDraft({
          computerId: input.computerId,
          sessionId: previousSessionId,
          viewerId: previousRecord.holderKind === 'human' ? previousRecord.holderConnectionId : undefined,
          leaseId: previousRecord.id,
          actorType: 'user',
          actorId: requester.userId,
          eventType: 'lease.control_lost',
          metadata: {
            reason: 'takeover',
            previousLeaseId: previousRecord.id,
            previousEpoch: previousRecord.epoch,
            newLeaseId: result.lease.id,
            newEpoch: result.lease.epoch,
            newHolderKind: result.lease.holderKind,
            newHolderConnectionId: result.lease.holderConnectionId,
          },
          context: input.context,
          createdAt: at,
        }))
        await publishControlLost({
          lease: previousMemoryLease,
          reason: 'takeover',
          newHolder,
        })
      }

      await publishLeaseState({
        computerId: input.computerId,
        sessionId: input.sessionId,
        lease: result.lease,
        reason: previousRecord ? 'takeover' : 'acquired',
        releasedLease: previousRecord,
      })
      return {
        ok: true,
        idempotent: false,
        lease: result.lease,
        state: buildLeaseStateDto(result.lease, surface),
        ...(previousRecord ? { previousLease: previousRecord } : {}),
      }
    },

    async release(input: ReleaseComputerControlLeaseInput): Promise<ReleaseComputerControlLeaseResult> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return { ok: false, reason: 'invalid_surface' }
      }
      const at = input.at ?? now()
      const active = await syncActiveLease(input.computerId, surface, at)
      if (!active) {
        return { ok: false, reason: 'not_controller' }
      }
      if (!input.force) {
        const identifiesRequester = Boolean(
          input.leaseId
          || input.holderKind
          || input.holderUserId
          || input.holderAgentId
          || input.holderConnectionId,
        )
        if (!identifiesRequester) {
          return { ok: false, reason: 'not_controller' }
        }
        if (input.leaseId && input.leaseId !== active.leaseId) {
          return { ok: false, reason: 'not_controller' }
        }
        if (input.holderKind && input.holderKind !== active.holderKind) {
          return { ok: false, reason: 'not_controller' }
        }
        if (input.holderUserId !== undefined && input.holderUserId !== active.holderUserId) {
          return { ok: false, reason: 'not_controller' }
        }
        if (input.holderAgentId !== undefined && input.holderAgentId !== active.holderAgentId) {
          return { ok: false, reason: 'not_controller' }
        }
        if (input.holderConnectionId !== undefined && input.holderConnectionId !== active.holderConnectionId) {
          return { ok: false, reason: 'not_controller' }
        }
      }

      const reason = input.reason?.trim() || 'released'
      const released = await releaseMemoryLease({
        lease: active,
        at,
        reason,
        auditEventType: reason === 'heartbeat_timeout' ? 'lease.expired' : 'lease.released',
        controlLostReason: mapProtocolControlLostReason(reason),
        stateReason: mapStateReason(reason),
        actorType: input.actorType ?? (active.holderKind === 'human' ? 'user' : 'agent'),
        actorId: input.actorId ?? (active.holderKind === 'human' ? active.holderUserId : active.holderAgentId),
        context: input.context,
      })
      return {
        ok: true,
        lease: released,
        state: buildLeaseStateDto(null, surface),
        reason,
      }
    },

    async heartbeat(input: HeartbeatComputerControlLeaseInput): Promise<HeartbeatComputerControlLeaseResult> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return { ok: false, reason: 'invalid_surface' }
      }
      const at = input.at ?? now()
      const atMs = nowMs(at)
      const active = await syncActiveLease(input.computerId, surface, at)
      if (!active) {
        return { ok: false, reason: 'lease_expired' }
      }
      if (active.leaseId !== input.leaseId || active.epoch !== input.epoch) {
        return { ok: false, reason: 'control_lost' }
      }
      if (input.holderKind && input.holderKind !== active.holderKind) {
        return { ok: false, reason: 'not_controller' }
      }
      if (input.holderConnectionId && input.holderConnectionId !== active.holderConnectionId) {
        return { ok: false, reason: 'not_controller' }
      }
      if (input.holderUserId !== undefined && input.holderUserId !== active.holderUserId) {
        return { ok: false, reason: 'not_controller' }
      }
      if (input.holderAgentId !== undefined && input.holderAgentId !== active.holderAgentId) {
        return { ok: false, reason: 'not_controller' }
      }

      active.lastHeartbeatAt = at
      active.expiresAt = new Date(atMs + leaseTtlMs).toISOString()
      const shouldPersist = atMs - active.lastPersistAtMs >= heartbeatPersistIntervalMs
      if (shouldPersist) {
        const persisted = await store.heartbeatControlLease({
          computerId: input.computerId,
          surface,
          leaseId: active.leaseId,
          epoch: active.epoch,
          heartbeatAt: at,
          expiresAt: active.expiresAt,
        })
        if (!persisted) {
          clearMemoryLease(active)
          return { ok: false, reason: 'lease_expired' }
        }
        active.lastPersistAtMs = atMs
      }
      const record = memoryToRecord(active)
      return {
        ok: true,
        lease: record,
        state: buildLeaseStateDto(record, surface),
      }
    },

    async getLeaseState(input: {
      computerId: string
      surface?: DesktopSurface
      at?: string
    }): Promise<LeaseStateDto> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return buildLeaseStateDto(null, COMPUTER_CONTROL_LEASE_SURFACE)
      }
      const active = await syncActiveLease(input.computerId, surface, input.at ?? now())
      return buildLeaseStateDto(active ? memoryToRecord(active) : null, surface)
    },

    async isViewerHoldingControl(input: {
      computerId: string
      viewerId: string
      surface?: DesktopSurface
      at?: string
    }): Promise<boolean> {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return false
      }
      const active = await syncActiveLease(input.computerId, surface, input.at ?? now())
      return Boolean(
        active
        && active.holderKind === 'human'
        && active.holderConnectionId === input.viewerId,
      )
    },

    async validateAndTranslateInput(input: ValidateDesktopInputParams): Promise<ValidateDesktopInputResult> {
      const surface = normalizeSurface(input.surface)
      const reject = async (
        reason: DesktopInputRejectionReason,
        protocolReason: 'not_controller' | 'control_lost' | 'lease_expired',
        active?: MemoryLease,
      ): Promise<ValidateDesktopInputResult> => {
        await recordInputRejected({
          computerId: input.computerId,
          sessionId: input.sessionId,
          viewerId: input.viewerId,
          leaseId: active?.leaseId,
          reason,
          context: input.context,
          at: input.at,
        })
        return { ok: false, reason, protocolReason }
      }

      if (!surface) {
        return reject('invalid_event', 'not_controller')
      }
      const active = activeLeases.get(leaseKey(input.computerId, surface))
      if (!active) {
        const released = recentlyReleasedLeases.get(input.leaseId)
        if (released) {
          if (released.connectionId && released.connectionId !== input.viewerId) {
            return reject('not_controller', 'not_controller')
          }
          const mapped = mapReleasedLeaseToInputRejection(released.reason)
          return reject(mapped, mapped)
        }
        return reject('not_controller', 'not_controller')
      }
      const at = input.at ?? now()
      if (isExpired(active, nowMs(at))) {
        await expireMemoryLease(active, at)
        return reject('lease_expired', 'lease_expired', active)
      }
      if (active.holderConnectionId !== input.viewerId) {
        const released = recentlyReleasedLeases.get(input.leaseId)
        if (released && released.connectionId === input.viewerId) {
          const mapped = mapReleasedLeaseToInputRejection(released.reason)
          return reject(mapped, mapped, active)
        }
        return reject('not_controller', 'not_controller', active)
      }
      if (active.leaseId !== input.leaseId || active.epoch !== input.epoch) {
        return reject('control_lost', 'control_lost', active)
      }
      if (!Number.isInteger(input.seq) || input.seq < 0) {
        return reject('invalid_event', 'not_controller', active)
      }
      if (active.lastAcceptedSeq !== undefined && input.seq <= active.lastAcceptedSeq) {
        return reject('invalid_event', 'not_controller', active)
      }
      const translated = translateDesktopInputEvent(input.event)
      if (!translated) {
        return reject('invalid_event', 'not_controller', active)
      }
      active.lastAcceptedSeq = input.seq
      const record = memoryToRecord(active)
      return {
        ok: true,
        event: translated,
        lease: record,
        state: buildLeaseStateDto(record, surface),
      }
    },

    async recordHostInputRejected(input: {
      computerId: string
      sessionId?: string
      reason: string
      context?: ComputerActorContext
      at?: string
    }) {
      await recordInputRejected({
        computerId: input.computerId,
        sessionId: input.sessionId,
        reason: `host:${input.reason}`,
        context: input.context,
        at: input.at,
      })
    },

    async recordInputRejected(input: {
      computerId: string
      sessionId?: string
      viewerId?: string
      leaseId?: string
      reason: string
      context?: ComputerActorContext
      at?: string
    }) {
      await recordInputRejected(input)
    },

    async handleViewerDisconnected(input: {
      computerId: string
      sessionId?: string
      viewerId: string
      reason?: string
      context?: ComputerActorContext
      at?: string
    }) {
      const at = input.at ?? now()
      const active = await syncActiveLease(input.computerId, COMPUTER_CONTROL_LEASE_SURFACE, at)
      if (!active || active.holderConnectionId !== input.viewerId) {
        return null
      }
      const reason = input.reason?.trim() || 'disconnected'
      const released = await releaseMemoryLease({
        lease: active,
        at,
        reason,
        auditEventType: 'lease.released',
        controlLostReason: mapProtocolControlLostReason(reason),
        stateReason: mapStateReason(reason),
        actorType: 'system',
        context: input.context,
      })
      return released
    },

    async handleHostDisconnected(input: {
      computerId: string
      sessionId?: string
      surface?: DesktopSurface
      context?: ComputerActorContext
      at?: string
    }) {
      const surface = normalizeSurface(input.surface)
      if (!surface) {
        return null
      }
      const at = input.at ?? now()
      const active = await syncActiveLease(input.computerId, surface, at)
      if (!active) {
        return null
      }
      const released = await releaseMemoryLease({
        lease: active,
        at,
        reason: 'host_disconnected',
        auditEventType: 'lease.released',
        controlLostReason: 'host_disconnected',
        stateReason: 'host_disconnected',
        actorType: 'system',
        context: input.context,
      })
      return released
    },

    async handleSessionClosed(input: {
      computerId: string
      sessionId?: string
      reason?: string
      at?: string
      context?: ComputerActorContext
    }) {
      const surface = COMPUTER_CONTROL_LEASE_SURFACE
      const key = leaseKey(input.computerId, surface)
      const active = activeLeases.get(key)
      if (!active) {
        return null
      }
      if (input.sessionId && active.sessionId && active.sessionId !== input.sessionId) {
        return null
      }
      const at = input.at ?? now()
      const reason = input.reason?.trim() || 'session_closed'
      const controlLostReason = mapProtocolControlLostReason(reason) ?? 'session_closed'
      const released = await releaseMemoryLease({
        lease: active,
        at,
        reason,
        auditEventType: 'lease.released',
        controlLostReason,
        stateReason: mapStateReason(reason),
        actorType: 'system',
        context: input.context,
        // closeDesktopSession / revokeComputer already release leases transactionally.
        persist: true,
      })
      return released
    },

    async reapExpiredLeases(at?: string) {
      const currentAt = at ?? now()
      const atMs = nowMs(currentAt)
      const expired = [...activeLeases.values()].filter((lease) => isExpired(lease, atMs))
      const released: ComputerControlLeaseRecord[] = []
      for (const lease of expired) {
        if (!activeLeases.has(leaseKey(lease.computerId, lease.surface))) {
          continue
        }
        released.push(await expireMemoryLease(lease, currentAt))
      }
      return released
    },

    async recoverServerRestart(options: { at?: string } = {}) {
      const at = options.at ?? now()
      const released = await store.releaseAllActiveLeases({
        releasedAt: at,
        reason: 'server_restart',
      })
      activeLeases.clear()
      recentlyReleasedLeases.clear()
      for (const lease of released) {
        await store.appendAuditLog(createAuditDraft({
          computerId: lease.computerId,
          leaseId: lease.id,
          actorType: 'system',
          eventType: 'lease.released',
          metadata: {
            reason: 'server_restart',
            epoch: lease.epoch,
            holderKind: lease.holderKind,
          },
          createdAt: at,
        }))
      }
      return released
    },

    startSweeper(intervalMs = sweepIntervalMs) {
      if (sweepTimer) {
        return
      }
      sweepTimer = setInterval(() => {
        void service.reapExpiredLeases().catch((error) => {
          console.error('[computer-control-lease] sweeper failed', error instanceof Error ? error.message : String(error))
        })
      }, Math.max(100, intervalMs))
      sweepTimer.unref?.()
    },

    stopSweeper() {
      if (sweepTimer) {
        clearInterval(sweepTimer)
        sweepTimer = null
      }
    },
  }

  return service
}

export type ComputerControlLeaseService = ReturnType<typeof createComputerControlLeaseService>

export const computerControlLeaseService = createComputerControlLeaseService()
