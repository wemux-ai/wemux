// [INPUT]: Shared Computer registry, enrollment, approval, host capability, and audit contracts.
// [OUTPUT]: Computer DTO/protocol types exported through @shared/types.
// [POS]: Cross-surface contract layer for the Computer registry and approval loop (P1.0/P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ExecutorDescriptor } from './executor'

export type ComputerApprovalStatus = 'pending_approval' | 'approved' | 'rejected' | 'revoked'

export type ComputerPermissionState = 'granted' | 'denied' | 'unknown' | 'not_applicable'

export interface ComputerAccessPolicy {
  allowRemoteDesktop: boolean
  /** Reserved for P2 BOT control; always default false in P1. */
  allowAgentControl?: boolean
}

export const DEFAULT_COMPUTER_ACCESS_POLICY: ComputerAccessPolicy = {
  allowRemoteDesktop: true,
  allowAgentControl: false,
}

export const DEFAULT_PENDING_COMPUTER_ACCESS_POLICY: ComputerAccessPolicy = {
  allowRemoteDesktop: false,
  allowAgentControl: false,
}

export type ComputerEncoder = 'h264' | 'jpeg'

export interface ComputerDisplayInfo {
  id: string
  width: number
  height: number
  scale: number
  primary: boolean
}

export interface ComputerScreenCapabilities {
  available: boolean
  permission: ComputerPermissionState
  displays: ComputerDisplayInfo[]
  encoders: ComputerEncoder[]
  maxFps: number
}

export type ComputerInputMethod = 'pointer' | 'keyboard' | 'text'

export interface ComputerInputCapabilities {
  available: boolean
  permission: ComputerPermissionState
  methods: ComputerInputMethod[]
  secureDesktopUnsupported?: boolean
}

export interface ComputerOsInfo {
  family: string
  version: string
  arch: string
}

export interface ComputerHostCapabilities {
  protocolVersion: string
  os: ComputerOsInfo
  screen: ComputerScreenCapabilities
  input: ComputerInputCapabilities
  hostVersion: string
}

export interface ComputerCapabilitiesDto {
  host?: ComputerHostCapabilities
  task: string[]
}

export interface ComputerBotBindingDto {
  agentId: string
  agentName?: string
  boundAt: string
}

export interface ComputerDto {
  id: string
  ownerUserId: string
  name: string
  platform: string
  os: string
  osVersion?: string
  arch?: string
  approvalStatus: ComputerApprovalStatus
  accessPolicy: ComputerAccessPolicy
  capabilities: ComputerCapabilitiesDto
  online: boolean
  controllable: boolean
  lastSeenAt?: string
  boundBots: ComputerBotBindingDto[]
  approvedAt?: string
  rejectedAt?: string
  revokedAt?: string
  revokedReason?: string
  createdAt: string
  updatedAt: string
}

export interface ComputerEnrollmentRequest {
  platform?: string
  preferredName?: string
}

export interface ComputerApprovalRequest {
  approvalCode: string
  allowRemoteDesktop?: boolean
}

export interface ComputerEnrollmentResponse {
  enrollmentId: string
  code: string
  expiresAt: string
}

export interface ComputerEnrollExchangeRequest {
  enrollmentCode: string
  machineId: string
  machineName: string
  name: string
  workspaceRoot: string
  maxConcurrency?: number
  capabilities?: string[]
  labels?: string[]
  platform?: string
  version?: string
  hostCapabilities?: ComputerHostCapabilities
}

export interface ComputerEnrollExchangeResponse {
  executorId: string
  executorToken: string
  executor: ExecutorDescriptor
  computer: ComputerDto
  approvalCode: string
  approvalCodeExpiresAt: string
}

export interface ComputerApprovalCodeRotateResponse {
  approvalCode: string
  expiresAt: string
}

export interface ComputerAccessPolicyPatch {
  allowRemoteDesktop?: boolean
  allowAgentControl?: boolean
}

export type ComputerAuditActorType = 'user' | 'agent' | 'system'

export interface ComputerAuditEvent {
  id: string
  computerId: string
  sessionId?: string
  viewerId?: string
  leaseId?: string
  actorType: ComputerAuditActorType
  actorId?: string
  eventType: string
  surface?: string
  metadata?: Record<string, unknown>
  ip?: string
  userAgent?: string
  createdAt: string
}

export interface ComputerAuditListResponse {
  items: ComputerAuditEvent[]
  nextCursor?: string
}

export interface WorkerHostLocalState {
  enabled: boolean
  computerId?: string
  name?: string
  approvalStatus?: ComputerApprovalStatus
  approvalCode?: string
  approvalCodeExpiresAt?: string
  capabilities?: ComputerHostCapabilities
  emergencyStoppedAt?: string
  updatedAt?: string
}

export interface WorkerHostStatusResponse {
  hostEnabled: boolean
  featureFlagEnabled: boolean
  reportingActive: boolean
  paired: boolean
  connected: boolean
  executorId?: string
  computerId?: string
  name?: string
  approvalStatus?: ComputerApprovalStatus
  approvalCode?: string
  approvalCodeExpiresAt?: string
  capabilities?: ComputerHostCapabilities
  permissions?: {
    screenRecording: ComputerPermissionState
    accessibility: ComputerPermissionState
  }
  driver?: string
  sidecarAvailable?: boolean
  activeSessionId?: string
  remoteControlActive?: boolean
  emergencyStoppedAt?: string
  updatedAt?: string
}

export interface ComputerHostEnrollLocalRequest {
  enrollmentCode: string
  name?: string
  machineName?: string
  platform?: string
}

export interface ComputerHostEnrollLocalResponse extends ComputerEnrollExchangeResponse {
  hostEnabled: boolean
  reportingActive: boolean
}
