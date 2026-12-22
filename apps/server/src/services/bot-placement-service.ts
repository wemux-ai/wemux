// [INPUT]: Owner-scoped BOT ids, placement policy payloads, agent/computer/executor adapters, and clocks.
// [OUTPUT]: bot_runtime_policies read/write APIs, effective policy resolution, BotDto projection, and unified work-item placement resolution.
// [POS]: A1 control-plane placement/policy service; delegates pure decisions to @shared/bot-placement.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { readCustomAgentConfig } from '@shared/custom-agent'
import { projectBotDto, type BotBoundComputerSummary, type BotDto } from '@shared/bot'
import {
  botTargetKey,
  normalizeBotTarget,
  resolveBotDefaultTarget,
  resolveBotPlacement,
  type BotComputerBindingInput,
  type BotEffectivePlacementPolicy,
  type BotPlacementCloudState,
  type BotPlacementNode,
  type BotPlacementPolicyDto,
  type BotPlacementCapabilityRequirements,
  type BotPlacementPolicyResponse,
  type BotPlacementPolicyUpdateRequest,
  type BotPlacementResult,
  type BotTarget,
  type PlacementErrorCode,
} from '@shared/bot-placement'
import type { AgentRecord, ExecutorDescriptor } from '@shared/types'
import { listVisibleExecutorsForUser } from '../control-plane/collaboration'
import { executorRegistry } from '../control-plane/executor-registry'
import { getAgent as getCachedAgent } from '../repositories/agent'
import {
  postgresBotRuntimePolicyStore,
  type BotRuntimePolicyRecord,
  type BotRuntimePolicyStore,
} from '../storage/postgres/bot-policy-store'
import {
  postgresComputerStore,
  type ComputerBotBindingRecord,
  type ComputerStore,
} from '../storage/postgres/computer-store'

export const BOT_PLACEMENT_SERVICE_ERROR_MESSAGES = {
  bot_not_found: 'BOT 不存在或不属于当前账号。',
  invalid_request: '请求参数无效。',
  node_not_found: '目标节点不存在。',
  node_offline: '目标节点当前离线。',
  node_not_allowed: '目标节点不可见或不属于当前账号。',
  node_not_approved: '目标电脑尚未通过所有者批准。',
  node_revoked: '目标电脑已被撤销。',
  computer_offline: '目标电脑当前离线，无法执行任务。',
  bot_computer_mismatch: '目标节点与该 BOT 已绑定的电脑不一致。',
  capability_mismatch: '目标节点能力不满足工作项需求。',
  quota_exceeded: '目标节点配额不足。',
  cloud_provider_disabled: '托管云节点当前不可用。',
  cloud_start_failed: '托管云节点启动失败。',
  no_eligible_node: '没有可用的执行节点。',
  agent_choice_disabled: 'BOT 策略未允许 Agent 自主选择节点。',
  session_node_locked: '当前会话节点已锁定，不能在运行中切换节点。',
} as const

export type BotPlacementFailureCode = keyof typeof BOT_PLACEMENT_SERVICE_ERROR_MESSAGES

export type BotPlacementServiceResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: BotPlacementFailureCode; message: string }

export interface BotPlacementAgentAdapter {
  getAgent(agentId: string): AgentRecord | null
}

export interface BotPlacementExecutorAdapter {
  getExecutor(executorId: string): ExecutorDescriptor | null
  listVisibleExecutors(userId: string): ExecutorDescriptor[]
}

export interface BotPlacementServiceDependencies {
  policyStore?: BotRuntimePolicyStore
  agents?: BotPlacementAgentAdapter
  computerStore?: ComputerStore
  executors?: BotPlacementExecutorAdapter
  now?: () => string
}

export interface ResolveBotPlacementForWorkItemParams {
  ownerUserId: string
  botId: string
  workItemKind?: import('@shared/bot').BotWorkItemKind
  explicitRequest?: BotTarget | null
  agentRequest?: BotTarget | null
  sessionTarget?: BotTarget | null
  sessionLocked?: boolean
  requirements?: BotPlacementCapabilityRequirements
  cloud?: BotPlacementCloudState | null
}

export type BotWorkItemPlacementResult =
  | BotPlacementResult
  | { ok: false; code: 'bot_not_found'; message: string }

const defaultAgentAdapter: BotPlacementAgentAdapter = {
  getAgent: (agentId) => getCachedAgent(agentId),
}

const defaultExecutorAdapter: BotPlacementExecutorAdapter = {
  getExecutor: (executorId) => executorRegistry.getExecutor(executorId),
  listVisibleExecutors: (userId) => listVisibleExecutorsForUser(userId) as ExecutorDescriptor[],
}

const trim = (value?: string | null) => value?.trim() || ''

const success = <T,>(value: T): BotPlacementServiceResult<T> => ({ ok: true, value })

const failure = (
  status: number,
  code: BotPlacementFailureCode,
  message?: string,
): BotPlacementServiceResult<never> => ({
  ok: false,
  status,
  code,
  message: message ?? BOT_PLACEMENT_SERVICE_ERROR_MESSAGES[code],
})

const toPolicyDto = (record: BotRuntimePolicyRecord): BotPlacementPolicyDto => ({
  botId: record.botId,
  ownerUserId: record.ownerUserId,
  defaultTarget: normalizeBotTarget(record.defaultTarget),
  allowAgentChoice: record.allowAgentChoice,
  ...(record.allowedTargets ? { allowedTargets: record.allowedTargets.map(normalizeBotTarget) } : {}),
  ...(record.createdByUserId ? { createdByUserId: record.createdByUserId } : {}),
  ...(record.updatedByUserId ? { updatedByUserId: record.updatedByUserId } : {}),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
})

const readLegacyDefaultExecutorId = (agent: AgentRecord): string => {
  const fromConfig = readCustomAgentConfig(agent.config).defaultExecutorId.trim()
  if (fromConfig) {
    return fromConfig
  }
  const root = agent.config && typeof agent.config === 'object' && !Array.isArray(agent.config)
    ? agent.config as Record<string, unknown>
    : {}
  return typeof root.defaultExecutorId === 'string' ? root.defaultExecutorId.trim() : ''
}

const toBindingInput = (binding: ComputerBotBindingRecord | null | undefined): BotComputerBindingInput | null => {
  if (!binding || binding.revokedAt || binding.status === 'revoked') {
    return null
  }
  return {
    computerId: binding.computerId,
    ownerUserId: binding.ownerUserId,
    status: binding.status,
    permissions: { enabled: binding.permissions.enabled !== false },
  }
}

const toCandidateStatus = (
  status: ExecutorDescriptor['status'] | undefined,
): BotPlacementNode['status'] => {
  if (status === 'online') return 'online'
  if (status === 'pairing' || status === 'paired') return 'starting'
  if (status === 'disabled') return 'revoked'
  return 'offline'
}

const toPolicyInput = (record: BotRuntimePolicyRecord | null) => (
  record
    ? {
        defaultTarget: normalizeBotTarget(record.defaultTarget),
        allowAgentChoice: record.allowAgentChoice === true,
        ...(record.allowedTargets ? { allowedTargets: record.allowedTargets.map(normalizeBotTarget) } : {}),
      }
    : null
)

export const createBotPlacementService = (deps: BotPlacementServiceDependencies = {}) => {
  const policyStore = deps.policyStore ?? postgresBotRuntimePolicyStore
  const agents = deps.agents ?? defaultAgentAdapter
  const computerStore = deps.computerStore ?? postgresComputerStore
  const executors = deps.executors ?? defaultExecutorAdapter
  const now = deps.now ?? (() => new Date().toISOString())

  const getOwnedAgent = (ownerUserId: string, botId: string) => {
    const agent = agents.getAgent(botId)
    if (!agent || trim(agent.ownerUserId) !== ownerUserId) {
      return null
    }
    return agent
  }

  const loadBindingForBot = async (botId: string) => (
    computerStore.getActiveBotBindingForAgent(botId)
  )

  const buildCandidates = async (ownerUserId: string): Promise<BotPlacementNode[]> => {
    const [computers, visibleExecutors] = await Promise.all([
      computerStore.listComputersByOwner(ownerUserId),
      Promise.resolve(executors.listVisibleExecutors(ownerUserId)),
    ])
    const executorsById = new Map(visibleExecutors.map((executor) => [executor.executorId, executor]))
    const computerIds = new Set(computers.map((computer) => computer.id))
    const nodes: BotPlacementNode[] = []

    for (const computer of computers) {
      const executor = executorsById.get(computer.id) ?? executors.getExecutor(computer.id)
      const status: BotPlacementNode['status'] = computer.approvalStatus === 'revoked'
        ? 'revoked'
        : computer.approvalStatus === 'pending_approval'
          ? 'pending_approval'
          : executor?.status === 'online'
            ? 'online'
            : 'offline'
      nodes.push({
        nodeId: computer.id,
        kind: 'computer',
        displayName: computer.name,
        ownerUserId: computer.ownerUserId,
        visibility: 'private',
        status,
        approvalStatus: computer.approvalStatus,
        allowAgentControl: computer.accessPolicy.allowAgentControl === true,
        ...(executor?.capabilities ? { capabilities: executor.capabilities } : {}),
      })
    }

    for (const executor of visibleExecutors) {
      if (computerIds.has(executor.executorId)) {
        continue
      }
      nodes.push({
        nodeId: executor.executorId,
        kind: 'executor',
        displayName: executor.name || executor.machineName || executor.executorId,
        ownerUserId: executor.ownerUserId,
        visibility: executor.visibility,
        status: toCandidateStatus(executor.status),
        ...(executor.capabilities ? { capabilities: executor.capabilities } : {}),
      })
    }

    return nodes
  }

  const validatePolicyTarget = async (
    ownerUserId: string,
    target: BotTarget,
  ): Promise<BotPlacementServiceResult<null>> => {
    if (target.kind === 'cloud-headless') {
      return success(null)
    }
    if (target.kind === 'computer') {
      const computerId = target.computerId.trim()
      if (!computerId) {
        return failure(400, 'invalid_request', '缺少目标电脑 ID。')
      }
      const computer = await computerStore.getComputer(computerId)
      if (!computer) {
        return failure(404, 'node_not_found', '目标电脑不存在。')
      }
      if (computer.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', '目标电脑不属于当前账号。')
      }
      if (computer.approvalStatus === 'revoked') {
        return failure(403, 'node_revoked', '目标电脑已被撤销。')
      }
      if (computer.approvalStatus !== 'approved') {
        return failure(403, 'node_not_approved', '目标电脑尚未通过所有者批准。')
      }
      if (computer.accessPolicy.allowAgentControl !== true) {
        return failure(403, 'node_not_allowed', '目标电脑未开启「允许 BOT 操作此电脑」。')
      }
      return success(null)
    }

    const executorId = target.executorId.trim()
    if (!executorId) {
      return failure(400, 'invalid_request', '缺少目标执行节点 ID。')
    }
    const computer = await computerStore.getComputer(executorId)
    if (computer) {
      if (computer.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', '目标执行节点不可见或无权限访问。')
      }
      return failure(403, 'node_not_allowed', '该节点是电脑节点，请使用 computer 目标类型。')
    }
    const visible = await Promise.resolve(executors.listVisibleExecutors(ownerUserId))
    if (visible.some((executor) => executor.executorId === executorId)) {
      return success(null)
    }
    const raw = executors.getExecutor(executorId)
    if (!raw) {
      return failure(404, 'node_not_found', '目标执行节点不存在。')
    }
    return failure(403, 'node_not_allowed', '目标执行节点不可见或无权限访问。')
  }

  const validateTargetList = async (
    ownerUserId: string,
    targets: BotTarget[] | undefined,
  ): Promise<BotPlacementServiceResult<BotTarget[] | undefined>> => {
    if (targets === undefined) {
      return success(undefined)
    }
    const seen = new Map<string, BotTarget>()
    for (const item of targets) {
      const normalized = normalizeBotTarget(item)
      const targetId = normalized.kind === 'computer'
        ? normalized.computerId
        : normalized.kind === 'executor'
          ? normalized.executorId
          : ''
      if (normalized.kind !== 'cloud-headless' && !trim(targetId)) {
        return failure(400, 'invalid_request', '允许节点列表中存在缺少目标 ID 的条目。')
      }
      const validation = await validatePolicyTarget(ownerUserId, normalized)
      if (!validation.ok) {
        return validation
      }
      seen.set(botTargetKey(normalized), normalized)
    }
    return success([...seen.values()])
  }

  const resolveEffectiveForAgent = async (params: {
    ownerUserId: string
    agent: AgentRecord
    policyRecord: BotRuntimePolicyRecord | null
    binding: ComputerBotBindingRecord | null
    candidates: BotPlacementNode[]
  }): Promise<{ policy: BotPlacementPolicyDto | null; effectivePolicy: BotEffectivePlacementPolicy }> => {
    const { ownerUserId, agent, policyRecord, binding, candidates } = params
    const selection = resolveBotDefaultTarget({
      policy: toPolicyInput(policyRecord),
      legacyDefaultExecutorId: readLegacyDefaultExecutorId(agent),
      activeComputerBinding: binding && binding.ownerUserId === ownerUserId ? toBindingInput(binding) : null,
      candidates,
    })
    // 诚实标注契约与实际派发的一致性：显式 bot_runtime_policies 尚未接入真实聊天/任务派发
    //（运行时仍由 session/legacy defaultExecutorId/电脑绑定/托管云决定）；system-default 只是契约占位。
    const runtimeEnforced = policyRecord
      ? false
      : selection.source === 'binding-compat' || selection.source === 'bot-default'
    const note = policyRecord
      ? 'placement policy 目前仅作为契约返回，尚未接入实际派发（T-47）'
      : selection.source === 'system-default'
        ? '未配置策略时的契约默认目标；运行时按托管云/在线执行节点回退'
        : undefined
    return {
      policy: policyRecord ? toPolicyDto(policyRecord) : null,
      effectivePolicy: {
        target: selection.target,
        source: selection.source,
        allowAgentChoice: policyRecord?.allowAgentChoice === true,
        why: selection.why,
        ...(selection.boundComputerId ? { boundComputerId: selection.boundComputerId } : {}),
        runtimeEnforced,
        ...(note ? { note } : {}),
      },
    }
  }

  const service = {
    async getPlacementPolicy(
      ownerUserId: string,
      botId: string,
    ): Promise<BotPlacementServiceResult<BotPlacementPolicyResponse>> {
      const agent = getOwnedAgent(ownerUserId, botId)
      if (!agent) {
        return failure(404, 'bot_not_found')
      }
      const policyRecord = await policyStore.getPolicy(botId)
      if (policyRecord && policyRecord.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', 'BOT 策略归属账号与当前账号不一致。')
      }
      const binding = await loadBindingForBot(botId)
      if (binding && binding.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', 'BOT 绑定的电脑归属账号与当前账号不一致。')
      }
      const candidates = await buildCandidates(ownerUserId)
      const resolved = await resolveEffectiveForAgent({
        ownerUserId,
        agent,
        policyRecord,
        binding,
        candidates,
      })
      return success({
        botId,
        policy: resolved.policy,
        effectivePolicy: resolved.effectivePolicy,
      })
    },

    async putPlacementPolicy(
      ownerUserId: string,
      botId: string,
      input: BotPlacementPolicyUpdateRequest,
    ): Promise<BotPlacementServiceResult<BotPlacementPolicyResponse>> {
      const agent = getOwnedAgent(ownerUserId, botId)
      if (!agent) {
        return failure(404, 'bot_not_found')
      }
      if (!input || !input.defaultTarget) {
        return failure(400, 'invalid_request', '缺少 defaultTarget。')
      }
      const defaultTarget = normalizeBotTarget(input.defaultTarget)
      const targetValidation = await validatePolicyTarget(ownerUserId, defaultTarget)
      if (!targetValidation.ok) {
        return targetValidation
      }

      const existing = await policyStore.getPolicy(botId)
      if (existing && existing.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', 'BOT 策略归属账号与当前账号不一致。')
      }
      const binding = await loadBindingForBot(botId)
      if (binding && binding.ownerUserId !== ownerUserId) {
        return failure(403, 'node_not_allowed', 'BOT 绑定的电脑归属账号与当前账号不一致。')
      }
      if (binding && !binding.revokedAt && binding.status !== 'revoked' && binding.status !== 'suspended') {
        const boundTarget: BotTarget = { kind: 'computer', computerId: binding.computerId }
        if (!sameDefaultTarget(defaultTarget, boundTarget)) {
          return failure(409, 'bot_computer_mismatch', BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.bot_computer_mismatch)
        }
      }

      const allowedValidation = await validateTargetList(ownerUserId, input.allowedTargets)
      if (!allowedValidation.ok) {
        return allowedValidation
      }

      const timestamp = now()
      const saved = await policyStore.upsertPolicy({
        botId,
        ownerUserId,
        defaultTarget,
        allowAgentChoice: input.allowAgentChoice === true,
        ...(allowedValidation.value !== undefined ? { allowedTargets: allowedValidation.value } : {}),
        createdByUserId: existing?.createdByUserId ?? ownerUserId,
        updatedByUserId: ownerUserId,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      })
      const candidates = await buildCandidates(ownerUserId)
      const resolved = await resolveEffectiveForAgent({
        ownerUserId,
        agent,
        policyRecord: saved,
        binding,
        candidates,
      })
      return success({
        botId,
        policy: resolved.policy,
        effectivePolicy: resolved.effectivePolicy,
      })
    },

    async resolveBotPlacementForWorkItem(
      params: ResolveBotPlacementForWorkItemParams,
    ): Promise<BotWorkItemPlacementResult> {
      const ownerUserId = params.ownerUserId.trim()
      const agent = getOwnedAgent(ownerUserId, params.botId)
      if (!agent) {
        return {
          ok: false,
          code: 'bot_not_found',
          message: BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.bot_not_found,
        }
      }
      const policyRecord = await policyStore.getPolicy(params.botId)
      if (policyRecord && policyRecord.ownerUserId !== ownerUserId) {
        return { ok: false, code: 'node_not_allowed', message: 'BOT 策略归属账号与当前账号不一致。' }
      }
      const binding = await loadBindingForBot(params.botId)
      const candidates = await buildCandidates(ownerUserId)
      return resolveBotPlacement({
        ownerUserId,
        botId: params.botId,
        workItemKind: params.workItemKind,
        policy: toPolicyInput(policyRecord),
        legacyDefaultExecutorId: readLegacyDefaultExecutorId(agent),
        activeComputerBinding: toBindingInput(binding),
        explicitRequest: params.explicitRequest ?? null,
        agentRequest: params.agentRequest ?? null,
        sessionTarget: params.sessionTarget ?? null,
        sessionLocked: params.sessionLocked,
        candidates,
        cloud: params.cloud ?? null,
        requirements: params.requirements,
      })
    },

    async buildBotDtos(ownerUserId: string, agentRecords: AgentRecord[]): Promise<BotDto[]> {
      if (agentRecords.length === 0) {
        return []
      }
      const candidates = await buildCandidates(ownerUserId)
      return Promise.all(agentRecords.map(async (agent) => {
        const policyRaw = await policyStore.getPolicy(agent.id)
        const policyRecord = policyRaw && policyRaw.ownerUserId === ownerUserId ? policyRaw : null
        const bindingRaw = await loadBindingForBot(agent.id)
        const binding = bindingRaw && bindingRaw.ownerUserId === ownerUserId ? bindingRaw : null
        const resolved = await resolveEffectiveForAgent({
          ownerUserId,
          agent,
          policyRecord,
          binding,
          candidates,
        })
        let boundComputer: BotBoundComputerSummary | undefined
        if (binding && !binding.revokedAt && binding.status !== 'revoked' && binding.status !== 'suspended') {
          const computer = await computerStore.getComputer(binding.computerId)
          const executor = executors.getExecutor(binding.computerId)
          boundComputer = {
            computerId: binding.computerId,
            online: executor?.status === 'online',
            ...(computer && computer.ownerUserId === ownerUserId
              ? {
                  name: computer.name,
                  approvalStatus: computer.approvalStatus,
                  allowAgentControl: computer.accessPolicy.allowAgentControl === true,
                }
              : {}),
          }
        }
        return projectBotDto({
          agent,
          effectiveDefault: {
            target: resolved.effectivePolicy.target,
            source: resolved.effectivePolicy.source,
            allowAgentChoice: resolved.effectivePolicy.allowAgentChoice,
            ...(resolved.effectivePolicy.runtimeEnforced !== undefined
              ? { runtimeEnforced: resolved.effectivePolicy.runtimeEnforced }
              : {}),
            ...(resolved.effectivePolicy.note ? { note: resolved.effectivePolicy.note } : {}),
          },
          ...(boundComputer ? { boundComputer } : {}),
        })
      }))
    },

    async buildBotDto(ownerUserId: string, agent: AgentRecord): Promise<BotDto> {
      const [bot] = await service.buildBotDtos(ownerUserId, [agent])
      if (!bot) {
        throw new Error('Failed to project BotDto')
      }
      return bot
    },

    async deletePolicyForBot(botId: string): Promise<void> {
      await policyStore.deletePolicy(botId)
    },
  }

  return service
}

const sameDefaultTarget = (left: BotTarget, right: BotTarget) => (
  botTargetKey(left) === botTargetKey(right)
)

export type BotPlacementService = ReturnType<typeof createBotPlacementService>

export const botPlacementService = createBotPlacementService()

// Re-export the shared error code union for service/route typing without leaking a second definition.
export type { PlacementErrorCode }
