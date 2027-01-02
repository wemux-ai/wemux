// [INPUT]: Enrollment/approval requests, executor registry reads/writes, host heartbeats, and the ComputerGate.
// [OUTPUT]: Computer registry service enforcing owner isolation, pending/revoked denial, approval code throttling, and audit.
// [POS]: Control-plane business logic for Computer enrollment and explicit owner approval (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerAccessPolicy,
  ComputerAccessPolicyPatch,
  ComputerApprovalCodeRotateResponse,
  ComputerAuditEvent,
  ComputerAuditListResponse,
  ComputerDto,
  ComputerEnrollExchangeRequest,
  ComputerEnrollExchangeResponse,
  ComputerEnrollmentRequest,
  ComputerEnrollmentResponse,
  ComputerHostCapabilities,
  ControlPlaneToExecutorMessage,
  ExecutorDescriptor,
} from '@shared/types'
import { DEFAULT_COMPUTER_ACCESS_POLICY } from '@shared/types'
import { cleanupDeletedExecutorReferences } from '../control-plane/executor-cleanup'
import { getAgent } from '../repositories/agent'
import { postgresComputerStore, parseComputerAuditCursor, type ComputerAuditDraft, type ComputerRecord } from '../storage/postgres/computer-store'
import { getComputerGate, type ComputerGate } from './gate/computer-gate'
import { createComputerHostSyncMethods } from './computer-registry-host-sync'
import {
  APPROVAL_ATTEMPT_WINDOW_MS,
  APPROVAL_CODE_TTL_MS,
  APPROVAL_MAX_ATTEMPTS,
  CAPABILITY_AUDIT_THROTTLE_MS,
  ENROLLMENT_CODE_TTL_MS,
  ENROLLMENT_RATE_LIMIT_MAX_ATTEMPTS,
  ENROLLMENT_RATE_LIMIT_WINDOW_MS,
  LAST_SEEN_MIRROR_THROTTLE_MS,
  approvalFailure,
  buildComputerDto,
  defaultExecutorAdapter,
  generateApprovalCode,
  generateEnrollmentCode,
  hashComputerSecret,
  normalizeApprovalCode,
  normalizeHostCapabilitySnapshot,
  notFound,
  safeHashEquals,
  type ComputerActorContext,
  type ComputerRegistryServiceDependencies,
  type ComputerServiceFailure,
  type ComputerServiceResult,
} from './computer-registry-support'

export { generateApprovalCode, generateEnrollmentCode, hashComputerSecret, normalizeApprovalCode } from './computer-registry-support'
export type {
  ComputerActorContext,
  ComputerExecutorAdapter,
  ComputerExecutorProvisionParams,
  ComputerExecutorProvisionResult,
  ComputerRegistryServiceDependencies,
  ComputerServiceFailure,
  ComputerServiceResult,
} from './computer-registry-support'

export type ComputerRegistryEvent =
  | {
      type: 'computer_sessions_closed'
      computerId: string
      reason: string
      at: string
    }
  | {
      type: 'computer_executor_offline'
      executorId: string
      computerId: string
      reason: string
      at: string
    }

export type ComputerRegistryListener = (event: ComputerRegistryEvent) => void | Promise<void>

export const createComputerRegistryService = (deps: ComputerRegistryServiceDependencies = {}) => {
  const store = deps.store ?? postgresComputerStore
  const executors = deps.executors ?? defaultExecutorAdapter
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const createEnrollmentCode = deps.generateEnrollmentCode ?? generateEnrollmentCode
  const createApprovalCode = deps.generateApprovalCode ?? generateApprovalCode
  const enrollmentCodeTtlMs = deps.enrollmentCodeTtlMs ?? ENROLLMENT_CODE_TTL_MS
  const approvalCodeTtlMs = deps.approvalCodeTtlMs ?? APPROVAL_CODE_TTL_MS
  const approvalMaxAttempts = deps.approvalMaxAttempts ?? APPROVAL_MAX_ATTEMPTS
  const approvalAttemptWindowMs = deps.approvalAttemptWindowMs ?? APPROVAL_ATTEMPT_WINDOW_MS
  const enrollmentRateLimitMaxAttempts = deps.enrollmentRateLimitMaxAttempts ?? ENROLLMENT_RATE_LIMIT_MAX_ATTEMPTS
  const enrollmentRateLimitWindowMs = deps.enrollmentRateLimitWindowMs ?? ENROLLMENT_RATE_LIMIT_WINDOW_MS
  const capabilityAuditThrottleMs = deps.capabilityAuditThrottleMs ?? CAPABILITY_AUDIT_THROTTLE_MS
  const lastSeenMirrorThrottleMs = deps.lastSeenMirrorThrottleMs ?? LAST_SEEN_MIRROR_THROTTLE_MS

  const resolveGate = (): ComputerGate => deps.gate ?? deps.getGate?.() ?? getComputerGate()
  const enrollmentFailures = new Map<string, { count: number; windowStartedAt: number }>()
  const listeners = new Set<ComputerRegistryListener>()

  const nowMs = () => Date.parse(now())

  const publishEvent = async (event: ComputerRegistryEvent) => {
    for (const listener of listeners) {
      try {
        await listener(event)
      } catch (error) {
        console.error('[computer-registry] listener failed', {
          type: event.type,
          computerId: event.computerId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const auditDraft = (input: {
    computerId: string
    actorType: ComputerAuditDraft['actorType']
    actorId?: string
    eventType: string
    sessionId?: string
    viewerId?: string
    leaseId?: string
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
    surface: input.surface,
    metadata: input.metadata,
    ip: input.context?.ip,
    userAgent: input.context?.userAgent,
    createdAt: input.createdAt ?? now(),
  })

  const sendExecutorMessage = (executorId: string, message: ControlPlaneToExecutorMessage) => {
    try {
      return executors.sendMessage(executorId, message)
    } catch (error) {
      console.error('[computer-registry] failed to send executor message', {
        executorId,
        type: message.type,
        error: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  /** Legacy pending_approval records are auto-approved under the new default-connect policy. */
  const autoApproveLegacyComputer = async (record: ComputerRecord): Promise<ComputerRecord> => {
    if (record.approvalStatus !== 'pending_approval') {
      return record
    }
    const approvedAt = now()
    const approved = await store.approveComputer({
      computerId: record.id,
      ownerUserId: record.ownerUserId,
      approvedAt,
      approvedByUserId: record.ownerUserId,
      allowRemoteDesktop: true,
      allowAgentControl: record.accessPolicy?.allowAgentControl === true,
      audit: auditDraft({
        computerId: record.id,
        actorType: 'system',
        actorId: record.ownerUserId,
        eventType: 'computer.auto_approved',
        metadata: { reason: 'legacy_pending_approval' },
        createdAt: approvedAt,
      }),
    })
    if (!approved) {
      return record
    }
    sendExecutorMessage(record.id, {
      type: 'computer.approval.updated',
      computerId: record.id,
      approvalStatus: 'approved',
      accessPolicy: approved.accessPolicy,
      at: approvedAt,
    })
    return approved
  }

  const getOwnedComputerRecord = async (
    userId: string,
    computerId: string,
  ): Promise<{ ok: true; computer: ComputerRecord } | ComputerServiceFailure> => {
    const computer = await store.getComputer(computerId)
    if (!computer || computer.ownerUserId !== userId) {
      return notFound()
    }
    return { ok: true, computer: await autoApproveLegacyComputer(computer) }
  }

  const buildBoundBotsForComputer = async (computer: ComputerRecord) => {
    if (!store.listBotBindingsForComputer) {
      return []
    }
    const bindings = await store.listBotBindingsForComputer(computer.id)
    return bindings
      .filter((binding) => !binding.revokedAt && binding.ownerUserId === computer.ownerUserId)
      .map((binding) => {
        const agent = getAgent(binding.agentId)
        return {
          bindingId: binding.id,
          agentId: binding.agentId,
          ...(agent?.ownerUserId === computer.ownerUserId && agent.name ? { agentName: agent.name } : {}),
          boundAt: binding.createdAt,
          status: binding.status,
          permissions: binding.permissions,
          updatedAt: binding.updatedAt,
        }
      })
  }

  const buildComputerDtoWithBindings = async (record: ComputerRecord, executor: ExecutorDescriptor | null) => (
    buildComputerDto(record, executor, await buildBoundBotsForComputer(record))
  )

  const getEnrollmentRateLimit = (key: string) => {
    const entry = enrollmentFailures.get(key)
    if (!entry) {
      return null
    }
    if (nowMs() - entry.windowStartedAt >= enrollmentRateLimitWindowMs) {
      enrollmentFailures.delete(key)
      return null
    }
    if (entry.count >= enrollmentRateLimitMaxAttempts) {
      return approvalFailure(429, 'enrollment_rate_limited', '注册请求过于频繁，请稍后再试。')
    }
    return null
  }

  const recordEnrollmentFailure = (key: string) => {
    const currentMs = nowMs()
    const entry = enrollmentFailures.get(key)
    if (!entry || currentMs - entry.windowStartedAt >= enrollmentRateLimitWindowMs) {
      enrollmentFailures.set(key, { count: 1, windowStartedAt: currentMs })
      return
    }
    entry.count += 1
  }

  const service = {
    subscribe(listener: ComputerRegistryListener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async createEnrollment(
      userId: string,
      input: ComputerEnrollmentRequest,
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerEnrollmentResponse>> {
      const existing = await store.listComputersByOwner(userId)
      const gateAccess = await resolveGate().ensureEnrollmentAccess({
        userId,
        platform: input.platform?.trim() || undefined,
        existingComputers: existing.length,
      })
      if (!gateAccess.allowed) {
        return approvalFailure(403, 'computer_gate_denied', gateAccess.message)
      }
      const code = createEnrollmentCode()
      const createdAt = now()
      const expiresAt = new Date(Date.parse(createdAt) + enrollmentCodeTtlMs).toISOString()
      const id = generateId()
      await store.createEnrollment({
        id,
        ownerUserId: userId,
        codeHash: hashComputerSecret(code),
        createdByAuthSessionId: context?.authSessionId,
        expiresAt,
        createdAt,
      })
      return {
        ok: true,
        value: {
          enrollmentId: id,
          code,
          expiresAt,
        },
      }
    },

    async exchangeEnrollmentCode(
      input: ComputerEnrollExchangeRequest,
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerEnrollExchangeResponse>> {
      const rateKey = context?.clientKey?.trim() || context?.ip?.trim() || 'unknown'
      const rateLimited = getEnrollmentRateLimit(rateKey)
      if (rateLimited) {
        return rateLimited
      }

      const enrollmentCode = input.enrollmentCode.trim()
      const consumed = await store.consumeEnrollment(hashComputerSecret(enrollmentCode), now())
      if (consumed.status !== 'consumed') {
        recordEnrollmentFailure(rateKey)
        // Never reveal whether the code belonged to another account or was already used.
        return approvalFailure(400, 'enrollment_invalid', '注册码无效或已过期。')
      }

      const ownerUserId = consumed.record.ownerUserId
      const existingComputers = await store.listComputersByOwner(ownerUserId)
      const gateAccess = await resolveGate().ensureEnrollmentAccess({
        userId: ownerUserId,
        platform: input.platform?.trim() || undefined,
        existingComputers: existingComputers.length,
      })
      if (!gateAccess.allowed) {
        recordEnrollmentFailure(rateKey)
        return approvalFailure(403, 'computer_gate_denied', gateAccess.message)
      }

      const hostCapabilities = input.hostCapabilities
        ? normalizeHostCapabilitySnapshot(input.hostCapabilities)
        : undefined
      const provisioned = await executors.provisionExecutor({
        ownerUserId,
        teamId: undefined,
        workspaceIds: [],
        visibility: 'private',
        previewExposureMode: 'private',
        machineId: input.machineId.trim(),
        machineName: input.machineName.trim(),
        name: input.name.trim() || input.machineName.trim(),
        workspaceRoot: input.workspaceRoot.trim(),
        maxConcurrency: Math.max(1, input.maxConcurrency ?? 5),
        capabilities: input.capabilities ?? ['code-execution', 'git-operations'],
        labels: input.labels ?? [],
        platform: input.platform?.trim() || hostCapabilities?.os.family,
        version: input.version?.trim(),
        trackPairing: false,
      })
      if (!provisioned.ok) {
        recordEnrollmentFailure(rateKey)
        return approvalFailure(400, 'executor_provision_failed', provisioned.message)
      }
      enrollmentFailures.delete(rateKey)

      const createdAt = now()
      const machineId = input.machineId.trim()
      const platform = input.platform?.trim() || hostCapabilities?.os.family || provisioned.executor.platform || 'unknown'

      // Idempotent dedupe: the same owner + machine identity must only keep one
      // Computer record even if older enrollments minted different executor ids.
      const ownedComputers = await store.listComputersByOwner(ownerUserId)
      for (const existing of ownedComputers) {
        if (existing.id === provisioned.executorId) {
          continue
        }
        const existingExecutor = executors.getExecutor(existing.id)
        const sameMachine = (existingExecutor?.machineId?.trim() || '') === machineId
          || (existingExecutor?.machineId?.trim() || '') === (provisioned.executor.machineId?.trim() || '')
        if (!sameMachine) {
          continue
        }
        if (store.deleteComputer) {
          await store.deleteComputer(existing.id)
        }
        cleanupDeletedExecutorReferences(existing.id)
        executors.deleteExecutor(existing.id)
        await publishEvent({
          type: 'computer_sessions_closed',
          computerId: existing.id,
          reason: 'computer_duplicate_removed',
          at: createdAt,
        })
      }

      const record: ComputerRecord = {
        id: provisioned.executorId,
        ownerUserId,
        name: input.name.trim() || provisioned.executor.name || input.machineName.trim(),
        platform,
        osVersion: hostCapabilities?.os.version,
        arch: hostCapabilities?.os.arch,
        approvalStatus: 'approved',
        approvedAt: createdAt,
        approvedByUserId: ownerUserId,
        approvalAttempts: 0,
        accessPolicy: { ...DEFAULT_COMPUTER_ACCESS_POLICY, allowAgentControl: false },
        hostCapabilities,
        leaseEpoch: 0,
        lastSeenAt: createdAt,
        createdAt,
        updatedAt: createdAt,
      }
      const saved = await store.createOrUpdateComputer(record, auditDraft({
        computerId: record.id,
        actorType: 'user',
        actorId: ownerUserId,
        eventType: 'computer.enrolled',
        metadata: {
          platform: record.platform,
          machineId,
          machineName: input.machineName.trim(),
          name: record.name,
          autoApproved: true,
        },
        context,
      }))
      await store.appendAuditLog(auditDraft({
        computerId: record.id,
        actorType: 'system',
        actorId: ownerUserId,
        eventType: 'computer.approved',
        metadata: { autoApproved: true, allowRemoteDesktop: true },
        context,
        createdAt,
      }))
      resolveGate().recordUsageEvent({
        type: 'computer.enrolled',
        userId: ownerUserId,
        computerId: saved.id,
        at: createdAt,
        metadata: { platform: saved.platform },
      })
      const computer = buildComputerDto(saved, provisioned.executor)
      return {
        ok: true,
        value: {
          executorId: provisioned.executorId,
          executorToken: provisioned.executorToken,
          executor: provisioned.executor,
          computer,
          approvalCode: '',
          approvalCodeExpiresAt: '',
        },
      }
    },

    async rotateApprovalCode(executorId: string): Promise<ComputerServiceResult<ComputerApprovalCodeRotateResponse>> {
      const computer = await store.getComputer(executorId)
      if (!computer) {
        return approvalFailure(404, 'computer_not_found', '电脑不存在。')
      }
      const executor = executors.getExecutor(executorId)
      if (!executor || executor.ownerUserId !== computer.ownerUserId) {
        return approvalFailure(404, 'computers_executor_mismatch', '电脑执行器不存在或归属不匹配。')
      }
      if (computer.approvalStatus !== 'pending_approval') {
        return approvalFailure(409, 'computer_not_pending_approval', '当前电脑不在待批准状态。')
      }
      const approvalCode = createApprovalCode()
      const expiresAt = new Date(Date.parse(now()) + approvalCodeTtlMs).toISOString()
      const updated = await store.updateApprovalCode({
        computerId: computer.id,
        approvalCodeHash: hashComputerSecret(approvalCode),
        approvalCodeExpiresAt: expiresAt,
        updatedAt: now(),
        audit: auditDraft({
          computerId: computer.id,
          actorType: 'system',
          actorId: executorId,
          eventType: 'computer.approval_code.rotated',
        }),
      })
      if (!updated) {
        return approvalFailure(404, 'computer_not_found', '电脑不存在。')
      }
      return { ok: true, value: { approvalCode, expiresAt } }
    },

    async listComputers(userId: string): Promise<ComputerServiceResult<ComputerDto[]>> {
      const records = await store.listComputersByOwner(userId)
      const normalized = await Promise.all(records.map((record) => autoApproveLegacyComputer(record)))
      const seenMachineIds = new Set<string>()
      const dtos = (await Promise.all(normalized.map(async (record) => {
        const executor = executors.getExecutor(record.id)
        if (executor && executor.ownerUserId !== record.ownerUserId) {
          return null
        }
        const machineId = executor?.machineId?.trim() || ''
        if (machineId) {
          if (seenMachineIds.has(machineId)) {
            return null
          }
          seenMachineIds.add(machineId)
        }
        return buildComputerDtoWithBindings(record, executor)
      }))).filter((dto): dto is ComputerDto => Boolean(dto))
      return { ok: true, value: dtos }
    },

    async getComputer(userId: string, computerId: string): Promise<ComputerServiceResult<ComputerDto>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const executor = executors.getExecutor(computerId)
      if (executor && executor.ownerUserId !== owned.computer.ownerUserId) {
        return notFound()
      }
      return { ok: true, value: await buildComputerDtoWithBindings(owned.computer, executor) }
    },

    async approveComputer(
      userId: string,
      computerId: string,
      input: { approvalCode?: string; allowRemoteDesktop?: boolean },
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerDto>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const computer = owned.computer
      const executor = executors.getExecutor(computerId)
      if (!executor || executor.ownerUserId !== computer.ownerUserId) {
        return approvalFailure(409, 'computer_executor_missing', '电脑执行器不存在或归属不匹配。')
      }
      if (computer.approvalStatus === 'approved') {
        return { ok: true, value: await buildComputerDtoWithBindings(computer, executor) }
      }
      if (computer.approvalStatus !== 'pending_approval') {
        return approvalFailure(409, 'computer_not_pending_approval', '当前电脑不在可批准状态。')
      }

      const allowRemoteDesktop = input.allowRemoteDesktop !== false
      const approvedAt = now()
      const approved = await store.approveComputer({
        computerId,
        ownerUserId: userId,
        approvedAt,
        approvedByUserId: userId,
        allowRemoteDesktop,
        allowAgentControl: false,
        audit: auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.approved',
          metadata: { allowRemoteDesktop },
          context,
        }),
      })
      if (!approved) {
        return approvalFailure(409, 'computer_not_pending_approval', '当前电脑不在可批准状态。')
      }
      sendExecutorMessage(computerId, {
        type: 'computer.approval.updated',
        computerId,
        approvalStatus: 'approved',
        accessPolicy: approved.accessPolicy,
        at: approvedAt,
      })
      return { ok: true, value: await buildComputerDtoWithBindings(approved, executors.getExecutor(computerId)) }
    },

    async rejectComputer(
      userId: string,
      computerId: string,
      input: { reason?: string } = {},
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerDto>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const executor = executors.getExecutor(computerId)
      if (executor && executor.ownerUserId !== owned.computer.ownerUserId) {
        return notFound()
      }
      if (owned.computer.approvalStatus !== 'pending_approval') {
        return approvalFailure(409, 'computer_not_pending_approval', '只有待批准的电脑可以被拒绝。')
      }
      const rejectedAt = now()
      const reason = input.reason?.trim() || undefined
      const rejected = await store.rejectComputer({
        computerId,
        ownerUserId: userId,
        rejectedAt,
        audit: auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.rejected',
          metadata: reason ? { reason } : undefined,
          context,
        }),
      })
      if (!rejected) {
        return approvalFailure(409, 'computer_not_pending_approval', '只有待批准的电脑可以被拒绝。')
      }
      sendExecutorMessage(computerId, {
        type: 'computer.approval.updated',
        computerId,
        approvalStatus: 'rejected',
        accessPolicy: rejected.accessPolicy,
        at: rejectedAt,
      })
      sendExecutorMessage(computerId, {
        type: 'executor.unpair',
        reason: reason || '电脑已被所有者拒绝，请重新注册并批准。',
        shutdown: false,
        at: rejectedAt,
      })
      cleanupDeletedExecutorReferences(computerId)
      executors.deleteExecutor(computerId)
      await publishEvent({
        type: 'computer_sessions_closed',
        computerId,
        reason: 'computer_rejected',
        at: rejectedAt,
      })
      return { ok: true, value: await buildComputerDtoWithBindings(rejected, null) }
    },

    async updateComputer(
      userId: string,
      computerId: string,
      input: { name?: string; accessPolicy?: ComputerAccessPolicyPatch },
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerDto>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const computer = owned.computer
      const nextName = input.name !== undefined ? input.name.trim() : computer.name
      if (!nextName) {
        return approvalFailure(400, 'invalid_name', '电脑名称不能为空。')
      }
      const nextAllowRemoteDesktop = input.accessPolicy?.allowRemoteDesktop ?? computer.accessPolicy.allowRemoteDesktop
      const nextAllowAgentControl = input.accessPolicy?.allowAgentControl ?? computer.accessPolicy.allowAgentControl === true
      const policyChanged = input.accessPolicy !== undefined && (
        nextAllowRemoteDesktop !== computer.accessPolicy.allowRemoteDesktop
        || nextAllowAgentControl !== (computer.accessPolicy.allowAgentControl === true)
      )
      const nextPolicy: ComputerAccessPolicy = {
        ...computer.accessPolicy,
        allowRemoteDesktop: nextAllowRemoteDesktop,
        allowAgentControl: nextAllowAgentControl,
      }
      const nameChanged = nextName !== computer.name
      if (!nameChanged && !policyChanged) {
        return { ok: true, value: await buildComputerDtoWithBindings(computer, executors.getExecutor(computerId)) }
      }
      const updatedAt = now()
      const updated = await store.updateComputerFields(computerId, {
        ...(nameChanged ? { name: nextName } : {}),
        ...(policyChanged ? { accessPolicy: nextPolicy } : {}),
        updatedAt,
      })
      if (!updated) {
        return notFound()
      }
      if (policyChanged) {
        await store.appendAuditLog(auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.access_policy.changed',
          metadata: {
            previousPolicy: computer.accessPolicy,
            nextPolicy,
          },
          context,
        }))
        if (!nextPolicy.allowRemoteDesktop) {
          await store.closeActiveDesktopSessions({
            computerId,
            closedAt: updatedAt,
            reason: 'access_policy_changed',
          })
          await publishEvent({
            type: 'computer_sessions_closed',
            computerId,
            reason: 'access_policy_changed',
            at: updatedAt,
          })
        }
        if (!nextPolicy.allowAgentControl) {
          const revokedBindings = await store.revokeActiveBotBindingsForComputer({
            computerId,
            revokedAt: updatedAt,
            revokedByUserId: userId,
            reason: 'access_policy_changed',
          })
          for (const binding of revokedBindings) {
            await store.appendAuditLog(auditDraft({
              computerId,
              actorType: 'system',
              actorId: userId,
              eventType: 'computer.bot_binding.revoked',
              metadata: {
                bindingId: binding.id,
                agentId: binding.agentId,
                reason: 'access_policy_changed',
              },
              context,
              createdAt: updatedAt,
            }))
          }
        }
        sendExecutorMessage(computerId, {
          type: 'computer.approval.updated',
          computerId,
          approvalStatus: updated.approvalStatus,
          accessPolicy: updated.accessPolicy,
          at: updatedAt,
        })
      }
      return { ok: true, value: await buildComputerDtoWithBindings(updated, executors.getExecutor(computerId)) }
    },

    async revokeComputer(
      userId: string,
      computerId: string,
      input: { reason?: string } = {},
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerDto>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      if (owned.computer.approvalStatus === 'revoked') {
        return { ok: true, value: await buildComputerDtoWithBindings(owned.computer, null) }
      }
      const executor = executors.getExecutor(computerId)
      if (executor && executor.ownerUserId !== owned.computer.ownerUserId) {
        return notFound()
      }
      const revokedAt = now()
      const reason = input.reason?.trim() || undefined
      const revoked = await store.revokeComputer({
        computerId,
        ownerUserId: userId,
        revokedAt,
        revokedByUserId: userId,
        reason,
        audit: auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.revoked',
          metadata: reason ? { reason } : undefined,
          context,
        }),
      })
      if (!revoked) {
        const latest = await store.getComputer(computerId)
        if (!latest || latest.ownerUserId !== userId) {
          return notFound()
        }
        return { ok: true, value: await buildComputerDtoWithBindings(latest, executors.getExecutor(computerId)) }
      }
      sendExecutorMessage(computerId, {
        type: 'computer.approval.updated',
        computerId,
        approvalStatus: 'revoked',
        accessPolicy: revoked.accessPolicy,
        at: revokedAt,
      })
      sendExecutorMessage(computerId, {
        type: 'executor.unpair',
        reason: reason || '电脑已被所有者撤销授权。',
        shutdown: false,
        at: revokedAt,
      })
      cleanupDeletedExecutorReferences(computerId)
      executors.deleteExecutor(computerId)
      await publishEvent({
        type: 'computer_sessions_closed',
        computerId,
        reason: 'computer_revoked',
        at: revokedAt,
      })
      return { ok: true, value: await buildComputerDtoWithBindings(revoked, null) }
    },

    async unpairByExecutorToken(executorId: string, context?: ComputerActorContext): Promise<ComputerServiceResult<{ ok: true }>> {
      const computer = await store.getComputer(executorId)
      if (!computer) {
        executors.deleteExecutor(executorId)
        return { ok: true, value: { ok: true } }
      }
      const executor = executors.getExecutor(executorId)
      if (executor && executor.ownerUserId !== computer.ownerUserId) {
        return notFound()
      }
      if (computer.approvalStatus !== 'revoked') {
        const revokedAt = now()
        await store.revokeComputer({
          computerId: computer.id,
          ownerUserId: computer.ownerUserId,
          revokedAt,
          revokedByUserId: undefined,
          reason: 'local_unpair',
          audit: auditDraft({
            computerId: computer.id,
            actorType: 'system',
            actorId: executorId,
            eventType: 'computer.revoked',
            metadata: { reason: 'local_unpair' },
            context,
          }),
        })
        sendExecutorMessage(executorId, {
          type: 'computer.approval.updated',
          computerId: computer.id,
          approvalStatus: 'revoked',
          accessPolicy: computer.accessPolicy,
          at: revokedAt,
        })
      }
      sendExecutorMessage(executorId, {
        type: 'executor.unpair',
        reason: '本机已退出并解绑电脑。',
        shutdown: false,
        at: now(),
      })
      cleanupDeletedExecutorReferences(executorId)
      executors.deleteExecutor(executorId)
      return { ok: true, value: { ok: true } }
    },

    async isComputerExecutor(executorId: string) {
      return Boolean(await store.getComputer(executorId))
    },

    async pushApprovalState(executorId: string) {
      const computer = await store.getComputer(executorId)
      if (!computer) {
        return
      }
      sendExecutorMessage(executorId, {
        type: 'computer.approval.updated',
        computerId: computer.id,
        approvalStatus: computer.approvalStatus,
        accessPolicy: computer.accessPolicy,
        at: now(),
      })
    },

    async authorizeDesktopSession(
      userId: string,
      computerId: string,
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<{ computer: ComputerDto; executor: ExecutorDescriptor }>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const computer = owned.computer
      if (computer.approvalStatus !== 'approved') {
        return approvalFailure(403, 'computer_not_approved', '电脑尚未通过所有者批准，不能开启远程桌面或敏感入口。')
      }
      if (!computer.accessPolicy.allowRemoteDesktop) {
        return approvalFailure(403, 'remote_desktop_disabled', '这台电脑的远程桌面访问已被关闭。')
      }
      const executor = executors.getExecutor(computerId)
      if (!executor || executor.ownerUserId !== computer.ownerUserId) {
        return approvalFailure(409, 'computer_executor_missing', '电脑执行器不存在或归属不匹配。')
      }
      const gateAccess = await resolveGate().ensureDesktopAccess({
        userId,
        computerId,
        approvalStatus: computer.approvalStatus,
      })
      if (!gateAccess.allowed) {
        return approvalFailure(403, 'computer_gate_denied', gateAccess.message)
      }
      if (executor.status !== 'online') {
        return approvalFailure(409, 'computer_offline', '电脑当前不在线。')
      }
      return {
        ok: true,
        value: {
          computer: await buildComputerDtoWithBindings(computer, executor),
          executor,
        },
      }
    },

    async listAudit(
      userId: string,
      computerId: string,
      query: { limit?: number; cursor?: string } = {},
    ): Promise<ComputerServiceResult<ComputerAuditListResponse>> {
      const owned = await getOwnedComputerRecord(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const cursor = parseComputerAuditCursor(query.cursor)
      if (query.cursor?.trim() && !cursor) {
        return approvalFailure(400, 'invalid_cursor', '审计分页游标无效。')
      }
      const result = await store.listAuditLogs({
        computerId,
        limit: query.limit,
        cursor,
      })
      return {
        ok: true,
        value: {
          items: result.items as ComputerAuditEvent[],
          nextCursor: result.nextCursor,
        },
      }
    },

    ...createComputerHostSyncMethods({
      store,
      executors,
      now,
      lastSeenMirrorThrottleMs,
      capabilityAuditThrottleMs,
      createAuditDraft: (input) => auditDraft(input),
      publishEvent: (event) => publishEvent(event),
    }),
  }

  return service
}

export type ComputerRegistryService = ReturnType<typeof createComputerRegistryService>

export const computerRegistryService = createComputerRegistryService()
