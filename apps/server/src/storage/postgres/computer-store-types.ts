// [INPUT]: Shared Computer persistence record/interface contracts.
// [OUTPUT]: Typed records, store interface, and audit cursor helpers.
// [POS]: Storage type boundary shared by Postgres/memory Computer stores and services.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  BotComputerBindingStatus,
  BotComputerPermissions,
  ComputerAccessPolicy,
  ComputerApprovalStatus,
  ComputerAuditActorType,
  ComputerAuditEvent,
  ComputerDesktopClientKind,
  ComputerDesktopCodecState,
  ComputerDesktopSessionStatus,
  ComputerDesktopViewerStatus,
  ComputerHostCapabilities,
  DesktopSessionConfig,
} from '@shared/types'

export type ComputerRecord = {
  id: string
  ownerUserId: string
  name: string
  platform: string
  osVersion?: string
  arch?: string
  approvalStatus: ComputerApprovalStatus
  approvalCodeHash?: string
  approvalCodeExpiresAt?: string
  approvalAttempts: number
  approvedAt?: string
  approvedByUserId?: string
  rejectedAt?: string
  revokedAt?: string
  revokedByUserId?: string
  revokedReason?: string
  accessPolicy: ComputerAccessPolicy
  hostCapabilities?: ComputerHostCapabilities
  leaseEpoch: number
  lastSeenAt?: string
  createdAt: string
  updatedAt: string
}

export type ComputerEnrollmentRecord = {
  id: string
  ownerUserId: string
  codeHash: string
  createdByAuthSessionId?: string
  expiresAt: string
  consumedAt?: string
  consumedExecutorId?: string
  createdAt: string
}

export type ConsumeComputerEnrollmentResult =
  | { status: 'missing' }
  | { status: 'used'; record: ComputerEnrollmentRecord }
  | { status: 'expired'; record: ComputerEnrollmentRecord }
  | { status: 'consumed'; record: ComputerEnrollmentRecord }

export type ComputerDesktopSessionRecord = {
  id: string
  computerId: string
  ownerUserId: string
  createdByUserId: string
  status: ComputerDesktopSessionStatus
  transport: 'ws-relay' | 'webrtc'
  codec: ComputerDesktopCodecState
  hostTunnelTokenHash: string
  hostTunnelConnectionId?: string
  nodeId?: string
  hostConnectedAt?: string
  hostDisconnectedAt?: string
  config: DesktopSessionConfig
  createdAt: string
  updatedAt: string
  closedAt?: string
  closeReason?: string
}

export type ComputerDesktopViewerRecord = {
  id: string
  sessionId: string
  ownerUserId: string
  clientDeviceId?: string
  clientLabel?: string
  clientKind?: ComputerDesktopClientKind
  status: ComputerDesktopViewerStatus
  viewerTokenHash: string
  viewerTokenExpiresAt?: string
  connectionId?: string
  capabilities?: Record<string, unknown>
  joinedAt: string
  lastHeartbeatAt?: string
  leftAt?: string
}

export type ComputerControlLeaseRecord = {
  id: string
  computerId: string
  surface: string
  holderKind?: 'human' | 'agent'
  holderUserId?: string
  holderAgentId?: string
  holderConnectionId?: string
  holderLabel?: string
  epoch: number
  acquiredAt: string
  lastHeartbeatAt: string
  expiresAt: string
  releasedAt?: string
  releaseReason?: string
}

export type ComputerBotBindingRecord = {
  id: string
  computerId: string
  agentId: string
  ownerUserId: string
  status: BotComputerBindingStatus
  permissions: BotComputerPermissions
  createdByUserId: string
  createdAt: string
  updatedAt: string
  revokedAt?: string
  revokedByUserId?: string
  revokeReason?: string
}

export type ComputerBotBindingCreateResult =
  | { ok: true; binding: ComputerBotBindingRecord }
  | { ok: false; reason: 'agent_already_bound'; binding?: ComputerBotBindingRecord }

export type ComputerBotBindingUpdateInput = {
  bindingId: string
  permissions?: BotComputerPermissions
  status?: BotComputerBindingStatus
  updatedAt: string
  revokedAt?: string
  revokedByUserId?: string
  revokeReason?: string
  audit?: ComputerAuditDraft
}

export type ComputerAuditLogRecord = ComputerAuditEvent

export type ComputerAuditDraft = Omit<ComputerAuditLogRecord, 'sessionId' | 'viewerId' | 'leaseId'> & {
  sessionId?: string
  viewerId?: string
  leaseId?: string
}

export type ComputerAuditCursor = {
  createdAt: string
  id: string
}

export type ComputerLeaseAcquireInput = {
  leaseId: string
  computerId: string
  surface: string
  holderKind: 'human' | 'agent'
  holderUserId?: string
  holderAgentId?: string
  holderConnectionId?: string
  holderLabel?: string
  acquiredAt: string
  expiresAt: string
  audit?: ComputerAuditDraft
}

export type ComputerLeaseAcquireResult =
  | { ok: true; lease: ComputerControlLeaseRecord; idempotent: boolean }
  | { ok: false; reason: 'computer_not_found' }
  | { ok: false; reason: 'control_busy'; holder: ComputerControlLeaseRecord }

export type ComputerLeaseTakeoverInput = Omit<ComputerLeaseAcquireInput, 'holderKind'> & {
  holderKind: 'human'
}

export type ComputerLeaseTakeoverResult =
  | { ok: true; lease: ComputerControlLeaseRecord; previousLease?: ComputerControlLeaseRecord }
  | { ok: false; reason: 'computer_not_found' | 'taken_over' }

export type ComputerLeaseReleaseInput = {
  computerId: string
  surface: string
  leaseId?: string
  holderConnectionId?: string
  releasedAt: string
  reason: string
  audit?: ComputerAuditDraft
}

export interface ComputerStore {
  createEnrollment(record: ComputerEnrollmentRecord): Promise<ComputerEnrollmentRecord>
  consumeEnrollment(codeHash: string, consumedAt: string): Promise<ConsumeComputerEnrollmentResult>
  getComputer(computerId: string): Promise<ComputerRecord | null>
  listComputersByOwner(ownerUserId: string): Promise<ComputerRecord[]>
  createOrUpdateComputer(record: ComputerRecord, audit?: ComputerAuditDraft): Promise<ComputerRecord>
  deleteComputer(computerId: string): Promise<boolean>
  updateComputerFields(computerId: string, patch: Partial<Pick<ComputerRecord, 'name' | 'platform' | 'osVersion' | 'arch' | 'accessPolicy' | 'hostCapabilities' | 'lastSeenAt' | 'updatedAt'>>): Promise<ComputerRecord | null>
  recordApprovalAttempt(params: { computerId: string; attempts: number; updatedAt: string }): Promise<ComputerRecord | null>
  updateApprovalCode(params: { computerId: string; approvalCodeHash: string; approvalCodeExpiresAt: string; updatedAt: string; audit?: ComputerAuditDraft }): Promise<ComputerRecord | null>
  approveComputer(params: {
    computerId: string
    ownerUserId: string
    approvedAt: string
    approvedByUserId: string
    allowRemoteDesktop: boolean
    allowAgentControl?: boolean
    audit?: ComputerAuditDraft
  }): Promise<ComputerRecord | null>
  rejectComputer(params: { computerId: string; ownerUserId: string; rejectedAt: string; audit?: ComputerAuditDraft }): Promise<ComputerRecord | null>
  revokeComputer(params: {
    computerId: string
    ownerUserId: string
    revokedAt: string
    revokedByUserId?: string
    reason?: string
    audit?: ComputerAuditDraft
  }): Promise<ComputerRecord | null>

  getActiveDesktopSession(computerId: string): Promise<ComputerDesktopSessionRecord | null>
  getDesktopSession(sessionId: string): Promise<ComputerDesktopSessionRecord | null>
  createDesktopSession(record: ComputerDesktopSessionRecord): Promise<ComputerDesktopSessionRecord | null>
  updateDesktopSession(sessionId: string, patch: Partial<Pick<ComputerDesktopSessionRecord, 'status' | 'codec' | 'hostTunnelTokenHash' | 'hostTunnelConnectionId' | 'nodeId' | 'hostConnectedAt' | 'hostDisconnectedAt' | 'config' | 'updatedAt'>>): Promise<ComputerDesktopSessionRecord | null>
  closeDesktopSession(params: { sessionId: string; closedAt: string; reason: string; audit?: ComputerAuditDraft }): Promise<ComputerDesktopSessionRecord | null>
  closeActiveDesktopSessions(params: { computerId: string; closedAt: string; reason: string; audit?: ComputerAuditDraft }): Promise<ComputerDesktopSessionRecord[]>
  closeAllActiveDesktopSessions(params: { closedAt: string; reason: string }): Promise<ComputerDesktopSessionRecord[]>
  markActiveDesktopSessionsHostDisconnected(params: { computerId: string; at: string }): Promise<ComputerDesktopSessionRecord[]>

  createViewer(record: ComputerDesktopViewerRecord): Promise<ComputerDesktopViewerRecord>
  getViewer(viewerId: string): Promise<ComputerDesktopViewerRecord | null>
  updateViewer(viewerId: string, patch: Partial<Pick<ComputerDesktopViewerRecord, 'status' | 'viewerTokenHash' | 'viewerTokenExpiresAt' | 'connectionId' | 'capabilities' | 'lastHeartbeatAt' | 'leftAt'>>): Promise<ComputerDesktopViewerRecord | null>
  listViewersForSession(sessionId: string): Promise<ComputerDesktopViewerRecord[]>
  revokeViewer(params: { viewerId: string; leftAt: string; audit?: ComputerAuditDraft }): Promise<ComputerDesktopViewerRecord | null>

  getActiveControlLease(computerId: string, surface?: string): Promise<ComputerControlLeaseRecord | null>
  acquireControlLease(input: ComputerLeaseAcquireInput): Promise<ComputerLeaseAcquireResult>
  takeoverControlLease(input: ComputerLeaseTakeoverInput): Promise<ComputerLeaseTakeoverResult>
  releaseControlLease(input: ComputerLeaseReleaseInput): Promise<ComputerControlLeaseRecord | null>
  heartbeatControlLease(params: { computerId: string; surface: string; leaseId: string; epoch: number; heartbeatAt: string; expiresAt: string }): Promise<ComputerControlLeaseRecord | null>
  releaseActiveLeasesForComputer(params: { computerId: string; releasedAt: string; reason: string; audit?: ComputerAuditDraft }): Promise<ComputerControlLeaseRecord[]>
  releaseAllActiveLeases(params: { releasedAt: string; reason: string }): Promise<ComputerControlLeaseRecord[]>

  createBotBinding(record: ComputerBotBindingRecord, audit?: ComputerAuditDraft): Promise<ComputerBotBindingCreateResult>
  getBotBinding(bindingId: string): Promise<ComputerBotBindingRecord | null>
  getActiveBotBindingForAgent(agentId: string): Promise<ComputerBotBindingRecord | null>
  listBotBindingsForComputer(computerId: string): Promise<ComputerBotBindingRecord[]>
  listActiveBotBindingsForOwner(ownerUserId: string): Promise<ComputerBotBindingRecord[]>
  updateBotBinding(input: ComputerBotBindingUpdateInput): Promise<ComputerBotBindingRecord | null>
  revokeBotBinding(params: {
    bindingId: string
    revokedAt: string
    revokedByUserId?: string
    reason?: string
    audit?: ComputerAuditDraft
  }): Promise<ComputerBotBindingRecord | null>
  revokeActiveBotBindingsForComputer(params: {
    computerId: string
    revokedAt: string
    revokedByUserId?: string
    reason?: string
  }): Promise<ComputerBotBindingRecord[]>

  appendAuditLog(record: ComputerAuditLogRecord): Promise<void>
  listAuditLogs(params: { computerId: string; limit?: number; cursor?: ComputerAuditCursor }): Promise<{ items: ComputerAuditLogRecord[]; nextCursor?: string }>
}

export const buildComputerAuditCursor = (record: Pick<ComputerAuditLogRecord, 'createdAt' | 'id'>) => `${record.createdAt}|${record.id}`

export const parseComputerAuditCursor = (cursor?: string): ComputerAuditCursor | undefined => {
  const raw = cursor?.trim()
  if (!raw) {
    return undefined
  }
  const separator = raw.lastIndexOf('|')
  if (separator <= 0 || separator === raw.length - 1) {
    return undefined
  }
  const createdAt = raw.slice(0, separator)
  const id = raw.slice(separator + 1)
  if (!createdAt.trim() || !id.trim()) {
    return undefined
  }
  return { createdAt, id }
}
