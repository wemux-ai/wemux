// [INPUT]: Shared Computer contracts, registry store records, and executor/gate adapters.
// [OUTPUT]: Registry service types, code generators, DTO builders, host capability normalizer, and failure helpers.
// [POS]: Supporting contracts/helpers for the Computer registry service (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type {
  ComputerAccessPolicy,
  ComputerAuditEvent,
  ComputerBotBindingDto,
  ComputerDto,
  ComputerHostCapabilities,
  ControlPlaneToExecutorMessage,
  ExecutorDescriptor,
} from '@shared/types'
import { dispatchExecutorTaskMessage } from '../control-plane/executor-task-message'
import { executorRegistry } from '../control-plane/executor-registry'
import type { ComputerRecord, ComputerStore } from '../storage/postgres/computer-store'
import type { ComputerGate } from './gate/computer-gate'

export const ENROLLMENT_CODE_TTL_MS = 10 * 60_000
export const APPROVAL_CODE_TTL_MS = 10 * 60_000
export const APPROVAL_MAX_ATTEMPTS = 5
export const APPROVAL_ATTEMPT_WINDOW_MS = 10 * 60_000
export const ENROLLMENT_RATE_LIMIT_MAX_ATTEMPTS = 5
export const ENROLLMENT_RATE_LIMIT_WINDOW_MS = 10 * 60_000
export const CAPABILITY_AUDIT_THROTTLE_MS = 60_000
export const LAST_SEEN_MIRROR_THROTTLE_MS = 60_000
export const APPROVAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export type ComputerActorContext = {
  ip?: string
  userAgent?: string
  authSessionId?: string
  clientKey?: string
}

export type ComputerServiceFailure = {
  ok: false
  status: number
  code: string
  message: string
}

export type ComputerServiceResult<T> = { ok: true; value: T } | ComputerServiceFailure

export interface ComputerExecutorProvisionParams {
  ownerUserId: string
  teamId?: string
  workspaceIds?: string[]
  visibility: 'private' | 'team'
  previewExposureMode?: 'private' | 'public-ingress'
  label?: string
  machineId: string
  machineName: string
  name: string
  workspaceRoot: string
  maxConcurrency: number
  capabilities: string[]
  labels: string[]
  platform?: string
  version?: string
  trackPairing?: boolean
}

export type ComputerExecutorProvisionResult =
  | {
      ok: true
      executorId: string
      executorToken: string
      executor: ExecutorDescriptor
      reused?: boolean
    }
  | { ok: false; message: string }

export interface ComputerExecutorAdapter {
  provisionExecutor(params: ComputerExecutorProvisionParams): Promise<ComputerExecutorProvisionResult>
  getExecutor(executorId: string): ExecutorDescriptor | null
  deleteExecutor(executorId: string): ExecutorDescriptor | null
  sendMessage(executorId: string, message: ControlPlaneToExecutorMessage): boolean
}

export interface ComputerRegistryServiceDependencies {
  store?: ComputerStore
  executors?: ComputerExecutorAdapter
  gate?: ComputerGate
  getGate?: () => ComputerGate
  now?: () => string
  generateId?: () => string
  generateEnrollmentCode?: () => string
  generateApprovalCode?: () => string
  enrollmentCodeTtlMs?: number
  approvalCodeTtlMs?: number
  approvalMaxAttempts?: number
  approvalAttemptWindowMs?: number
  enrollmentRateLimitMaxAttempts?: number
  enrollmentRateLimitWindowMs?: number
  capabilityAuditThrottleMs?: number
  lastSeenMirrorThrottleMs?: number
}

export const defaultExecutorAdapter: ComputerExecutorAdapter = {
  provisionExecutor: (params) => executorRegistry.provisionExecutor(params),
  getExecutor: (executorId) => executorRegistry.getExecutor(executorId),
  deleteExecutor: (executorId) => executorRegistry.deleteExecutor(executorId),
  sendMessage: (executorId, message) => dispatchExecutorTaskMessage(executorId, message),
}

export const normalizeApprovalCode = (value: string) => (
  value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
)

export const hashComputerSecret = (value: string) => createHash('sha256').update(value).digest('hex')

export const generateApprovalCode = () => {
  let output = ''
  while (output.length < 8) {
    const bytes = randomBytes(16)
    for (const byte of bytes) {
      if (byte >= 256 - (256 % APPROVAL_CODE_ALPHABET.length)) {
        continue
      }
      output += APPROVAL_CODE_ALPHABET[byte % APPROVAL_CODE_ALPHABET.length]
      if (output.length === 8) {
        break
      }
    }
  }
  return output
}

export const generateEnrollmentCode = () => randomBytes(24).toString('base64url')

export const approvalFailure = (status: number, code: string, message: string): ComputerServiceFailure => ({
  ok: false,
  status,
  code,
  message,
})

export const notFound = (): ComputerServiceFailure => approvalFailure(404, 'computer_not_found', '电脑不存在或无权访问。')

export const safeHashEquals = (left: string, right: string) => {
  try {
    const leftBytes = Buffer.from(left, 'hex')
    const rightBytes = Buffer.from(right, 'hex')
    if (leftBytes.length !== rightBytes.length || leftBytes.length === 0) {
      return false
    }
    return timingSafeEqual(leftBytes, rightBytes)
  } catch {
    return false
  }
}

export const buildComputerDto = (
  record: ComputerRecord,
  executor: ExecutorDescriptor | null,
  boundBots: ComputerBotBindingDto[] = [],
): ComputerDto => {
  const host = record.hostCapabilities
  const platform = record.platform || host?.os.family || executor?.platform || 'unknown'
  const os = host?.os.family || record.platform || executor?.platform || 'unknown'
  const osVersion = record.osVersion ?? host?.os.version
  const arch = record.arch ?? host?.os.arch
  const online = executor?.status === 'online'
  return {
    id: record.id,
    executorId: executor?.executorId ?? record.id,
    ownerUserId: record.ownerUserId,
    name: record.name,
    platform,
    os,
    osVersion,
    arch,
    approvalStatus: record.approvalStatus,
    accessPolicy: record.accessPolicy,
    capabilities: {
      host: host ?? undefined,
      task: executor?.capabilities ?? [],
    },
    online,
    controllable: record.approvalStatus === 'approved' && online && record.accessPolicy.allowRemoteDesktop,
    lastSeenAt: record.lastSeenAt ?? executor?.lastSeenAt,
    boundBots,
    approvedAt: record.approvedAt,
    rejectedAt: record.rejectedAt,
    revokedAt: record.revokedAt,
    revokedReason: record.revokedReason,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

export const normalizeHostCapabilitySnapshot = (input: ComputerHostCapabilities): ComputerHostCapabilities => ({
  protocolVersion: input.protocolVersion.trim(),
  os: {
    family: input.os.family.trim(),
    version: input.os.version.trim(),
    arch: input.os.arch.trim(),
  },
  screen: {
    available: input.screen.available,
    permission: input.screen.permission,
    displays: input.screen.displays.map((display) => ({
      id: display.id,
      width: display.width,
      height: display.height,
      scale: display.scale,
      primary: display.primary,
    })),
    encoders: [...input.screen.encoders],
    maxFps: input.screen.maxFps,
  },
  input: {
    available: input.input.available,
    permission: input.input.permission,
    methods: [...input.input.methods],
    secureDesktopUnsupported: input.input.secureDesktopUnsupported,
  },
  hostVersion: input.hostVersion.trim(),
})
