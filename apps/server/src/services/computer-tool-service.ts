// [INPUT]: MCP/BOT Computer tool calls, binding/lease/approval services, executor transport (including read-only active-window preflight), and user feature flags.
// [OUTPUT]: Policy/rate-limit/approval-gated Computer tool execution with lease fencing, active-window risk checks, post-approval revalidation (same binding/computer, fresh permissions/target), redacted events/audit, and structured errors.
// [POS]: Server-authoritative orchestration for Agent Computer tools (P2); never executes OS actions in the control plane.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import { getEnv } from '@shared/env'
import type {
  ComputerActionEvent,
  ComputerActionEventType,
  ComputerApprovalRequestRecord,
  ComputerTargetWindowPolicy,
  ComputerToolCallContext,
  ComputerToolError,
  ComputerToolErrorCode,
  ComputerToolName,
  ComputerToolResult,
  ComputerWindowInfo,
  ControlPlaneToExecutorMessage,
  ExecutorComputerContext,
  LeaseHolderDto,
  LeaseStateDto,
} from '@shared/types'
import {
  COMPUTER_INPUT_TOOLS,
  COMPUTER_LEASE_EXEMPT_TOOLS,
  COMPUTER_RATE_LIMITS,
  buildComputerTypeEventData,
  classifyComputerToolRisk,
  getAllowedComputerToolTimeoutMs,
  normalizeComputerPermissions,
  redactComputerToolArgs,
} from '@shared/computer-policy'
import { dispatchExecutorTaskMessage } from '../control-plane/executor-task-message'
import { executorWsService } from '../control-plane/executor-ws-service'
import { executorRegistry } from '../control-plane/executor-registry'
import {
  postgresComputerStore,
  type ComputerAuditDraft,
  type ComputerStore,
} from '../storage/postgres/computer-store'
import {
  computerBindingService,
  createComputerBindingService,
  type ComputerBindingService,
  type ComputerBindingServiceDependencies,
} from './computer-binding-service'
import {
  computerApprovalService,
  type ComputerApprovalService,
} from './computer-approval-service'
import {
  computerControlLeaseService,
  type ComputerControlLeaseService,
} from './computer-control-lease-service'
import {
  computerEventService,
  type ComputerEventService,
} from './computer-event-service'
import { resolveUserFeatureFlags } from './user-experimental-settings-service'
import { parseComputerToolArguments } from './computer-tool-args'

import {
  MAX_COMPUTER_SCREENSHOT_BASE64_BYTES,
  buildApprovalCopy,
  defaultComputerToolExecutorAdapter,
  defaultComputerToolFeatureGate,
  isHostComputerEnvEnabled,
  mapHolder,
  mapLeaseStateToExecutorMessage,
  toolError,
  type ComputerToolExecutorAdapter,
  type ComputerToolFeatureGate,
} from './computer-tool-service-support'
export {
  MAX_COMPUTER_SCREENSHOT_BASE64_BYTES,
  isHostComputerEnvEnabled,
  type ComputerFeatureGateResult,
  type ComputerToolExecutorAdapter,
  type ComputerToolFeatureGate,
  defaultComputerToolFeatureGate,
} from './computer-tool-service-support'

export type ComputerToolServiceDependencies = {
  store?: ComputerStore
  bindings?: ComputerBindingService
  bindingDeps?: ComputerBindingServiceDependencies
  leases?: ComputerControlLeaseService
  approvals?: ComputerApprovalService
  events?: ComputerEventService
  executors?: ComputerToolExecutorAdapter
  featureGate?: ComputerToolFeatureGate
  now?: () => string
  generateId?: () => string
  sleep?: (ms: number) => Promise<void>
  agentNameResolver?: (agentId: string) => string | undefined
}

export type ComputerToolCallInput = {
  ownerUserId: string
  botId: string
  tool: ComputerToolName
  args: Record<string, unknown>
  workspaceId?: string
  workspaceSessionId?: string
  promptRequestId?: string
  sessionId?: string
  /** Executor authenticated by /mcp/executor; for computer tools it must equal the bound Computer id. */
  executorId?: string
}

export type ComputerToolCallOutput =
  | {
      ok: true
      tool: ComputerToolName
      actionId: string
      result: ComputerToolResult
      events?: ComputerActionEvent[]
    }
  | {
      ok: false
      tool: ComputerToolName
      actionId: string
      error: ComputerToolError
      events?: ComputerActionEvent[]
    }

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const sameApprovedWindow = (expected: ComputerWindowInfo, actual: ComputerWindowInfo) => (
  expected.windowId === actual.windowId
  && expected.appName.trim() === actual.appName.trim()
  && (expected.bundleId?.trim() ?? '') === (actual.bundleId?.trim() ?? '')
  && expected.title.trim() === actual.title.trim()
)

type RateLimitBucket = {
  timestamps: number[]
}

export const createComputerToolService = (deps: ComputerToolServiceDependencies = {}) => {
  const store = deps.store ?? postgresComputerStore
  const effectiveBindings = deps.bindings ?? (
    deps.store || deps.bindingDeps || deps.executors
      ? createComputerBindingService({
          ...deps.bindingDeps,
          store,
          ...(deps.executors
            ? {
                executors: {
                  getExecutor: deps.executors.getExecutor,
                  isOnline: deps.executors.isOnline,
                },
              }
            : {}),
          ...(deps.now ? { now: deps.now } : {}),
          ...(deps.generateId ? { generateId: deps.generateId } : {}),
        })
      : computerBindingService
  )
  const leases = deps.leases ?? computerControlLeaseService
  const approvals = deps.approvals ?? computerApprovalService
  const events = deps.events ?? computerEventService
  const executors = deps.executors ?? defaultComputerToolExecutorAdapter
  const featureGate = deps.featureGate ?? defaultComputerToolFeatureGate
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const sleep = deps.sleep ?? defaultSleep
  const agentName = deps.agentNameResolver

  const rateBuckets = new Map<string, RateLimitBucket>()
  const yieldedKeys = new Set<string>()
  const activePromptKeyByBot = new Map<string, string>()
  let leaseListenerAttached = false

  const promptKeyFor = (input: { promptRequestId?: string; workspaceSessionId?: string }) => (
    input.promptRequestId?.trim() || input.workspaceSessionId?.trim() || 'default'
  )
  const yieldKey = (botId: string, promptKey: string) => `${botId}:${promptKey}`

  const auditDraft = (input: {
    computerId: string
    actorType: ComputerAuditDraft['actorType']
    actorId?: string
    eventType: string
    leaseId?: string
    metadata?: Record<string, unknown>
  }): ComputerAuditDraft => ({
    id: generateId(),
    computerId: input.computerId,
    actorType: input.actorType,
    actorId: input.actorId,
    leaseId: input.leaseId,
    eventType: input.eventType,
    metadata: input.metadata,
    createdAt: now(),
  })

  const appendAudit = async (draft: ComputerAuditDraft) => {
    try {
      await store.appendAuditLog(draft)
    } catch (error) {
      console.error('[computer-tool] audit write failed', error instanceof Error ? error.message : String(error))
    }
  }

  const checkRateLimit = (
    botId: string,
    computerId: string,
    tool: ComputerToolName,
    permissions: { maxInputActionsPerMinute?: number },
    atMs: number,
  ): { ok: true } | { ok: false; retryAfterMs: number } => {
    const budget = (() => {
      if (tool === 'computer.screenshot') {
        return [
          { key: 'screenshot-sec', windowMs: 1_000, limit: COMPUTER_RATE_LIMITS.screenshotPerSecond },
          { key: 'screenshot-min', windowMs: 60_000, limit: COMPUTER_RATE_LIMITS.screenshotPerMinute },
        ]
      }
      if (tool === 'computer.launch_app') {
        return [{ key: 'launch-min', windowMs: 60_000, limit: COMPUTER_RATE_LIMITS.launchPerMinute }]
      }
      if (tool === 'computer.request_control' || tool === 'computer.release_control') {
        return [{ key: 'request-control-min', windowMs: 60_000, limit: COMPUTER_RATE_LIMITS.requestControlPerMinute }]
      }
      if (COMPUTER_INPUT_TOOLS.has(tool)) {
        return [
          { key: 'input-sec', windowMs: 1_000, limit: COMPUTER_RATE_LIMITS.inputPerSecond },
          {
            key: 'input-min',
            windowMs: 60_000,
            limit: permissions.maxInputActionsPerMinute ?? COMPUTER_RATE_LIMITS.inputPerMinute,
          },
        ]
      }
      return []
    })()

    for (const rule of budget) {
      const bucketKey = `${computerId}:${botId}:${rule.key}`
      const bucket = rateBuckets.get(bucketKey) ?? { timestamps: [] }
      bucket.timestamps = bucket.timestamps.filter((ts) => atMs - ts < rule.windowMs)
      if (bucket.timestamps.length >= rule.limit) {
        const oldest = bucket.timestamps[0] ?? atMs
        const retryAfterMs = Math.max(100, rule.windowMs - (atMs - oldest))
        rateBuckets.set(bucketKey, bucket)
        return { ok: false, retryAfterMs }
      }
      bucket.timestamps.push(atMs)
      rateBuckets.set(bucketKey, bucket)
    }
    return { ok: true }
  }

  const publishEvent = (
    input: {
      computerId: string
      type: ComputerActionEventType
      actor: ComputerActionEvent['actor']
      workspaceId?: string
      workspaceSessionId?: string
      requestId?: string
      actionId?: string
      displayId?: string
      data?: Record<string, unknown>
    },
  ) => events.publishActionEvent({
    computerId: input.computerId,
    type: input.type,
    actor: input.actor,
    workspaceId: input.workspaceId,
    workspaceSessionId: input.workspaceSessionId,
    requestId: input.requestId,
    actionId: input.actionId,
    displayId: input.displayId,
    data: input.data,
    at: now(),
  })

  const publishWorkerEvents = (
    computerId: string,
    workerEvents: ComputerActionEvent[] | undefined,
    fallbackActor: ComputerActionEvent['actor'],
    context: { requestId?: string; actionId?: string; workspaceId?: string; workspaceSessionId?: string },
  ) => {
    for (const event of workerEvents ?? []) {
      events.publishActionEvent({
        ...event,
        computerId: event.computerId || computerId,
        actor: event.actor ?? fallbackActor,
        requestId: event.requestId ?? context.requestId,
        actionId: event.actionId ?? context.actionId,
        workspaceId: event.workspaceId ?? context.workspaceId,
        workspaceSessionId: event.workspaceSessionId ?? context.workspaceSessionId,
      })
    }
  }

  const botActor = (botId: string): ComputerActionEvent['actor'] => ({
    actorType: 'bot',
    id: botId,
    name: agentName?.(botId),
  })

  const attachLeaseListener = () => {
    if (leaseListenerAttached) {
      return
    }
    leaseListenerAttached = true
    leases.subscribe(async (event) => {
      if (event.type === 'lease_state') {
        events.publishLeaseState(event.computerId, event.lease, event.reason)
        executors.sendLeaseState(
          event.computerId,
          mapLeaseStateToExecutorMessage(event.computerId, event.lease, event.reason),
        )
        return
      }
      if (event.type === 'control_lost') {
        executors.sendLeaseState(event.computerId, {
          type: 'executor.host-control.lease.state',
          computerId: event.computerId,
          surface: 'pointer',
          status: 'yielded',
          leaseId: event.leaseId,
          generation: event.epoch,
          epoch: event.epoch,
          reason: event.reason,
          ...(event.newHolder
            ? {
                holder: {
                  actorType: event.newHolder.kind === 'human' ? 'human' : 'bot',
                  actorId: event.newHolder.id,
                  ...(event.newHolder.name ? { actorName: event.newHolder.name } : {}),
                },
              }
            : {}),
          at: now(),
        })
        if (event.holderKind === 'agent' && event.holderAgentId) {
          const promptKey = activePromptKeyByBot.get(event.holderAgentId) ?? 'default'
          yieldedKeys.add(yieldKey(event.holderAgentId, promptKey))
          await approvals.cancelPendingForBot(event.holderAgentId)
          publishEvent({
            computerId: event.computerId,
            type: 'control_lost',
            actor: { ...botActor(event.holderAgentId) },
            data: {
              reason: event.reason,
              newHolder: event.newHolder ? mapHolder(event.newHolder) : undefined,
            },
          })
        }
      }
    })
  }

  const service = {
    attachLeaseListener,

    clearForTests() {
      rateBuckets.clear()
      yieldedKeys.clear()
      activePromptKeyByBot.clear()
    },

    isBotYielded(botId: string, promptRequestId?: string, workspaceSessionId?: string) {
      const key = promptKeyFor({ promptRequestId, workspaceSessionId })
      return yieldedKeys.has(yieldKey(botId, key))
    },

    async handleToolCall(input: ComputerToolCallInput): Promise<ComputerToolCallOutput> {
      attachLeaseListener()
      const tool = input.tool
      const actionId = generateId()
      const startedAt = Date.now()
      let leaseId: string | undefined
      let leaseEpoch: number | undefined
      let computerIdForAudit: string | undefined
      let auditContext: {
        argsSummary: Record<string, unknown>
        leaseId?: string
        leaseEpoch?: number
        context?: ExecutorComputerContext
        approvalId?: string
      } = { argsSummary: {} }

      const finishFailure = async (
        error: ComputerToolError,
        extra?: { actor?: ComputerActionEvent['actor']; computerId?: string; approvalId?: string },
      ): Promise<ComputerToolCallOutput> => {
        const computerId = computerIdForAudit ?? extra?.computerId
        if (computerId) {
          await appendAudit(auditDraft({
            computerId,
            actorType: 'agent',
            actorId: input.botId,
            eventType: 'computer.action',
            leaseId: leaseId ?? auditContext.leaseId,
            metadata: {
              actionId,
              tool,
              argsSummary: auditContext.argsSummary,
              outcome: 'error',
              errorCode: error.code,
              durationMs: Date.now() - startedAt,
              workspaceId: input.workspaceId,
              workspaceSessionId: input.workspaceSessionId,
              promptRequestId: input.promptRequestId,
              ...(extra?.approvalId ?? auditContext.approvalId ? { approvalId: extra?.approvalId ?? auditContext.approvalId } : {}),
            },
          }))
          publishEvent({
            computerId,
            type: 'action_end',
            actor: extra?.actor ?? botActor(input.botId),
            workspaceId: input.workspaceId,
            workspaceSessionId: input.workspaceSessionId,
            actionId,
            requestId: input.promptRequestId,
            data: { tool, outcome: 'error', errorCode: error.code },
          })
        }
        return { ok: false, tool, actionId, error }
      }

      const parsed = parseComputerToolArguments(tool, input.args)
      if (!parsed.ok) {
        return finishFailure(parsed.error)
      }
      const args = parsed.args
      auditContext.argsSummary = redactComputerToolArgs(tool, args)

      if (input.botId !== input.botId?.trim() || !input.botId?.trim() || !input.ownerUserId?.trim()) {
        return finishFailure(toolError('invalid_arguments', '缺少 BOT 或账号身份。'))
      }

      let resolved = await effectiveBindings.resolveBotComputerContext({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        promptRequestId: input.promptRequestId,
      })
      if (!resolved.ok) {
        const code: ComputerToolErrorCode = resolved.code === 'computer_offline'
          ? 'computer_offline'
          : resolved.code === 'computer_owner_mismatch' || resolved.code === 'bot_not_found'
            ? 'computer_owner_mismatch'
            : resolved.code === 'computer_not_approved' || resolved.code === 'agent_control_disabled'
              ? 'permission_denied'
              : 'computer_not_bound'
        return finishFailure(toolError(code, resolved.message, {
          retryable: code === 'computer_offline',
        }))
      }

      const computerId = resolved.computer.id
      const initialBindingId = resolved.binding.id
      computerIdForAudit = computerId
      auditContext.context = resolved.context
      if (input.executorId && input.executorId !== computerId) {
        return finishFailure(toolError('computer_owner_mismatch', '当前 executor 不是该 BOT 绑定的电脑。'))
      }
      const executor = resolved.executor
      const gate = featureGate(input.ownerUserId, {
        executorId: computerId,
        executorCapabilities: executor?.capabilities,
        computer: { hostCapabilities: resolved.computer.hostCapabilities },
      })
      if (!gate.enabled) {
        return finishFailure(toolError('feature_disabled', gate.reason || '电脑工具未开启。'))
      }

      const promptKey = promptKeyFor(input)
      activePromptKeyByBot.set(input.botId, promptKey)

      let permissions = normalizeComputerPermissions(resolved.binding.permissions)
      let activeWindow: ComputerWindowInfo | null = null
      const windowTargetedTool = tool === 'computer.act_window' || tool === 'computer.read_window'
      const fetchTargetWindow = async (): Promise<
        | { ok: true; window: ComputerWindowInfo }
        | { ok: false; error: ComputerToolError }
      > => {
        // Window-targeted read/input: classify and gate the target window's app, never the frontmost app.
        // If the live window cannot be confirmed, fail closed before any tool runs.
        const targetWindowId = typeof args.windowId === 'string' ? args.windowId : ''
        if (typeof executors.listWindows !== 'function') {
          return {
            ok: false,
            error: toolError('action_failed', '无法确认目标窗口：当前执行器不支持窗口列表。', { retryable: true }),
          }
        }
        let windows: ComputerWindowInfo[]
        try {
          windows = await executors.listWindows(computerId)
        } catch (error) {
          return {
            ok: false,
            error: toolError(
              'action_failed',
              error instanceof Error && error.message ? `无法确认目标窗口：${error.message}` : '无法确认目标窗口。',
              { retryable: true },
            ),
          }
        }
        const target = windows.find((window) => window.windowId === targetWindowId) ?? null
        if (!target) {
          return {
            ok: false,
            error: toolError('window_not_found', `目标窗口不存在或当前不可见：${targetWindowId}`),
          }
        }
        if (!(target.appName.trim() || target.bundleId?.trim())) {
          return {
            ok: false,
            error: toolError('action_failed', `无法确认目标窗口身份：${targetWindowId}`, { retryable: true }),
          }
        }
        return { ok: true, window: target }
      }
      if (windowTargetedTool && permissions.enabled) {
        const fetched = await fetchTargetWindow()
        if (!fetched.ok) {
          return finishFailure(fetched.error)
        }
        activeWindow = fetched.window
      } else if (
        COMPUTER_INPUT_TOOLS.has(tool)
        && permissions.enabled
        && permissions.input
        && typeof executors.getActiveWindow === 'function'
      ) {
        try {
          activeWindow = await executors.getActiveWindow(computerId)
        } catch {
          activeWindow = null
        }
      }
      let policy = classifyComputerToolRisk({
        tool,
        args,
        permissions,
        ...(activeWindow ? { activeWindow } : {}),
      })
      if (policy.decision === 'deny') {
        return finishFailure(toolError('permission_denied', `当前权限或安全策略禁止该操作（${policy.reason}）。`))
      }

      const atMs = Date.parse(now()) || Date.now()
      const rate = checkRateLimit(input.botId, computerId, tool, permissions, atMs)
      if (!rate.ok) {
        return finishFailure(toolError('rate_limited', '电脑操作过于频繁，请稍后重试。', {
          retryable: true,
          details: { retryAfterMs: rate.retryAfterMs },
        }))
      }

      if (tool === 'computer.release_control') {
        yieldedKeys.delete(yieldKey(input.botId, promptKey))
        const released = await leases.release({
          computerId,
          holderKind: 'agent',
          holderAgentId: input.botId,
          holderConnectionId: `bot:${input.botId}`,
          reason: 'released',
          actorType: 'agent',
          actorId: input.botId,
        })
        const result: ComputerToolResult = { actionId, released: released.ok }
        if (resolved.computer.ownerUserId) {
          await appendAudit(auditDraft({
            computerId,
            actorType: 'agent',
            actorId: input.botId,
            eventType: 'computer.action',
            metadata: {
              actionId,
              tool,
              argsSummary: auditContext.argsSummary,
              outcome: 'ok',
              durationMs: Date.now() - startedAt,
            },
          }))
        }
        return { ok: true, tool, actionId, result }
      }

      if (tool === 'computer.wait') {
        const ms = typeof args.ms === 'number' ? Math.max(0, Math.min(10_000, Math.floor(args.ms))) : 0
        if (ms > 0) await sleep(ms)
        return { ok: true, tool, actionId, result: { actionId, waitedMs: ms } }
      }

      const requiresLease = !COMPUTER_LEASE_EXEMPT_TOOLS.has(tool)
      let acquiredLease: { leaseId: string; epoch: number; expiresAt: string } | undefined
      const connectionId = `bot:${input.botId}`
      const requester = {
        kind: 'agent' as const,
        agentId: input.botId,
        connectionId,
        label: agentName?.(input.botId),
      }

      const ensureLease = async (options: { explicitRequest: boolean; waitForFreeMs?: number }): Promise<
        | { ok: true; leaseId: string; epoch: number; expiresAt: string }
        | { ok: false; error: ComputerToolError }
      > => {
        const currentNowMs = () => {
          const parsed = Date.parse(now())
          return Number.isFinite(parsed) ? parsed : Date.now()
        }
        const deadline = options.explicitRequest && options.waitForFreeMs && options.waitForFreeMs > 0
          ? currentNowMs() + options.waitForFreeMs
          : 0
        let lastBusy: ComputerToolError | undefined
        for (;;) {
          const acquire = await leases.acquire({
            computerId,
            requester,
            context: { ip: undefined, userAgent: undefined },
          })
          if (acquire.ok) {
            const heartbeat = await leases.heartbeat({
              computerId,
              leaseId: acquire.lease.id,
              epoch: acquire.lease.epoch,
              holderKind: 'agent',
              holderAgentId: input.botId,
              holderConnectionId: connectionId,
            })
            const lease = heartbeat.ok ? heartbeat.lease : acquire.lease
            executors.sendLeaseState(computerId, {
              type: 'executor.host-control.lease.state',
              computerId,
              surface: 'pointer',
              status: 'controlled',
              leaseId: lease.id,
              generation: lease.epoch,
              epoch: lease.epoch,
              holder: { actorType: 'bot', actorId: input.botId, ...(agentName?.(input.botId) ? { actorName: agentName(input.botId) } : {}) },
              expiresAt: lease.expiresAt,
              at: now(),
            })
            return { ok: true, leaseId: lease.id, epoch: lease.epoch, expiresAt: lease.expiresAt }
          }
          if (acquire.reason === 'control_busy' || acquire.reason === 'human_has_priority') {
            const holder = mapHolder(acquire.holder)
            lastBusy = toolError('control_busy', acquire.humanHasPriority
              ? '人类当前正在控制这台电脑，BOT 不能抢占。'
              : '另一控制者正在操作这台电脑，请稍后重试。', {
              retryable: true,
              details: {
                ...(holder ? { holder } : {}),
                retryAfterMs: 1_500,
              },
            })
            if (deadline && currentNowMs() < deadline) {
              await sleep(250)
              continue
            }
            return { ok: false, error: lastBusy }
          }
          return {
            ok: false,
            error: toolError('computer_offline', '电脑或控制租约当前不可用。', { retryable: true }),
          }
        }
      }

      if (tool === 'computer.request_control') {
        yieldedKeys.delete(yieldKey(input.botId, promptKey))
        const waitForFreeMs = typeof args.waitForFreeMs === 'number' ? args.waitForFreeMs : 0
        const lease = await ensureLease({ explicitRequest: true, waitForFreeMs })
        if (!lease.ok) {
          return finishFailure(lease.error)
        }
        const result: ComputerToolResult = {
          actionId,
          leaseId: lease.leaseId,
          generation: lease.epoch,
          epoch: lease.epoch,
          expiresAt: lease.expiresAt,
          holder: { actorType: 'bot', id: input.botId, ...(agentName?.(input.botId) ? { name: agentName(input.botId) } : {}) },
        }
        return { ok: true, tool, actionId, result }
      }

      if (requiresLease) {
        if (yieldedKeys.has(yieldKey(input.botId, promptKey))) {
          return finishFailure(toolError('control_lost', '控制权已被接管，本回合不再自动重新获取；请等待下一回合或显式申请控制。', {
            details: { partial: false },
          }))
        }
        const lease = await ensureLease({ explicitRequest: false })
        if (!lease.ok) {
          return finishFailure(lease.error)
        }
        acquiredLease = lease
        leaseId = lease.leaseId
        leaseEpoch = lease.epoch
        auditContext.leaseId = lease.leaseId
        auditContext.leaseEpoch = lease.epoch
      }

      let approvalId: string | undefined
      let approvalRecord: ComputerApprovalRequestRecord | undefined
      if (policy.decision === 'ask') {
        const copy = buildApprovalCopy(tool, args, policy.reason)
        const approval = await approvals.createApproval({
          computerId,
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          sessionId: input.sessionId,
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          promptRequestId: input.promptRequestId,
          tool,
          title: copy.title,
          prompt: copy.prompt,
          reason: policy.reason,
          argsSummary: auditContext.argsSummary,
        })
        if (!approval.ok) {
          return finishFailure(toolError('rate_limited', approval.message, {
            retryable: true,
            details: { retryAfterMs: approval.retryAfterMs },
          }))
        }
        approvalId = approval.record.approvalId
        approvalRecord = approval.record
        auditContext.approvalId = approvalId
        await appendAudit(auditDraft({
          computerId,
          actorType: 'agent',
          actorId: input.botId,
          eventType: 'computer.approval.requested',
          leaseId,
          metadata: {
            approvalId,
            interactionId: approval.record.interactionId,
            tool,
            reason: policy.reason,
            argsSummary: auditContext.argsSummary,
            expiresAt: approval.record.expiresAt,
          },
        }))
        publishEvent({
          computerId,
          type: 'approval',
          actor: botActor(input.botId),
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          actionId,
          data: { state: 'waiting_approval', approvalId, interactionId: approval.record.interactionId, tool, title: approval.record.title },
        })
        publishEvent({
          computerId,
          type: 'state',
          actor: botActor(input.botId),
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          actionId,
          data: { state: 'waiting_approval', approvalId, since: now() },
        })

        // Keep the BOT lease alive while waiting for user approval.
        const keepAlive = acquiredLease
          ? setInterval(() => {
              if (!acquiredLease) return
              void leases.heartbeat({
                computerId,
                leaseId: acquiredLease.leaseId,
                epoch: acquiredLease.epoch,
                holderKind: 'agent',
                holderAgentId: input.botId,
                holderConnectionId: connectionId,
              }).catch(() => undefined)
            }, 2_000)
          : null
        keepAlive?.unref?.()

        const waitResult = await approval.wait()
        if (keepAlive) {
          clearInterval(keepAlive)
        }

        if (waitResult.decision === 'reject') {
          await appendAudit(auditDraft({
            computerId,
            actorType: 'user',
            actorId: input.ownerUserId,
            eventType: 'computer.approval.resolved',
            leaseId,
            metadata: { approvalId, interactionId: approval.record.interactionId, decision: 'reject', tool },
          }))
          const error = toolError('approval_rejected', '所有者拒绝了本次电脑操作。')
          await finishFailure(error, { computerId, approvalId })
          return { ok: false, tool, actionId, error }
        }
        if (waitResult.decision === 'timeout') {
          await appendAudit(auditDraft({
            computerId,
            actorType: 'system',
            eventType: 'computer.approval.resolved',
            leaseId,
            metadata: { approvalId, interactionId: approval.record.interactionId, decision: 'timeout', tool },
          }))
          const yielded = yieldedKeys.has(yieldKey(input.botId, promptKey))
          const error = yielded
            ? toolError('control_lost', '等待审批期间控制权已被接管。', { details: { partial: false } })
            : toolError('approval_timeout', '电脑操作审批已超时。', { retryable: true })
          return finishFailure(error, { computerId, approvalId })
        }
        if (waitResult.decision === 'cancelled') {
          const yielded = yieldedKeys.has(yieldKey(input.botId, promptKey))
          const error = yielded
            ? toolError('control_lost', '等待审批期间控制权已被接管。', { details: { partial: false } })
            : toolError('approval_rejected', '电脑操作审批已取消。')
          return finishFailure(error, { computerId, approvalId })
        }
        await appendAudit(auditDraft({
          computerId,
          actorType: 'user',
          actorId: input.ownerUserId,
          eventType: 'computer.approval.resolved',
          leaseId,
          metadata: { approvalId, interactionId: approval.record.interactionId, decision: 'approve', tool },
        }))
        publishEvent({
          computerId,
          type: 'approval',
          actor: botActor(input.botId),
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          actionId,
          data: { state: 'approved', approvalId, interactionId: approval.record.interactionId, tool },
        })
        // Re-check lease after approval: human takeover while waiting must prevent execution.
        if (acquiredLease) {
          const beat = await leases.heartbeat({
            computerId,
            leaseId: acquiredLease.leaseId,
            epoch: acquiredLease.epoch,
            holderKind: 'agent',
            holderAgentId: input.botId,
            holderConnectionId: connectionId,
          })
          if (!beat.ok) {
            yieldedKeys.add(yieldKey(input.botId, promptKey))
            const error = toolError('control_lost', '等待审批期间控制权已被接管。', { details: { partial: false } })
            return finishFailure(error, { computerId, approvalId })
          }
        }
        // Re-resolve binding after approval: owner may have revoked permissions, switched binding/computer,
        // changed authorization or target window metadata while waiting. Re-evaluate with fresh state.
        resolved = await effectiveBindings.resolveBotComputerContext({
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          promptRequestId: input.promptRequestId,
        })
        if (!resolved.ok) {
          return finishFailure(toolError('permission_denied', resolved.message), { computerId, approvalId })
        }
        if (resolved.binding.id !== initialBindingId || resolved.computer.id !== computerId) {
          return finishFailure(toolError('permission_denied', '等待审批期间绑定或电脑已变更，已拒绝执行。'), { computerId, approvalId })
        }
        const postApprovalGate = featureGate(input.ownerUserId, {
          executorId: computerId,
          executorCapabilities: resolved.executor?.capabilities,
          computer: { hostCapabilities: resolved.computer.hostCapabilities },
        })
        if (!postApprovalGate.enabled) {
          return finishFailure(toolError('feature_disabled', postApprovalGate.reason || '电脑工具未开启。'), { computerId, approvalId })
        }
        permissions = normalizeComputerPermissions(resolved.binding.permissions)
        auditContext.context = resolved.context
        if (windowTargetedTool) {
          const approvedWindow = activeWindow
          const fetched = await fetchTargetWindow()
          if (!fetched.ok) {
            return finishFailure(fetched.error, { computerId, approvalId })
          }
          if (!approvedWindow || !sameApprovedWindow(approvedWindow, fetched.window)) {
            return finishFailure(toolError('permission_denied', '等待审批期间目标窗口已变更，已拒绝执行。'), { computerId, approvalId })
          }
          activeWindow = fetched.window
        }
        policy = classifyComputerToolRisk({
          tool,
          args,
          permissions,
          ...(activeWindow ? { activeWindow } : {}),
        })
        if (policy.decision === 'deny') {
          return finishFailure(toolError('permission_denied', `当前权限或安全策略禁止该操作（${policy.reason}）。`), { computerId, approvalId })
        }
        if (acquiredLease) {
          const finalBeat = await leases.heartbeat({
            computerId,
            leaseId: acquiredLease.leaseId,
            epoch: acquiredLease.epoch,
            holderKind: 'agent',
            holderAgentId: input.botId,
            holderConnectionId: connectionId,
          })
          if (!finalBeat.ok) {
            yieldedKeys.add(yieldKey(input.botId, promptKey))
            return finishFailure(
              toolError('control_lost', '等待审批期间控制权已被接管。', { details: { partial: false } }),
              { computerId, approvalId },
            )
          }
        }
      }

      // The worker re-checks the live target window against this policy right before reading or acting.
      const targetPolicy: ComputerTargetWindowPolicy | undefined = windowTargetedTool
        ? {
            ...(permissions.allowedApps?.length ? { allowedApps: permissions.allowedApps } : {}),
            ...(permissions.deniedApps?.length ? { deniedApps: permissions.deniedApps } : {}),
            sensitiveActions: permissions.sensitiveActions,
            sensitiveApprovalGranted: policy.decision === 'ask',
          }
        : undefined

      publishEvent({
        computerId,
        type: 'action_start',
        actor: botActor(input.botId),
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        actionId,
        requestId: input.promptRequestId,
        data: { tool },
      })
      publishEvent({
        computerId,
        type: 'state',
        actor: botActor(input.botId),
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        actionId,
        data: { state: 'acting', since: now() },
      })

      const timeoutMs = getAllowedComputerToolTimeoutMs(tool)
      const callContext: ComputerToolCallContext = {
        requestId: generateId(),
        computerId,
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        promptRequestId: input.promptRequestId,
        tool,
        arguments: args,
        timeoutMs,
        at: now(),
        ...(targetPolicy ? { targetPolicy } : {}),
      }

      let response: Awaited<ReturnType<ComputerToolExecutorAdapter['executeTool']>>
      try {
        const heartbeatTimer = acquiredLease
          ? setInterval(() => {
              if (!acquiredLease) return
              void leases.heartbeat({
                computerId,
                leaseId: acquiredLease.leaseId,
                epoch: acquiredLease.epoch,
                holderKind: 'agent',
                holderAgentId: input.botId,
                holderConnectionId: connectionId,
              }).catch(() => undefined)
            }, 2_000)
          : null
        heartbeatTimer?.unref?.()
        try {
          response = await executors.executeTool(computerId, {
            call: callContext,
            ...(acquiredLease
              ? {
                  leaseId: acquiredLease.leaseId,
                  leaseGeneration: acquiredLease.epoch,
                  leaseEpoch: acquiredLease.epoch,
                }
              : {}),
            timeoutMs,
          })
        } finally {
          if (heartbeatTimer) clearInterval(heartbeatTimer)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const isOffline = message.includes('离线') || message.includes('offline')
        const isTimeout = message.includes('超时') || message.includes('timeout')
        const mapped = toolError(isOffline ? 'computer_offline' : isTimeout ? 'timeout' : 'action_failed', message, {
          retryable: isOffline || isTimeout,
        })
        return finishFailure(mapped)
      }

      publishWorkerEvents(computerId, response.actionEvents, botActor(input.botId), {
        requestId: callContext.requestId,
        actionId: response.actionId ?? actionId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
      })

      if (!response.ok) {
        const error = response.error ?? toolError('action_failed', '电脑操作失败。')
        const normalizedError: ComputerToolError = {
          ...error,
          ...(error.details?.actionId ? {} : { details: { ...(error.details ?? {}), actionId: response.actionId ?? actionId } }),
        }
        return finishFailure(normalizedError)
      }

      const resolvedActionId = response.actionId ?? actionId
      let result: ComputerToolResult = {
        ...(response.result ?? {}),
        actionId: resolvedActionId,
      }

      if (tool === 'computer.type') {
        const text = typeof args.text === 'string' ? args.text : ''
        result = {
          actionId: resolvedActionId,
          typedChars: text.length,
          redacted: true,
          ...(args.submit === true ? { submitted: true } : {}),
        }
        publishEvent({
          computerId,
          type: 'type',
          actor: botActor(input.botId),
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          actionId: resolvedActionId,
          requestId: callContext.requestId,
          data: buildComputerTypeEventData(text),
        })
      }

      if (tool === 'computer.screenshot') {
        const imageBase64 = result.imageBase64
        if (typeof imageBase64 !== 'string' || imageBase64.length === 0) {
          const error = toolError('action_failed', '截屏结果缺少图像数据。')
          return finishFailure(error)
        }
        if (Buffer.byteLength(imageBase64, 'utf8') > MAX_COMPUTER_SCREENSHOT_BASE64_BYTES) {
          const error = toolError('action_failed', '截图超过大小上限，已拒绝回传。')
          return finishFailure(error)
        }
      }

      await appendAudit(auditDraft({
        computerId,
        actorType: 'agent',
        actorId: input.botId,
        eventType: 'computer.action',
        leaseId,
        metadata: {
          actionId: resolvedActionId,
          requestId: callContext.requestId,
          tool,
          argsSummary: auditContext.argsSummary,
          outcome: 'ok',
          durationMs: Date.now() - startedAt,
          workspaceId: input.workspaceId,
          workspaceSessionId: input.workspaceSessionId,
          promptRequestId: input.promptRequestId,
          ...(leaseId ? { leaseId, epoch: leaseEpoch } : {}),
          ...(approvalId ? { approvalId } : {}),
        },
      }))
      publishEvent({
        computerId,
        type: 'state',
        actor: botActor(input.botId),
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        actionId: resolvedActionId,
        data: { state: 'idle', since: now() },
      })
      publishEvent({
        computerId,
        type: 'action_end',
        actor: botActor(input.botId),
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        actionId: resolvedActionId,
        requestId: callContext.requestId,
        data: { tool, outcome: 'ok' },
      })

      // Approval record is only for diagnostics; never leak sensitive args in response.
      void approvalRecord
      return { ok: true, tool, actionId: resolvedActionId, result }
    },

    async resolveToolAvailability(input: {
      ownerUserId: string
      botId: string
      workspaceId?: string
      workspaceSessionId?: string
    }): Promise<{
      enabled: boolean
      reason?: string
      summary?: string
      context?: ExecutorComputerContext
      computer?: { id: string; name: string; platform: string }
    }> {
      const resolved = await effectiveBindings.resolveBotComputerContext({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        requireOnline: true,
      })
      if (!resolved.ok) {
        return { enabled: false, reason: resolved.code }
      }
      const gate = featureGate(input.ownerUserId, {
        executorId: resolved.computer.id,
        executorCapabilities: resolved.executor?.capabilities,
        computer: { hostCapabilities: resolved.computer.hostCapabilities },
      })
      if (!gate.enabled) {
        return { enabled: false, reason: gate.reason }
      }
      return {
        enabled: true,
        summary: `你已绑定电脑「${resolved.computer.name}」（${resolved.computer.platform}）。可使用 computer.* 工具操作这台电脑；工作区隔离目录为 ${resolved.botWorkspaceRoot}。`,
        context: resolved.context,
        computer: {
          id: resolved.computer.id,
          name: resolved.computer.name,
          platform: resolved.computer.platform,
        },
      }
    },
  }

  return service
}

export type ComputerToolService = ReturnType<typeof createComputerToolService>

export const computerToolService = createComputerToolService()
