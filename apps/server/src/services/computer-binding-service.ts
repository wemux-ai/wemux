// [INPUT]: Owner-scoped Computer/BOT identifiers, permission patches, executor/agent adapters, and audit context.
// [OUTPUT]: Validated BOT <-> Computer binding CRUD plus effective executor/workspace-root resolution for dispatch and tools.
// [POS]: P2 binding business logic; enforces same-owner hard invariant, approved Computer + allowAgentControl opt-in, and one active Computer per BOT.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerBotBindingCreateRequest,
  BotComputerBindingSummary,
  BotComputerPermissions,
  BotComputerPermissionsPatch,
  ComputerBotBindingDto,
  ExecutorComputerContext,
  ExecutorDescriptor,
} from '@shared/types'
import { normalizeComputerPermissions } from '@shared/computer-policy'
import { buildBotComputerWorkspaceRoot } from '@shared/workspace-paths'
import { dispatchExecutorTaskMessage } from '../control-plane/executor-task-message'
import { executorRegistry } from '../control-plane/executor-registry'
import { getAgent } from '../repositories/agent'
import {
  postgresComputerStore,
  type ComputerAuditDraft,
  type ComputerBotBindingRecord,
  type ComputerRecord,
  type ComputerStore,
} from '../storage/postgres/computer-store'
import type { ComputerActorContext, ComputerServiceResult } from './computer-registry-support'
import { approvalFailure, notFound } from './computer-registry-support'

export const COMPUTER_BOT_BINDING_ERROR_MESSAGES = {
  bot_not_found: 'BOT 不存在或不属于当前账号。',
  computer_not_approved: '电脑尚未通过所有者批准。',
  agent_control_disabled: '请先在电脑设置中开启「允许 BOT 操作此电脑」。',
  bot_already_bound: '该 BOT 已绑定到另一台电脑，请先解绑。',
  binding_not_found: '绑定不存在。',
  computer_offline: '电脑当前离线，无法执行本地任务。',
  bot_computer_mismatch: '任务指定的执行节点与 BOT 绑定的电脑不一致。',
  computer_not_bound: '当前 BOT 尚未绑定电脑。',
  computer_owner_mismatch: '当前 BOT 或用户与电脑归属账号不一致。',
  permission_denied: '当前绑定权限不允许此操作。',
} as const

export type BotAgentLike = {
  id: string
  name?: string
  ownerUserId?: string
}

export type ComputerBindingAgentAdapter = {
  getAgent(agentId: string): BotAgentLike | null
}

export type ComputerBindingExecutorAdapter = {
  getExecutor(executorId: string): ExecutorDescriptor | null
  isOnline(executorId: string): boolean
  sendMessage?: (executorId: string, message: Parameters<NonNullable<import('./computer-registry-support').ComputerExecutorAdapter['sendMessage']>>[1]) => boolean
}

export const defaultBindingAgentAdapter: ComputerBindingAgentAdapter = {
  getAgent: (agentId) => {
    const agent = getAgent(agentId)
    if (!agent) {
      return null
    }
    return {
      id: agent.id,
      name: agent.name,
      ownerUserId: agent.ownerUserId,
    }
  },
}

export const defaultBindingExecutorAdapter: ComputerBindingExecutorAdapter = {
  getExecutor: (executorId) => executorRegistry.getExecutor(executorId),
  isOnline: (executorId) => executorRegistry.getExecutor(executorId)?.status === 'online',
  sendMessage: (executorId, message) => dispatchExecutorTaskMessage(executorId, message),
}

export type ComputerBindingServiceDependencies = {
  store?: ComputerStore
  agents?: ComputerBindingAgentAdapter
  executors?: ComputerBindingExecutorAdapter
  now?: () => string
  generateId?: () => string
  onBindingChanged?: (input: {
    binding: ComputerBotBindingRecord
    previous?: ComputerBotBindingRecord
    reason: 'updated' | 'revoked'
  }) => void | Promise<void>
}

export type ResolvedBotComputerContextResult =
  | {
      ok: true
      binding: ComputerBotBindingRecord
      computer: ComputerRecord
      executor?: ExecutorDescriptor
      botWorkspaceRoot: string
      context: ExecutorComputerContext
    }
  | {
      ok: false
      code: keyof typeof COMPUTER_BOT_BINDING_ERROR_MESSAGES
      status: number
      message: string
    }

const failure = (
  status: number,
  code: keyof typeof COMPUTER_BOT_BINDING_ERROR_MESSAGES,
): ComputerServiceResult<never> => approvalFailure(status, code, COMPUTER_BOT_BINDING_ERROR_MESSAGES[code])

export const createComputerBindingService = (deps: ComputerBindingServiceDependencies = {}) => {
  const store = deps.store ?? postgresComputerStore
  const agents = deps.agents ?? defaultBindingAgentAdapter
  const executors = deps.executors ?? defaultBindingExecutorAdapter
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())

  const auditDraft = (input: {
    computerId: string
    actorType: ComputerAuditDraft['actorType']
    actorId?: string
    eventType: string
    metadata?: Record<string, unknown>
    context?: ComputerActorContext
    createdAt?: string
  }): ComputerAuditDraft => ({
    id: generateId(),
    computerId: input.computerId,
    actorType: input.actorType,
    actorId: input.actorId,
    eventType: input.eventType,
    metadata: input.metadata,
    ip: input.context?.ip,
    userAgent: input.context?.userAgent,
    createdAt: input.createdAt ?? now(),
  })

  const getOwnedComputer = async (
    userId: string,
    computerId: string,
  ): Promise<ComputerServiceResult<ComputerRecord>> => {
    const computer = await store.getComputer(computerId)
    if (!computer || computer.ownerUserId !== userId) {
      return notFound()
    }
    return { ok: true, value: computer }
  }

  const toBindingDto = (binding: ComputerBotBindingRecord, agent?: BotAgentLike | null): ComputerBotBindingDto => ({
    bindingId: binding.id,
    agentId: binding.agentId,
    agentName: agent?.name,
    boundAt: binding.createdAt,
    status: binding.status,
    permissions: binding.permissions,
    updatedAt: binding.updatedAt,
  })

  const resolveWorkspaceRoot = (executor: ExecutorDescriptor | null | undefined) => (
    executor?.workspaceRoot?.trim() || '~/.wemux'
  )

  const releaseLeaseForPermissionChange = async (binding: ComputerBotBindingRecord) => {
    if (!deps.onBindingChanged) {
      return
    }
    await deps.onBindingChanged({
      binding,
      reason: binding.status === 'revoked' ? 'revoked' : 'updated',
    })
  }

  const service = {
    async listBindings(
      userId: string,
      computerId: string,
      options: { includeRevoked?: boolean } = {},
    ): Promise<ComputerServiceResult<ComputerBotBindingDto[]>> {
      const owned = await getOwnedComputer(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const bindings = await store.listBotBindingsForComputer(computerId)
      return {
        ok: true,
        value: bindings
          .filter((binding) => options.includeRevoked || !binding.revokedAt)
          .filter((binding) => binding.ownerUserId === owned.value.ownerUserId)
          .map((binding) => {
            const agent = agents.getAgent(binding.agentId)
            return toBindingDto(binding, agent?.ownerUserId === userId ? agent : null)
          }),
      }
    },

    async createBinding(
      userId: string,
      computerId: string,
      input: ComputerBotBindingCreateRequest,
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerBotBindingDto>> {
      const owned = await getOwnedComputer(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const computer = owned.value
      const agentId = input.agentId?.trim()
      const agent = agentId ? agents.getAgent(agentId) : null
      if (!agent || agent.ownerUserId !== userId || agent.ownerUserId !== computer.ownerUserId) {
        return failure(403, 'bot_not_found')
      }
      if (computer.approvalStatus !== 'approved') {
        return failure(403, 'computer_not_approved')
      }
      if (computer.accessPolicy.allowAgentControl !== true) {
        return failure(403, 'agent_control_disabled')
      }
      const existing = await store.getActiveBotBindingForAgent(agent.id)
      if (existing) {
        if (existing.computerId !== computerId) {
          return failure(409, 'bot_already_bound')
        }
        return { ok: true, value: toBindingDto(existing, agent) }
      }
      const createdAt = now()
      const permissions = normalizeComputerPermissions(input.permissions)
      const record: ComputerBotBindingRecord = {
        id: generateId(),
        computerId,
        agentId: agent.id,
        ownerUserId: userId,
        status: 'active',
        permissions,
        createdByUserId: userId,
        createdAt,
        updatedAt: createdAt,
      }
      const created = await store.createBotBinding(
        record,
        auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.bot_binding.created',
          metadata: {
            bindingId: record.id,
            agentId: agent.id,
            permissions,
          },
          context,
          createdAt,
        }),
      )
      if (!created.ok) {
        if (created.binding?.computerId === computerId) {
          return { ok: true, value: toBindingDto(created.binding, agent) }
        }
        return failure(409, 'bot_already_bound')
      }
      return { ok: true, value: toBindingDto(created.binding, agent) }
    },

    async updateBinding(
      userId: string,
      computerId: string,
      bindingId: string,
      input: { permissions?: BotComputerPermissionsPatch; status?: 'active' | 'suspended' },
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<ComputerBotBindingDto>> {
      const owned = await getOwnedComputer(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const existing = await store.getBotBinding(bindingId)
      if (!existing || existing.computerId !== computerId || existing.ownerUserId !== userId || existing.revokedAt) {
        return failure(404, 'binding_not_found')
      }
      const permissions: BotComputerPermissions = input.permissions
        ? normalizeComputerPermissions({ ...existing.permissions, ...input.permissions })
        : existing.permissions
      const updatedAt = now()
      const next = await store.updateBotBinding({
        bindingId,
        permissions,
        status: input.status ?? existing.status,
        updatedAt,
        audit: auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.bot_binding.updated',
          metadata: {
            bindingId,
            agentId: existing.agentId,
            permissions,
            status: input.status ?? existing.status,
          },
          context,
          createdAt: updatedAt,
        }),
      })
      if (!next) {
        return failure(404, 'binding_not_found')
      }
      await releaseLeaseForPermissionChange(next)
      const agent = agents.getAgent(next.agentId)
      return { ok: true, value: toBindingDto(next, agent?.ownerUserId === userId ? agent : null) }
    },

    async revokeBinding(
      userId: string,
      computerId: string,
      bindingIdOrAgentId: string,
      input: { reason?: string } = {},
      context?: ComputerActorContext,
    ): Promise<ComputerServiceResult<{ ok: true; bindingId: string; agentId: string }>> {
      const owned = await getOwnedComputer(userId, computerId)
      if (!owned.ok) {
        return owned
      }
      const byId = await store.getBotBinding(bindingIdOrAgentId)
      const binding = byId && byId.computerId === computerId && byId.ownerUserId === userId
        ? byId
        : await store.getActiveBotBindingForAgent(bindingIdOrAgentId)
      if (!binding || binding.computerId !== computerId || binding.ownerUserId !== userId || binding.revokedAt) {
        return failure(404, 'binding_not_found')
      }
      const revokedAt = now()
      const reason = input.reason?.trim() || undefined
      const revoked = await store.revokeBotBinding({
        bindingId: binding.id,
        revokedAt,
        revokedByUserId: userId,
        reason,
        audit: auditDraft({
          computerId,
          actorType: 'user',
          actorId: userId,
          eventType: 'computer.bot_binding.revoked',
          metadata: {
            bindingId: binding.id,
            agentId: binding.agentId,
            ...(reason ? { reason } : {}),
          },
          context,
          createdAt: revokedAt,
        }),
      })
      if (!revoked) {
        return failure(404, 'binding_not_found')
      }
      await releaseLeaseForPermissionChange(revoked)
      return { ok: true, value: { ok: true, bindingId: revoked.id, agentId: revoked.agentId } }
    },

    async getBotComputer(
      userId: string,
      botId: string,
    ): Promise<ComputerServiceResult<BotComputerBindingSummary>> {
      const agent = agents.getAgent(botId)
      if (!agent || agent.ownerUserId !== userId) {
        return failure(404, 'bot_not_found')
      }
      const binding = await store.getActiveBotBindingForAgent(botId)
      if (!binding || binding.ownerUserId !== userId || binding.revokedAt || binding.status === 'revoked') {
        return { ok: true, value: { bound: false } }
      }
      const computer = await store.getComputer(binding.computerId)
      if (!computer || computer.ownerUserId !== userId) {
        return failure(403, 'computer_owner_mismatch')
      }
      const executor = executors.getExecutor(computer.id)
      const online = executors.isOnline(computer.id)
      return {
        ok: true,
        value: {
          bound: true,
          binding: {
            id: binding.id,
            ownerUserId: binding.ownerUserId,
            botId: binding.agentId,
            computerId: binding.computerId,
            status: binding.status,
            permissions: binding.permissions,
            createdByUserId: binding.createdByUserId,
            createdAt: binding.createdAt,
            updatedAt: binding.updatedAt,
            ...(binding.revokedAt ? { revokedAt: binding.revokedAt } : {}),
            ...(binding.revokedByUserId ? { revokedByUserId: binding.revokedByUserId } : {}),
            ...(binding.revokeReason ? { revokeReason: binding.revokeReason } : {}),
          },
          computer: {
            id: computer.id,
            name: computer.name,
            platform: computer.platform,
            online,
            approvalStatus: computer.approvalStatus,
            allowAgentControl: computer.accessPolicy.allowAgentControl === true,
            capabilities: computer.hostCapabilities,
          },
          botWorkspaceRoot: buildBotComputerWorkspaceRoot(resolveWorkspaceRoot(executor), computer.id, botId),
        },
      }
    },

    async resolveBotComputerContext(input: {
      ownerUserId: string
      botId: string
      workspaceId?: string
      workspaceSessionId?: string
      promptRequestId?: string
      requireOnline?: boolean
    }): Promise<ResolvedBotComputerContextResult> {
      const agent = agents.getAgent(input.botId)
      if (!agent) {
        return {
          ok: false,
          status: 404,
          code: 'bot_not_found',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.bot_not_found,
        }
      }
      if (agent.ownerUserId !== input.ownerUserId) {
        return {
          ok: false,
          status: 403,
          code: 'computer_owner_mismatch',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_owner_mismatch,
        }
      }
      const binding = await store.getActiveBotBindingForAgent(input.botId)
      if (!binding || binding.revokedAt || binding.status === 'revoked') {
        return {
          ok: false,
          status: 404,
          code: 'computer_not_bound',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_not_bound,
        }
      }
      if (binding.ownerUserId !== input.ownerUserId || binding.status === 'suspended') {
        return {
          ok: false,
          status: 403,
          code: 'computer_owner_mismatch',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_owner_mismatch,
        }
      }
      const computer = await store.getComputer(binding.computerId)
      if (!computer || computer.ownerUserId !== input.ownerUserId) {
        return {
          ok: false,
          status: 403,
          code: 'computer_owner_mismatch',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_owner_mismatch,
        }
      }
      if (computer.approvalStatus !== 'approved') {
        return {
          ok: false,
          status: 403,
          code: 'computer_not_approved',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_not_approved,
        }
      }
      if (computer.accessPolicy.allowAgentControl !== true) {
        return {
          ok: false,
          status: 403,
          code: 'agent_control_disabled',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.agent_control_disabled,
        }
      }
      const executor = executors.getExecutor(computer.id)
      if (executor && executor.ownerUserId !== input.ownerUserId) {
        return {
          ok: false,
          status: 403,
          code: 'computer_owner_mismatch',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_owner_mismatch,
        }
      }
      const requireOnline = input.requireOnline !== false
      if (requireOnline && !executors.isOnline(computer.id)) {
        return {
          ok: false,
          status: 409,
          code: 'computer_offline',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_offline,
        }
      }
      const botWorkspaceRoot = buildBotComputerWorkspaceRoot(resolveWorkspaceRoot(executor), computer.id, input.botId)
      const context: ExecutorComputerContext = {
        computerId: computer.id,
        botId: input.botId,
        ownerUserId: input.ownerUserId,
        botWorkspaceRoot,
        permissions: binding.permissions,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.workspaceSessionId ? { workspaceSessionId: input.workspaceSessionId } : {}),
        ...(input.promptRequestId ? { promptRequestId: input.promptRequestId } : {}),
      }
      return {
        ok: true,
        binding,
        computer,
        executor: executor ?? undefined,
        botWorkspaceRoot,
        context,
      }
    },

    async resolveDispatchForBot(input: {
      ownerUserId: string
      botId: string
      requestedExecutorId?: string | null
      workspaceId?: string
      workspaceSessionId?: string
      promptRequestId?: string
    }): Promise<
      | { ok: true; bound: false }
      | {
          ok: true
          bound: true
          executorId: string
          botWorkspaceRoot: string
          context: ExecutorComputerContext
          binding: ComputerBotBindingRecord
          computer: ComputerRecord
        }
      | { ok: false; code: 'bot_computer_mismatch' | 'computer_offline' | 'computer_not_bound'; status: number; message: string }
    > {
      const binding = await store.getActiveBotBindingForAgent(input.botId)
      if (!binding || binding.revokedAt || binding.status === 'revoked') {
        // A requested executor that differs from nothing is still a regular non-bound dispatch.
        return { ok: true, bound: false }
      }
      const requested = input.requestedExecutorId?.trim()
      if (requested && requested !== binding.computerId) {
        return {
          ok: false,
          status: 409,
          code: 'bot_computer_mismatch',
          message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.bot_computer_mismatch,
        }
      }
      const resolved = await service.resolveBotComputerContext({
        ownerUserId: input.ownerUserId,
        botId: input.botId,
        workspaceId: input.workspaceId,
        workspaceSessionId: input.workspaceSessionId,
        promptRequestId: input.promptRequestId,
      })
      if (!resolved.ok) {
        if (resolved.code === 'computer_offline') {
          return {
            ok: false,
            status: 409,
            code: 'computer_offline',
            message: COMPUTER_BOT_BINDING_ERROR_MESSAGES.computer_offline,
          }
        }
        return {
          ok: false,
          status: resolved.status,
          code: 'computer_not_bound',
          message: resolved.message,
        }
      }
      return {
        ok: true,
        bound: true,
        executorId: resolved.computer.id,
        botWorkspaceRoot: resolved.botWorkspaceRoot,
        context: resolved.context,
        binding: resolved.binding,
        computer: resolved.computer,
      }
    },
  }

  return service
}

export type ComputerBindingService = ReturnType<typeof createComputerBindingService>

export const computerBindingService = createComputerBindingService()
