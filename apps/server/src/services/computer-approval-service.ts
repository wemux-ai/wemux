// [INPUT]: Computer tool approval requests, owner decisions, expiry timers, and optional timeline interaction hooks.
// [OUTPUT]: Pending approval registry with per-BOT dedupe, wait/resolve/timeout semantics, and owner-scoped listing.
// [POS]: Server-side approval boundary for risky Computer tool actions; reuses existing interaction decision routes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerApprovalRequestRecord,
  ComputerApprovalResolveDecision,
  ComputerPendingApprovalListResponse,
} from '@shared/types'
import type { ChatTimelineInteraction } from '@shared/timeline'
import { publishMainChatEvent } from './main-chat-ws-service'
import { registerMainChatPendingInteraction, updateMainChatInteractionStatus } from './main-chat-interaction-registry'

export const DEFAULT_COMPUTER_APPROVAL_TIMEOUT_MS = 120_000
export const MAX_PENDING_COMPUTER_APPROVALS_PER_BOT = 1

export type ComputerApprovalWaitResult = {
  decision: ComputerApprovalResolveDecision | 'timeout' | 'cancelled'
  record: ComputerApprovalRequestRecord
}

type PendingApproval = {
  record: ComputerApprovalRequestRecord
  resolveWaiters: Array<(result: ComputerApprovalWaitResult) => void>
  timer: ReturnType<typeof setTimeout> | null
  settled: boolean
}

export type ComputerApprovalNotifier = (input: {
  record: ComputerApprovalRequestRecord
  interaction: ChatTimelineInteraction
}) => void | Promise<void>

export type ComputerApprovalServiceDependencies = {
  now?: () => string
  generateId?: () => string
  approvalTimeoutMs?: number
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

export const createComputerApprovalService = (deps: ComputerApprovalServiceDependencies = {}) => {
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const approvalTimeoutMs = deps.approvalTimeoutMs ?? DEFAULT_COMPUTER_APPROVAL_TIMEOUT_MS
  const notifier = deps.notifier ?? defaultNotifier
  const publishInteractionEvent = deps.publishInteractionEvent
    ?? ((sessionId: string, interaction: ChatTimelineInteraction) => {
      publishMainChatEvent(sessionId, 'interaction', { interaction })
    })
  const pending = new Map<string, PendingApproval>()
  const byInteractionId = new Map<string, string>()

  const settle = (approvalId: string, decision: ComputerApprovalResolveDecision | 'timeout' | 'cancelled') => {
    const entry = pending.get(approvalId)
    if (!entry || entry.settled) {
      return null
    }
    entry.settled = true
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    pending.delete(approvalId)
    byInteractionId.delete(entry.record.interactionId)
    const waiters = entry.resolveWaiters.splice(0, entry.resolveWaiters.length)
    for (const waiter of waiters) {
      waiter({ decision, record: entry.record })
    }
    if (decision === 'approve' || decision === 'reject') {
      const status = decision === 'approve' ? 'answered' : 'cancelled'
      const updated = updateMainChatInteractionStatus({
        sessionId: entry.record.sessionId ?? '',
        interactionId: entry.record.interactionId,
        status,
      })
      if (entry.record.sessionId) {
        publishInteractionEvent(entry.record.sessionId, updated ?? buildInteraction(entry.record, status))
      }
    }
    return { decision, record: entry.record }
  }

  const service = {
    hasPendingApprovalForBot(botId: string) {
      for (const entry of pending.values()) {
        if (entry.record.botId === botId) {
          return true
        }
      }
      return false
    },

    listPendingForBotOwner(ownerUserId: string, botId: string): ComputerPendingApprovalListResponse {
      return {
        approvals: [...pending.values()]
          .map((entry) => entry.record)
          .filter((record) => record.ownerUserId === ownerUserId && record.botId === botId)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
      }
    },

    listPendingForComputer(computerId: string): ComputerPendingApprovalListResponse {
      return {
        approvals: [...pending.values()]
          .map((entry) => entry.record)
          .filter((record) => record.computerId === computerId)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
      }
    },

    async createApproval(input: {
      computerId: string
      ownerUserId: string
      botId: string
      sessionId?: string
      workspaceId?: string
      workspaceSessionId?: string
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
      if (MAX_PENDING_COMPUTER_APPROVALS_PER_BOT > 0 && service.hasPendingApprovalForBot(input.botId)) {
        return {
          ok: false,
          code: 'rate_limited',
          message: '当前 BOT 已有待确认的电脑操作审批。',
          retryAfterMs: 1_000,
        }
      }
      const createdAt = now()
      const timeoutMs = Math.max(100, Math.min(approvalTimeoutMs, input.timeoutMs ?? approvalTimeoutMs))
      const record: ComputerApprovalRequestRecord = {
        approvalId: generateId(),
        interactionId: `computer-approval:${generateId()}`,
        computerId: input.computerId,
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        tool: input.tool,
        title: input.title,
        prompt: input.prompt,
        reason: input.reason,
        argsSummary: input.argsSummary,
        createdAt,
        expiresAt: new Date(Date.parse(createdAt) + timeoutMs).toISOString(),
      }
      const entry: PendingApproval = {
        record,
        resolveWaiters: [],
        timer: null,
        settled: false,
      }
      entry.timer = setTimeout(() => {
        settle(record.approvalId, 'timeout')
      }, timeoutMs)
      entry.timer.unref?.()
      pending.set(record.approvalId, entry)
      byInteractionId.set(record.interactionId, record.approvalId)
      const interaction = buildInteraction(record, 'pending')
      try {
        await notifier({ record, interaction })
      } catch (error) {
        console.error('[computer-approval] notifier failed', error instanceof Error ? error.message : String(error))
      }
      return {
        ok: true,
        record,
        wait: () => new Promise<ComputerApprovalWaitResult>((resolve) => {
          if (entry.settled) {
            resolve({ decision: 'cancelled', record })
            return
          }
          entry.resolveWaiters.push(resolve)
        }),
      }
    },

    resolveApproval(input: {
      approvalId?: string
      interactionId?: string
      decision: ComputerApprovalResolveDecision
      userId?: string
    }): { ok: true; record: ComputerApprovalRequestRecord; decision: ComputerApprovalResolveDecision } | { ok: false; reason: 'not_found' | 'forbidden' } {
      const approvalId = input.approvalId
        ?? (input.interactionId ? byInteractionId.get(input.interactionId) : undefined)
      if (!approvalId) {
        return { ok: false, reason: 'not_found' }
      }
      const entry = pending.get(approvalId)
      if (!entry) {
        return { ok: false, reason: 'not_found' }
      }
      if (input.userId && input.userId !== entry.record.ownerUserId) {
        return { ok: false, reason: 'forbidden' }
      }
      const settled = settle(approvalId, input.decision)
      if (!settled) {
        return { ok: false, reason: 'not_found' }
      }
      return { ok: true, record: settled.record, decision: input.decision }
    },

    cancelApproval(approvalId: string, reason: 'cancelled' = 'cancelled') {
      return settle(approvalId, reason)
    },

    cancelPendingForBot(botId: string) {
      const cancelled: ComputerApprovalRequestRecord[] = []
      for (const [approvalId, entry] of [...pending.entries()]) {
        if (entry.record.botId === botId) {
          const result = settle(approvalId, 'cancelled')
          if (result) {
            cancelled.push(result.record)
          }
        }
      }
      return cancelled
    },

    cancelAllForComputer(computerId: string) {
      for (const [approvalId, entry] of [...pending.entries()]) {
        if (entry.record.computerId === computerId) {
          settle(approvalId, 'cancelled')
        }
      }
    },

    cancelAllForSession(sessionId: string) {
      for (const [approvalId, entry] of [...pending.entries()]) {
        if (entry.record.sessionId === sessionId) {
          settle(approvalId, 'cancelled')
        }
      }
    },

    clearForTests() {
      for (const approvalId of [...pending.keys()]) {
        settle(approvalId, 'cancelled')
      }
      pending.clear()
      byInteractionId.clear()
    },

    getPendingCount() {
      return pending.size
    },
  }

  return service
}

export type ComputerApprovalService = ReturnType<typeof createComputerApprovalService>

export const computerApprovalService = createComputerApprovalService()
