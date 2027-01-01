// [INPUT]: Computer tool approval requests, owner decisions, expiry timers, persistent approval store, and timeline interaction hooks.
// [OUTPUT]: Persistent pending approval registry with DB-enforced per-BOT dedupe, atomic resolve/idempotency, waiter recovery, and owner-scoped listing.
// [POS]: Server-side approval boundary for risky Computer tool actions (A4); reuses existing interaction decision routes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerApprovalRequestRecord,
  ComputerApprovalResolveDecision,
  ComputerPendingApprovalListResponse,
} from '@shared/types'
import type { ChatTimelineInteraction } from '@shared/timeline'
import {
  postgresComputerApprovalStore,
  type ComputerApprovalStore,
  type PersistedComputerApprovalRecord,
} from '../storage/postgres/computer-approval-store'
import { publishMainChatEvent } from './main-chat-ws-service'
import { registerMainChatPendingInteraction, updateMainChatInteractionStatus } from './main-chat-interaction-registry'
import { notifyMobilePushEvent } from './mobile-push-dispatcher'

export const DEFAULT_COMPUTER_APPROVAL_TIMEOUT_MS = 120_000
export const MAX_PENDING_COMPUTER_APPROVALS_PER_BOT = 1
export const DEFAULT_COMPUTER_APPROVAL_POLL_INTERVAL_MS = 250

export type ComputerApprovalWaitResult = {
  decision: ComputerApprovalResolveDecision | 'timeout' | 'cancelled'
  record: ComputerApprovalRequestRecord
}

export type ComputerApprovalResolveResult =
  | {
      ok: true
      record: ComputerApprovalRequestRecord
      decision: ComputerApprovalResolveDecision
      idempotent?: boolean
    }
  | {
      ok: false
      reason: 'not_found' | 'forbidden' | 'already_resolved' | 'expired'
      record?: ComputerApprovalRequestRecord
      existingDecision?: ComputerApprovalResolveDecision
    }

export type ComputerApprovalNotifier = (input: {
  record: ComputerApprovalRequestRecord
  interaction: ChatTimelineInteraction
}) => void | Promise<void>

export type ComputerApprovalServiceDependencies = {
  store?: ComputerApprovalStore
  now?: () => string
  generateId?: () => string
  approvalTimeoutMs?: number
  pollIntervalMs?: number
  notifier?: ComputerApprovalNotifier
  publishInteractionEvent?: (sessionId: string, interaction: ChatTimelineInteraction) => void
}

export const buildComputerApprovalInteraction = (
  record: ComputerApprovalRequestRecord,
  status: ChatTimelineInteraction['status'],
): ChatTimelineInteraction => ({
  id: record.interactionId,
  type: 'permission',
  status,
  title: record.title,
  prompt: record.prompt,
  provider: 'wemux-computer',
  toolName: record.tool,
})

const buildInteraction = buildComputerApprovalInteraction

const defaultNotifier: ComputerApprovalNotifier = ({ record, interaction }) => {
  if (!record.sessionId) {
    return
  }
  registerMainChatPendingInteraction({
    sessionId: record.sessionId,
    interaction,
  })
  publishMainChatEvent(record.sessionId, 'interaction', { interaction })
}

const SENSITIVE_SUMMARY_KEY_PATTERN = /(^|[_-])(text|password|passcode|passphrase|token|credential|credentials|authorization|apikey|api_key|cookie)([_-]|$)/i

const sanitizeSummaryValue = (value: unknown, depth: number): unknown => {
  if (depth > 4) return undefined
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeSummaryValue(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const next: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_SUMMARY_KEY_PATTERN.test(key)) {
        next[key] = '[redacted]'
        continue
      }
      const sanitized = sanitizeSummaryValue(entry, depth + 1)
      if (sanitized !== undefined) {
        next[key] = sanitized
      }
    }
    return next
  }
  if (typeof value === 'string') {
    return value.slice(0, 240)
  }
  return value
}

/** Approval summaries must never persist raw typed secrets; upstream args are already redacted, this is defense-in-depth. */
export const sanitizeComputerApprovalArgsSummary = (
  tool: ComputerApprovalRequestRecord['tool'],
  argsSummary: Record<string, unknown>,
): Record<string, unknown> => {
  if (tool === 'computer.type') {
    const length = typeof argsSummary.length === 'number'
      ? argsSummary.length
      : typeof argsSummary.text === 'string'
        ? argsSummary.text.length
        : 0
    return {
      length,
      secret: argsSummary.secret === true,
      submit: argsSummary.submit === true,
    }
  }
  return (sanitizeSummaryValue(argsSummary, 0) ?? {}) as Record<string, unknown>
}

const toPublicRecord = (record: PersistedComputerApprovalRecord): ComputerApprovalRequestRecord => ({
  approvalId: record.approvalId,
  interactionId: record.interactionId,
  computerId: record.computerId,
  ownerUserId: record.ownerUserId,
  botId: record.botId,
  ...(record.sessionId ? { sessionId: record.sessionId } : {}),
  ...(record.workspaceId ? { workspaceId: record.workspaceId } : {}),
  ...(record.workspaceSessionId ? { workspaceSessionId: record.workspaceSessionId } : {}),
  tool: record.tool,
  title: record.title,
  ...(record.prompt ? { prompt: record.prompt } : {}),
  reason: record.reason,
  argsSummary: JSON.parse(JSON.stringify(record.argsSummary ?? {})) as Record<string, unknown>,
  status: record.status,
  ...(record.resolvedBy ? { resolvedBy: record.resolvedBy } : {}),
  ...(record.resolvedAt ? { resolvedAt: record.resolvedAt } : {}),
  updatedAt: record.updatedAt,
  createdAt: record.createdAt,
  expiresAt: record.expiresAt,
})

const decisionForStatus = (
  status: PersistedComputerApprovalRecord['status'],
): ComputerApprovalWaitResult['decision'] => {
  if (status === 'approved') return 'approve'
  if (status === 'rejected') return 'reject'
  if (status === 'expired') return 'timeout'
  return 'cancelled'
}

const decisionForResolvedStatus = (
  status: PersistedComputerApprovalRecord['status'],
): ComputerApprovalResolveDecision | undefined => {
  if (status === 'approved') return 'approve'
  if (status === 'rejected') return 'reject'
  return undefined
}

type LocalWaiter = {
  resolve: (result: ComputerApprovalWaitResult) => void
  fallbackRecord: ComputerApprovalRequestRecord
  poll: ReturnType<typeof setInterval> | null
  polling: boolean
}

export const createComputerApprovalService = (deps: ComputerApprovalServiceDependencies = {}) => {
  const store = deps.store ?? postgresComputerApprovalStore
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const approvalTimeoutMs = deps.approvalTimeoutMs ?? DEFAULT_COMPUTER_APPROVAL_TIMEOUT_MS
  const pollIntervalMs = Math.max(10, deps.pollIntervalMs ?? DEFAULT_COMPUTER_APPROVAL_POLL_INTERVAL_MS)
  const notifier = deps.notifier ?? defaultNotifier
  const publishInteractionEvent = deps.publishInteractionEvent
    ?? ((sessionId: string, interaction: ChatTimelineInteraction) => {
      publishMainChatEvent(sessionId, 'interaction', { interaction })
    })
  const waiters = new Map<string, Set<LocalWaiter>>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const trackedApprovalIds = new Set<string>()
  const publishedInteractions = new Set<string>()

  const clearLocalTimer = (approvalId: string) => {
    const timer = timers.get(approvalId)
    if (timer) {
      clearTimeout(timer)
      timers.delete(approvalId)
    }
  }

  const publishInteractionResolution = (
    record: PersistedComputerApprovalRecord,
    decision: ComputerApprovalResolveDecision,
  ) => {
    if (decision !== 'approve' && decision !== 'reject') return
    if (publishedInteractions.has(record.approvalId)) return
    publishedInteractions.add(record.approvalId)
    if (publishedInteractions.size > 2_000) {
      publishedInteractions.clear()
      publishedInteractions.add(record.approvalId)
    }
    const status = decision === 'approve' ? 'answered' : 'cancelled'
    const publicRecord = toPublicRecord(record)
    const updated = updateMainChatInteractionStatus({
      sessionId: publicRecord.sessionId ?? '',
      interactionId: publicRecord.interactionId,
      status,
    })
    if (publicRecord.sessionId) {
      publishInteractionEvent(publicRecord.sessionId, updated ?? buildInteraction(publicRecord, status))
    }
  }

  const finalizeRecord = (
    record: PersistedComputerApprovalRecord,
    options: { publish: boolean; wakeWaiters: boolean },
  ) => {
    clearLocalTimer(record.approvalId)
    trackedApprovalIds.delete(record.approvalId)
    const decision = decisionForStatus(record.status)
    if (options.publish && (record.status === 'approved' || record.status === 'rejected')) {
      publishInteractionResolution(record, decision as ComputerApprovalResolveDecision)
    }
    if (!options.wakeWaiters) return
    const set = waiters.get(record.approvalId)
    if (!set || set.size === 0) return
    waiters.delete(record.approvalId)
    const publicRecord = toPublicRecord(record)
    for (const waiter of set) {
      if (waiter.poll) {
        clearInterval(waiter.poll)
        waiter.poll = null
      }
      waiter.resolve({ decision, record: publicRecord })
    }
  }

  const expireOverdue = async () => {
    const expired = await store.expireOverduePending(now())
    for (const record of expired) {
      finalizeRecord(record, { publish: false, wakeWaiters: true })
    }
    return expired
  }

  const handleLocalTimeout = async (approvalId: string) => {
    try {
      const updated = await store.transitionPendingApproval({
        approvalId,
        to: 'expired',
        resolvedBy: 'system',
        resolvedAt: now(),
      })
      if (updated) {
        finalizeRecord(updated, { publish: false, wakeWaiters: true })
        return
      }
      const latest = await store.getApproval(approvalId)
      if (!latest) return
      const hasWaiters = (waiters.get(approvalId)?.size ?? 0) > 0
      finalizeRecord(latest, {
        publish: hasWaiters && (latest.status === 'approved' || latest.status === 'rejected'),
        wakeWaiters: true,
      })
    } catch (error) {
      console.error('[computer-approval] timeout transition failed', error instanceof Error ? error.message : String(error))
    }
  }

  const waitForApproval = async (approvalId: string): Promise<ComputerApprovalWaitResult | null> => {
    const existing = await store.getApproval(approvalId)
    if (!existing) return null
    if (existing.status !== 'pending') {
      const hasWaiters = (waiters.get(approvalId)?.size ?? 0) > 0
      finalizeRecord(existing, {
        publish: hasWaiters && (existing.status === 'approved' || existing.status === 'rejected'),
        wakeWaiters: true,
      })
      return { decision: decisionForStatus(existing.status), record: toPublicRecord(existing) }
    }
    const fallbackRecord = toPublicRecord(existing)
    return new Promise<ComputerApprovalWaitResult>((resolve) => {
      const waiter: LocalWaiter = {
        resolve,
        fallbackRecord,
        poll: null,
        polling: false,
      }
      let set = waiters.get(approvalId)
      if (!set) {
        set = new Set()
        waiters.set(approvalId, set)
      }
      set.add(waiter)
      // A local waiter must keep the process alive until its timer/poll settles it.
      timers.get(approvalId)?.ref?.()

      const pollOnce = async () => {
        if (waiter.polling) return
        waiter.polling = true
        try {
          await expireOverdue()
          const latest = await store.getApproval(approvalId)
          if (!latest) {
            const missing: PersistedComputerApprovalRecord = {
              ...existing,
              status: 'canceled',
              updatedAt: now(),
            }
            finalizeRecord(missing, { publish: false, wakeWaiters: true })
            return
          }
          if (latest.status !== 'pending') {
            const hasWaiters = (waiters.get(approvalId)?.size ?? 0) > 0
            finalizeRecord(latest, {
              publish: hasWaiters && (latest.status === 'approved' || latest.status === 'rejected'),
              wakeWaiters: true,
            })
          }
        } catch (error) {
          console.error('[computer-approval] waiter poll failed', error instanceof Error ? error.message : String(error))
        } finally {
          waiter.polling = false
        }
      }

      waiter.poll = setInterval(() => {
        void pollOnce()
      }, pollIntervalMs)
      void pollOnce()
    })
  }

  const service = {
    async hasPendingApprovalForBot(botId: string): Promise<boolean> {
      await expireOverdue()
      return store.hasPendingApprovalForBot(botId)
    },

    async getApproval(approvalId: string): Promise<ComputerApprovalRequestRecord | null> {
      await expireOverdue()
      const record = await store.getApproval(approvalId)
      return record ? toPublicRecord(record) : null
    },

    async listPendingForBotOwner(ownerUserId: string, botId: string): Promise<ComputerPendingApprovalListResponse> {
      await expireOverdue()
      const records = await store.listPendingApprovals({ ownerUserId, botId })
      return { approvals: records.map(toPublicRecord) }
    },

    async listApprovalsForBotOwner(ownerUserId: string, botId: string, limit?: number): Promise<ComputerApprovalRequestRecord[]> {
      await expireOverdue()
      const records = await store.listApprovalsForBotOwner(ownerUserId, botId, limit)
      return records.map(toPublicRecord)
    },

    async listPendingForComputer(computerId: string): Promise<ComputerPendingApprovalListResponse> {
      await expireOverdue()
      const records = await store.listPendingApprovals({ computerId })
      return { approvals: records.map(toPublicRecord) }
    },

    async createApproval(input: {
      computerId: string
      ownerUserId: string
      botId: string
      sessionId?: string
      workspaceId?: string
      workspaceSessionId?: string
      promptRequestId?: string
      tool: ComputerApprovalRequestRecord['tool']
      title: string
      prompt?: string
      reason: string
      argsSummary: Record<string, unknown>
      timeoutMs?: number
    }): Promise<
      | { ok: true; record: ComputerApprovalRequestRecord; wait: () => Promise<ComputerApprovalWaitResult> }
      | { ok: false; code: 'rate_limited'; message: string; retryAfterMs: number }
    > {
      const createdAt = now()
      const timeoutMs = Math.max(100, Math.min(approvalTimeoutMs, input.timeoutMs ?? approvalTimeoutMs))
      const expiresAt = new Date(Date.parse(createdAt) + timeoutMs).toISOString()
      const approvalId = generateId()
      const interactionId = `computer-approval:${generateId()}`
      await expireOverdue()
      const created = await store.createPendingApproval({
        approvalId,
        interactionId,
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        computerId: input.computerId,
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        promptRequestId: input.promptRequestId,
        tool: input.tool,
        title: input.title,
        prompt: input.prompt,
        reason: input.reason,
        argsSummary: sanitizeComputerApprovalArgsSummary(input.tool, input.argsSummary),
        expiresAt,
        createdAt,
        updatedAt: createdAt,
        metadata: {
          ...(input.promptRequestId ? { promptRequestId: input.promptRequestId } : {}),
        },
      })
      if (!created.ok) {
        return {
          ok: false,
          code: 'rate_limited',
          message: '当前 BOT 已有待确认的电脑操作审批。',
          retryAfterMs: 1_000,
        }
      }
      trackedApprovalIds.add(approvalId)
      const record = toPublicRecord(created.record)
      const timer = setTimeout(() => {
        void handleLocalTimeout(approvalId)
      }, timeoutMs)
      timer.unref?.()
      timers.set(approvalId, timer)
      const interaction = buildInteraction(record, 'pending')
      try {
        await notifier({ record, interaction })
      } catch (error) {
        console.error('[computer-approval] notifier failed', error instanceof Error ? error.message : String(error))
      }
      // 手机端后台推送：不带 tool/prompt/argsSummary，仅跳转电脑审批页查看详情。
      notifyMobilePushEvent({
        eventType: 'approval.pending',
        userId: input.ownerUserId,
        computerId: input.computerId,
        approvalId,
      })
      return {
        ok: true,
        record,
        wait: async () => {
          const result = await waitForApproval(approvalId)
          return result ?? { decision: 'cancelled' as const, record }
        },
      }
    },

    waitForApproval,

    async resolveApproval(input: {
      approvalId?: string
      interactionId?: string
      decision: ComputerApprovalResolveDecision
      userId?: string
      botId?: string
    }): Promise<ComputerApprovalResolveResult> {
      let record = input.approvalId
        ? await store.getApproval(input.approvalId)
        : input.interactionId
          ? await store.getApprovalByInteractionId(input.interactionId)
          : null
      if (!record) {
        return { ok: false, reason: 'not_found' }
      }
      if (input.userId && input.userId !== record.ownerUserId) {
        return { ok: false, reason: 'forbidden' }
      }
      if (input.botId && input.botId !== record.botId) {
        return { ok: false, reason: 'forbidden' }
      }
      await expireOverdue()
      if (record.status === 'pending') {
        record = (await store.getApproval(record.approvalId)) ?? record
      }
      if (record.status !== 'pending') {
        const hasWaiters = (waiters.get(record.approvalId)?.size ?? 0) > 0
        finalizeRecord(record, {
          publish: hasWaiters && (record.status === 'approved' || record.status === 'rejected'),
          wakeWaiters: true,
        })
        const existingDecision = decisionForResolvedStatus(record.status)
        if (existingDecision && existingDecision === input.decision) {
          return { ok: true, record: toPublicRecord(record), decision: input.decision, idempotent: true }
        }
        return {
          ok: false,
          reason: record.status === 'expired' ? 'expired' : 'already_resolved',
          record: toPublicRecord(record),
          ...(existingDecision ? { existingDecision } : {}),
        }
      }
      const resolvedAt = now()
      const updated = await store.transitionPendingApproval({
        approvalId: record.approvalId,
        to: input.decision === 'approve' ? 'approved' : 'rejected',
        resolvedAt,
        ...(input.userId ? { resolvedBy: input.userId, expectedOwnerUserId: input.userId } : {}),
        ...(input.botId ? { expectedBotId: input.botId } : {}),
        result: { decision: input.decision },
      })
      if (!updated) {
        const latest = await store.getApproval(record.approvalId)
        if (!latest) return { ok: false, reason: 'not_found' }
        if (input.userId && latest.ownerUserId !== input.userId) return { ok: false, reason: 'forbidden' }
        if (input.botId && latest.botId !== input.botId) return { ok: false, reason: 'forbidden' }
        const hasWaiters = (waiters.get(latest.approvalId)?.size ?? 0) > 0
        finalizeRecord(latest, {
          publish: hasWaiters && (latest.status === 'approved' || latest.status === 'rejected'),
          wakeWaiters: true,
        })
        const existingDecision = decisionForResolvedStatus(latest.status)
        if (existingDecision && existingDecision === input.decision) {
          return { ok: true, record: toPublicRecord(latest), decision: input.decision, idempotent: true }
        }
        return {
          ok: false,
          reason: latest.status === 'expired' ? 'expired' : 'already_resolved',
          record: toPublicRecord(latest),
          ...(existingDecision ? { existingDecision } : {}),
        }
      }
      finalizeRecord(updated, { publish: true, wakeWaiters: true })
      return { ok: true, record: toPublicRecord(updated), decision: input.decision }
    },

    async cancelApproval(approvalId: string, reason: 'cancelled' = 'cancelled') {
      const updated = await store.transitionPendingApproval({
        approvalId,
        to: 'canceled',
        resolvedAt: now(),
        resolvedBy: 'system',
        metadata: { cancelReason: reason },
      })
      if (!updated) return null
      finalizeRecord(updated, { publish: false, wakeWaiters: true })
      return { decision: 'cancelled' as const, record: toPublicRecord(updated) }
    },

    async cancelPendingForBot(botId: string) {
      const cancelled = await store.cancelPendingApprovals({
        botId,
        resolvedAt: now(),
        resolvedBy: 'system',
        metadata: { cancelReason: 'cancelled' },
      })
      for (const record of cancelled) {
        finalizeRecord(record, { publish: false, wakeWaiters: true })
      }
      return cancelled.map(toPublicRecord)
    },

    async cancelAllForComputer(computerId: string) {
      const cancelled = await store.cancelPendingApprovals({
        computerId,
        resolvedAt: now(),
        resolvedBy: 'system',
        metadata: { cancelReason: 'cancelled' },
      })
      for (const record of cancelled) {
        finalizeRecord(record, { publish: false, wakeWaiters: true })
      }
    },

    async cancelAllForSession(sessionId: string) {
      const cancelled = await store.cancelPendingApprovals({
        sessionId,
        resolvedAt: now(),
        resolvedBy: 'system',
        metadata: { cancelReason: 'cancelled' },
      })
      for (const record of cancelled) {
        finalizeRecord(record, { publish: false, wakeWaiters: true })
      }
    },

    async clearForTests() {
      for (const [approvalId, timer] of timers.entries()) {
        clearTimeout(timer)
        timers.delete(approvalId)
      }
      for (const [approvalId, set] of waiters.entries()) {
        for (const waiter of set) {
          if (waiter.poll) {
            clearInterval(waiter.poll)
            waiter.poll = null
          }
          waiter.resolve({ decision: 'cancelled', record: waiter.fallbackRecord })
        }
        waiters.delete(approvalId)
      }
      for (const approvalId of trackedApprovalIds) {
        await store.transitionPendingApproval({
          approvalId,
          to: 'canceled',
          resolvedAt: now(),
          resolvedBy: 'system',
        }).catch(() => undefined)
      }
      trackedApprovalIds.clear()
      publishedInteractions.clear()
    },

    async getPendingCount() {
      await expireOverdue()
      const records = await store.listPendingApprovals()
      return records.length
    },
  }

  return service
}

export type ComputerApprovalService = ReturnType<typeof createComputerApprovalService>

export const computerApprovalService = createComputerApprovalService()
