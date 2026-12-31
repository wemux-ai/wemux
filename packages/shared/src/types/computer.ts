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

export type BotComputerBindingStatus = 'active' | 'suspended' | 'revoked'

export interface BotComputerPermissions {
  /** Binding-level master switch. Defaults to true when an owner creates a binding. */
  enabled: boolean
  screenshot: boolean
  windowInfo: boolean
  input: boolean
  launchApps: 'deny' | 'ask' | 'allow'
  sensitiveActions: 'deny' | 'ask'
  allowedApps?: string[]
  deniedApps?: string[]
  allowedDisplays?: number[]
  maxInputActionsPerMinute?: number
}

export const DEFAULT_BOT_COMPUTER_PERMISSIONS: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

export interface BotComputerBinding {
  id: string
  ownerUserId: string
  botId: string
  computerId: string
  status: BotComputerBindingStatus
  permissions: BotComputerPermissions
  createdByUserId: string
  createdAt: string
  updatedAt: string
  revokedAt?: string
  revokedByUserId?: string
  revokeReason?: string
}

export interface ComputerBotBindingDto {
  bindingId?: string
  agentId: string
  agentName?: string
  boundAt: string
  status?: BotComputerBindingStatus
  permissions?: BotComputerPermissions
  updatedAt?: string
}

export interface BotComputerPermissionsPatch {
  enabled?: boolean
  screenshot?: boolean
  windowInfo?: boolean
  input?: boolean
  launchApps?: BotComputerPermissions['launchApps']
  sensitiveActions?: BotComputerPermissions['sensitiveActions']
  allowedApps?: string[]
  deniedApps?: string[]
  allowedDisplays?: number[]
  maxInputActionsPerMinute?: number
}

export interface ComputerBotBindingCreateRequest {
  agentId: string
  permissions?: BotComputerPermissionsPatch
}

export interface BotComputerBindingSummary {
  bound: boolean
  binding?: BotComputerBinding
  computer?: {
    id: string
    name: string
    platform: string
    online: boolean
    approvalStatus: ComputerApprovalStatus
    allowAgentControl: boolean
    capabilities?: ComputerHostCapabilities
  }
  botWorkspaceRoot?: string
}

export interface ComputerBindingListResponse {
  bindings: ComputerBotBindingDto[]
}

export interface ComputerDisplayLayout {
  displayId: string
  primary: boolean
  origin: { x: number; y: number }
  logicalWidth: number
  logicalHeight: number
  pixelWidth: number
  pixelHeight: number
  scaleFactor: number
}

export type ComputerCoordinateSpace = 'logical' | 'normalized'

export interface ComputerCursorInfo {
  x: number
  y: number
  displayId?: string
  coordinateSpace: 'logical'
}

export interface ComputerWindowInfo {
  windowId: string
  appName: string
  bundleId?: string
  title: string
  bounds: { x: number; y: number; width: number; height: number }
  displayId?: string
  isActive: boolean
  isOnScreen: boolean
}

export interface ComputerPermissionsSnapshot {
  screenRecording: boolean
  accessibility: boolean
}

export type ComputerToolName =
  | 'computer.info'
  | 'computer.screenshot'
  | 'computer.cursor'
  | 'computer.list_windows'
  | 'computer.active_window'
  | 'computer.read_window'
  | 'computer.act_window'
  | 'computer.move'
  | 'computer.click'
  | 'computer.double_click'
  | 'computer.right_click'
  | 'computer.type'
  | 'computer.key'
  | 'computer.scroll'
  | 'computer.launch_app'
  | 'computer.wait'
  | 'computer.request_control'
  | 'computer.release_control'

export type ComputerToolErrorCode =
  | 'computer_not_bound'
  | 'computer_offline'
  | 'computer_owner_mismatch'
  | 'feature_disabled'
  | 'permission_denied'
  | 'screen_permission_denied'
  | 'accessibility_permission_denied'
  | 'secure_desktop_unavailable'
  | 'control_busy'
  | 'control_lost'
  | 'approval_required'
  | 'approval_rejected'
  | 'approval_timeout'
  | 'invalid_coordinates'
  | 'display_not_found'
  | 'window_not_found'
  | 'target_changed'
  | 'stale_snapshot'
  | 'element_action_unsupported'
  | 'window_accessibility_unavailable'
  | 'app_not_found'
  | 'unsupported_platform'
  | 'rate_limited'
  | 'timeout'
  | 'action_failed'
  | 'invalid_arguments'

export interface ComputerToolError {
  code: ComputerToolErrorCode
  message: string
  retryable?: boolean
  details?: {
    holder?: { actorType: 'human' | 'bot'; id: string; name?: string }
    retryAfterMs?: number
    actionId?: string
    partial?: boolean
  }
}

export interface ComputerToolResult {
  actionId?: string
  [key: string]: unknown
}

/**
 * Window-scoped action policy resolved by the control plane for the target window.
 * The worker re-checks the live target window against it right before a single input,
 * so a window that changed into a denied/sensitive app between preflight and action stops.
 */
export interface ComputerTargetWindowPolicy {
  allowedApps?: string[]
  deniedApps?: string[]
  sensitiveActions?: 'deny' | 'ask'
  /** True only when the owner approved this single action through the approval flow. */
  sensitiveApprovalGranted?: boolean
}

export interface ComputerToolCallContext {
  requestId: string
  computerId: string
  botId: string
  ownerUserId: string
  workspaceId?: string
  workspaceSessionId?: string
  promptRequestId?: string
  tool: ComputerToolName
  arguments: Record<string, unknown>
  timeoutMs: number
  at: string
  /** Present for window-targeted read/input tools; never trusted from model arguments. */
  targetPolicy?: ComputerTargetWindowPolicy
}

export interface ExecutorComputerContext {
  computerId: string
  botId: string
  ownerUserId: string
  botWorkspaceRoot: string
  permissions: BotComputerPermissions
  workspaceId?: string
  workspaceSessionId?: string
  promptRequestId?: string
}

export type ComputerActionEventType =
  | 'cursor'
  | 'click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'window'
  | 'launch'
  | 'action_start'
  | 'action_end'
  | 'lease'
  | 'state'
  | 'control_lost'
  | 'approval'

export interface ComputerActionActor {
  actorType: 'bot' | 'human'
  id: string
  name?: string
  avatarUrl?: string
}

export interface ComputerActionEvent {
  id: string
  computerId: string
  seq: number
  at: string
  type: ComputerActionEventType
  actor: ComputerActionActor
  workspaceId?: string
  workspaceSessionId?: string
  requestId?: string
  actionId?: string
  displayId?: string
  data?: Record<string, unknown>
}

export type ComputerApprovalRequestStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'canceled'

export interface ComputerApprovalRequestRecord {
  approvalId: string
  interactionId: string
  computerId: string
  ownerUserId: string
  botId: string
  sessionId?: string
  workspaceId?: string
  workspaceSessionId?: string
  tool: ComputerToolName
  title: string
  prompt?: string
  reason: string
  argsSummary: Record<string, unknown>
  /** Persistent lifecycle status; omitted by legacy read models only when still pending. */
  status?: ComputerApprovalRequestStatus
  resolvedBy?: string
  resolvedAt?: string
  updatedAt?: string
  createdAt: string
  expiresAt: string
}

export type ComputerApprovalResolveDecision = 'approve' | 'reject'

export interface ComputerApprovalResolveRequest {
  decision: ComputerApprovalResolveDecision
}

export interface ComputerApprovalResolveResponse {
  ok: true
  approvalId: string
  decision: ComputerApprovalResolveDecision
  idempotent?: boolean
}

export interface ComputerPendingApprovalListResponse {
  approvals: ComputerApprovalRequestRecord[]
}

export interface ComputerActionEventEnvelope {
  type: 'computer.action.event'
  computerId: string
  event: ComputerActionEvent
}

export interface ComputerLeaseEventEnvelope {
  type: 'computer.lease.event'
  computerId: string
  lease: import('./computer-desktop').LeaseStateDto
  reason?: string
}

export interface ComputerEventWsSnapshotMessage {
  type: 'computer.snapshot'
  computerId: string
  events: ComputerActionEvent[]
  lease: import('./computer-desktop').LeaseStateDto
}

export type ComputerEventWsServerMessage =
  | ComputerEventWsSnapshotMessage
  | ComputerActionEventEnvelope
  | ComputerLeaseEventEnvelope

export interface ComputerDto {
  id: string
  executorId?: string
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

export interface WorkerHostControlState {
  status: 'free' | 'controlled' | 'yielded'
  holderActorType?: 'human' | 'bot'
  holderActorId?: string
  holderName?: string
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
  control?: WorkerHostControlState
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
