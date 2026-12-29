// [INPUT]: Owner-scoped BOT ids, placement policy payloads, agent/computer/executor adapters, and clocks.
// [OUTPUT]: bot_runtime_policies read/write APIs, effective policy resolution, BotDto projection, unified work-item placement resolution, and A3 placement snapshots/audit.
// [POS]: A2/A3 control-plane placement/policy service; unified dispatch resolution across chat/channel/workspace/event entries.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { readCustomAgentConfig } from '@shared/custom-agent'
import { projectBotDto, type BotBoundComputerSummary, type BotDto } from '@shared/bot'
import {
  botTargetKey,
  createBotPlacementSnapshot,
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
  type BotPlacementSnapshot,
  type BotTarget,
  type PlacementDecision,
  type PlacementErrorCode,
} from '@shared/bot-placement'
import type { BotWorkItemKind } from '@shared/bot'
import { buildBotComputerWorkspaceRoot } from '@shared/workspace-paths'
import type { AgentRecord, AppState, ExecutorComputerContext, ExecutorDescriptor } from '@shared/types'
import { listVisibleExecutorsForUser } from '../control-plane/collaboration'
import { executorRegistry } from '../control-plane/executor-registry'
import { getAgent as getCachedAgent } from '../repositories/agent'
import { loadState as loadAppState } from '../storage/app-state-store'
import { getManagedCloudGate } from './gate/managed-cloud-gate'
import {
  BOT_PLACEMENT_SERVICE_ERROR_MESSAGES,
  botPlacementFailureStatus,
  createDefaultBotPlacementCloudAdapter,
  type BotPlacementCloudAdapter,
  type BotPlacementFailureStatus,
} from './bot-placement-cloud'
import { buildBotPlacementNodes, loadPlacementCandidateSet } from './placement-candidate-service'
import {
  botAttributionService,
  type BotPlacementAttributionContext,
  type BotPlacementAttributionSink,
} from './bot-attribution-service'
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

export type BotPlacementFailureCode = keyof typeof BOT_PLACEMENT_SERVICE_ERROR_MESSAGES

export {
  BOT_PLACEMENT_SERVICE_ERROR_MESSAGES,
  botPlacementFailureStatus,
  type BotPlacementCloudAdapter,
  type BotPlacementCloudResult,
  type BotPlacementCloudResultSuccess,
  type BotPlacementFailureStatus,
} from './bot-placement-cloud'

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
  cloud?: BotPlacementCloudAdapter
  loadAppState?: () => AppState
  isManagedExecutor?: (executor: ExecutorDescriptor) => boolean
  attribution?: BotPlacementAttributionSink
  now?: () => string
}

export interface ResolveBotPlacementForWorkItemParams {
  ownerUserId: string
  botId: string
  workItemKind?: BotWorkItemKind
  explicitRequest?: BotTarget | null
  agentRequest?: BotTarget | null
  sessionTarget?: BotTarget | null
  sessionLocked?: boolean
  requirements?: BotPlacementCapabilityRequirements
  cloud?: BotPlacementCloudState | null
  attribution?: BotPlacementAttributionContext
}

export interface ResolveBotExecutionPlacementParams {
  ownerUserId: string
  /** Bot owner work item; omit only for non-Bot workspace defaults (still uses the same resolver). */
  botId?: string | null
  workItemKind?: BotWorkItemKind
  explicitRequest?: BotTarget | null
  explicitExecutorId?: string | null
  agentRequest?: BotTarget | null
  sessionTarget?: BotTarget | null
  sessionExecutorId?: string | null
  sessionLocked?: boolean
  requirements?: BotPlacementCapabilityRequirements
  workspaceId?: string | null
  workspaceSessionId?: string | null
  promptRequestId?: string | null
  state?: AppState | null
  /** Default true: cloud-headless targets are ensured through the managed-cloud gate before dispatch. */
  ensureCloud?: boolean
  /** Default true: an offline managed-cloud executor is started rather than treated as a generic offline node. */
  allowManagedCloudStart?: boolean
  attribution?: BotPlacementAttributionContext
}

export type BotWorkItemPlacementResult =
  | (Extract<BotPlacementResult, { ok: true }> & { snapshot: BotPlacementSnapshot })
  | Extract<BotPlacementResult, { ok: false }>
  | { ok: false; code: 'bot_not_found'; message: string }

export type BotExecutionPlacementResult =
  | {
      ok: true
      decision: PlacementDecision
      snapshot: BotPlacementSnapshot
      executorId: string
      executor: ExecutorDescriptor | null
      cloudEnsured: boolean
      computerContext?: ExecutorComputerContext
      botWorkspaceRoot?: string
    }
  | {
      ok: false
      code: PlacementErrorCode | 'bot_not_found'
      status: BotPlacementFailureStatus
      message: string
      alternatives?: import('@shared/bot-placement').PlacementAlternative[]
    }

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
  const cloud = deps.cloud ?? createDefaultBotPlacementCloudAdapter()
  const loadState = deps.loadAppState ?? loadAppState
  const isManagedExecutor = deps.isManagedExecutor ?? ((executor: ExecutorDescriptor) => {
    try {
      return getManagedCloudGate().isManagedExecutor(executor)
    } catch {
      return false
    }
  })
  const now = deps.now ?? (() => new Date().toISOString())
  const attribution = deps.attribution ?? botAttributionService

  const buildSnapshot = (params: {
    ownerUserId: string
    botId: string
    decision: PlacementDecision
    context?: BotPlacementAttributionContext
  }): BotPlacementSnapshot => createBotPlacementSnapshot({
    decision: params.decision,
    botId: params.botId,
    ownerUserId: params.ownerUserId,
    entry: params.context?.entry,
    workItemKind: params.context?.workItemKind,
    workItemId: params.context?.workItemId,
    decidedAt: now(),
  })

  const recordResolved = async (params: {
    ownerUserId: string
    botId: string
    decision: PlacementDecision
    snapshot: BotPlacementSnapshot
    context?: BotPlacementAttributionContext
  }) => {
    if (!params.context || params.context.recordAudit === false || !params.botId) return
    await Promise.resolve(attribution.recordPlacementResolved({
      ownerUserId: params.ownerUserId,
      botId: params.botId,
      context: params.context,
      decision: params.decision,
      snapshot: params.snapshot,
    })).catch((error) => {
      console.error('[bot-placement] audit resolved write failed', error instanceof Error ? error.message : String(error))
    })
  }

  const recordDenied = async (params: {
    ownerUserId: string
    botId?: string | null
    context?: BotPlacementAttributionContext
    code: string
    message: string
    target?: BotTarget | null
  }) => {
    if (!params.context || params.context.recordAudit === false || !trim(params.botId)) return
    await Promise.resolve(attribution.recordPlacementDenied({
      ownerUserId: params.ownerUserId,
      botId: trim(params.botId),
      context: params.context,
      code: params.code,
      message: params.message,
      target: params.target ?? null,
      decidedAt: now(),
    })).catch((error) => {
      console.error('[bot-placement] audit denied write failed', error instanceof Error ? error.message : String(error))
    })
  }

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
    const candidates = await loadPlacementCandidateSet(ownerUserId, {
      listComputersByOwner: (id) => computerStore.listComputersByOwner(id),
      listVisibleExecutors: (id) => executors.listVisibleExecutors(id),
      getExecutor: (id) => executors.getExecutor(id),
    })
    return buildBotPlacementNodes(candidates)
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
      ownerUserId,
      policy: toPolicyInput(policyRecord),
      legacyDefaultExecutorId: readLegacyDefaultExecutorId(agent),
      activeComputerBinding: binding && binding.ownerUserId === ownerUserId ? toBindingInput(binding) : null,
      candidates,
    })
    return {
      policy: policyRecord ? toPolicyDto(policyRecord) : null,
      effectivePolicy: {
        target: selection.target,
        source: selection.source,
        allowAgentChoice: policyRecord?.allowAgentChoice === true,
        why: selection.why,
        ...(selection.boundComputerId ? { boundComputerId: selection.boundComputerId } : {}),
        runtimeEnforced: true,
      },
    }
  }

  const loadWorkItemContext = async (ownerUserId: string, botId?: string | null) => {
    const normalizedBotId = trim(botId)
    if (!normalizedBotId) {
      return {
        ok: true as const,
        botId: '',
        agent: null,
        policyRecord: null,
        binding: null,
        candidates: await buildCandidates(ownerUserId),
      }
    }
    const agent = getOwnedAgent(ownerUserId, normalizedBotId)
    if (!agent) {
      return { ok: false as const, code: 'bot_not_found' as const, message: BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.bot_not_found }
    }
    const policyRecordRaw = await policyStore.getPolicy(normalizedBotId)
    const policyRecord = policyRecordRaw && policyRecordRaw.ownerUserId === ownerUserId ? policyRecordRaw : policyRecordRaw
    const binding = await loadBindingForBot(normalizedBotId)
    const candidates = await buildCandidates(ownerUserId)
    return { ok: true as const, botId: normalizedBotId, agent, policyRecord, binding, candidates }
  }

  const targetFromExecutorNodeId = (
    nodeId: string | null | undefined,
    candidates: BotPlacementNode[],
    options?: {
      binding?: ComputerBotBindingRecord | null
      requirements?: BotPlacementCapabilityRequirements
    },
  ): BotTarget | null => {
    const normalized = trim(nodeId)
    if (!normalized) return null
    const normalizedTarget = normalizeBotTarget({ kind: 'executor', executorId: normalized })
    if (normalizedTarget.kind === 'cloud-headless') return normalizedTarget
    const binding = options?.binding
    const boundComputerId = binding && !binding.revokedAt && binding.status !== 'revoked'
      ? trim(binding.computerId)
      : ''
    if (boundComputerId && boundComputerId === normalized) {
      return { kind: 'computer', computerId: normalized }
    }
    if (options?.requirements?.computer) {
      const computerCandidate = candidates.find((node) => node.nodeId === normalized && node.kind === 'computer')
      if (computerCandidate) {
        return { kind: 'computer', computerId: normalized }
      }
    }
    // explicitExecutorId/sessionExecutorId are ordinary executor node ids. Do not
    // promote them to computer targets just because a computer record shares the id;
    // host capability requests use explicit computer targets or requirements.computer.
    return { kind: 'executor', executorId: normalized }
  }

  const resolvePlacementFromContext = (
    input: {
      ownerUserId: string
      botId: string
      workItemKind?: BotWorkItemKind
      explicitRequest?: BotTarget | null
      agentRequest?: BotTarget | null
      sessionTarget?: BotTarget | null
      sessionLocked?: boolean
      requirements?: BotPlacementCapabilityRequirements
    },
    context: {
      agent: AgentRecord | null
      policyRecord: BotRuntimePolicyRecord | null
      binding: ComputerBotBindingRecord | null
      candidates: BotPlacementNode[]
    },
    cloudState: BotPlacementCloudState | null,
  ): BotPlacementResult => resolveBotPlacement({
    ownerUserId: input.ownerUserId,
    botId: input.botId,
    workItemKind: input.workItemKind,
    policy: toPolicyInput(context.policyRecord),
    legacyDefaultExecutorId: context.agent ? readLegacyDefaultExecutorId(context.agent) : '',
    activeComputerBinding: toBindingInput(context.binding),
    explicitRequest: input.explicitRequest ?? null,
    agentRequest: input.agentRequest ?? null,
    sessionTarget: input.sessionTarget ?? null,
    sessionLocked: input.sessionLocked,
    candidates: context.candidates,
    cloud: cloudState,
    requirements: input.requirements,
  })

  const buildBoundComputerContext = async (params: {
    ownerUserId: string
    botId: string
    binding: ComputerBotBindingRecord | null
    decisionTarget: BotTarget
    executor: ExecutorDescriptor | null
    workspaceId?: string | null
    workspaceSessionId?: string | null
    promptRequestId?: string | null
  }): Promise<
    | { ok: true; computerContext?: ExecutorComputerContext; botWorkspaceRoot?: string }
    | { ok: false; code: PlacementErrorCode; message: string }
  > => {
    const binding = params.binding
    if (!binding || binding.revokedAt || binding.status === 'revoked') {
      return { ok: true }
    }
    if (binding.status === 'suspended' || binding.permissions?.enabled === false) {
      return { ok: false, code: 'node_not_allowed', message: 'BOT 的电脑绑定当前已停用。' }
    }
    if (params.decisionTarget.kind !== 'computer' || params.decisionTarget.computerId.trim() !== trim(binding.computerId)) {
      return { ok: true }
    }
    if (!params.botId) {
      return { ok: true }
    }
    if (trim(binding.ownerUserId) !== params.ownerUserId) {
      return { ok: false, code: 'node_not_allowed', message: 'BOT 绑定的电脑归属账号与当前账号不一致。' }
    }
    const computer = await computerStore.getComputer(binding.computerId)
    if (!computer || computer.ownerUserId !== params.ownerUserId) {
      return { ok: false, code: 'node_not_found', message: '目标电脑不存在或不属于当前账号。' }
    }
    if (computer.approvalStatus !== 'approved') {
      return { ok: false, code: computer.approvalStatus === 'revoked' ? 'node_revoked' : 'node_not_approved', message: '目标电脑尚未通过所有者批准。' }
    }
    if (computer.accessPolicy.allowAgentControl !== true) {
      return { ok: false, code: 'node_not_allowed', message: '目标电脑未开启「允许 BOT 操作此电脑」。' }
    }
    const executor = params.executor ?? executors.getExecutor(computer.id)
    const workspaceRoot = executor?.workspaceRoot?.trim() || '~/.wemux'
    const botWorkspaceRoot = buildBotComputerWorkspaceRoot(workspaceRoot, computer.id, params.botId)
    const computerContext: ExecutorComputerContext = {
      computerId: computer.id,
      botId: params.botId,
      ownerUserId: params.ownerUserId,
      botWorkspaceRoot,
      permissions: binding.permissions,
      ...(params.workspaceId?.trim() ? { workspaceId: params.workspaceId.trim() } : {}),
      ...(params.workspaceSessionId?.trim() ? { workspaceSessionId: params.workspaceSessionId.trim() } : {}),
      ...(params.promptRequestId?.trim() ? { promptRequestId: params.promptRequestId.trim() } : {}),
    }
    return { ok: true, computerContext, botWorkspaceRoot }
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
      if (!ownerUserId) {
        return { ok: false, code: 'node_not_allowed', message: '缺少有效的 ownerUserId。' }
      }
      const context = await loadWorkItemContext(ownerUserId, params.botId)
      if (!context.ok) {
        await recordDenied({
          ownerUserId,
          botId: params.botId,
          context: params.attribution,
          code: context.code,
          message: context.message,
        })
        return { ok: false, code: context.code, message: context.message }
      }
      if (context.policyRecord && context.policyRecord.ownerUserId !== ownerUserId) {
        await recordDenied({
          ownerUserId,
          botId: params.botId,
          context: params.attribution,
          code: 'node_not_allowed',
          message: 'BOT 策略归属账号与当前账号不一致。',
        })
        return { ok: false, code: 'node_not_allowed', message: 'BOT 策略归属账号与当前账号不一致。' }
      }
      const result = resolvePlacementFromContext({
        ownerUserId,
        botId: params.botId,
        workItemKind: params.workItemKind,
        explicitRequest: params.explicitRequest ?? null,
        agentRequest: params.agentRequest ?? null,
        sessionTarget: params.sessionTarget ?? null,
        sessionLocked: params.sessionLocked,
        requirements: params.requirements,
      }, context, params.cloud ?? null)
      if (!result.ok) {
        await recordDenied({
          ownerUserId,
          botId: params.botId,
          context: params.attribution,
          code: result.code,
          message: result.message,
        })
        return result
      }
      const snapshot = buildSnapshot({
        ownerUserId,
        botId: params.botId,
        decision: result.decision,
        context: params.attribution,
      })
      await recordResolved({
        ownerUserId,
        botId: params.botId,
        decision: result.decision,
        snapshot,
        context: params.attribution,
      })
      return { ...result, snapshot }
    },

    async resolveBotExecutionPlacement(
      params: ResolveBotExecutionPlacementParams,
    ): Promise<BotExecutionPlacementResult> {
      const ownerUserId = params.ownerUserId.trim()
      if (!ownerUserId) {
        return {
          ok: false,
          code: 'node_not_allowed',
          status: 403,
          message: '缺少有效的 ownerUserId。',
        }
      }
      const botId = trim(params.botId)
      const attributionContext = params.attribution
      const deny = async (
        code: PlacementErrorCode | 'bot_not_found',
        status: BotPlacementFailureStatus,
        message: string,
        alternatives?: import('@shared/bot-placement').PlacementAlternative[],
      ): Promise<BotExecutionPlacementResult> => {
        await recordDenied({
          ownerUserId,
          botId,
          context: attributionContext,
          code,
          message,
        })
        return {
          ok: false,
          code,
          status,
          message,
          ...(alternatives ? { alternatives } : {}),
        }
      }

      let context = await loadWorkItemContext(ownerUserId, botId || null)
      if (!context.ok) {
        return deny(context.code, botPlacementFailureStatus(context.code), context.message)
      }
      if (context.policyRecord && context.policyRecord.ownerUserId !== ownerUserId) {
        return deny('node_not_allowed', 403, 'BOT 策略归属账号与当前账号不一致。')
      }

      const explicitRequest = params.explicitRequest
        ?? targetFromExecutorNodeId(params.explicitExecutorId, context.candidates, {
          binding: context.binding,
          requirements: params.requirements,
        })
      const sessionTarget = params.sessionTarget
        ?? targetFromExecutorNodeId(params.sessionExecutorId, context.candidates, {
          binding: context.binding,
          requirements: params.requirements,
        })
      const placementInput = {
        ownerUserId,
        botId: botId || 'owner-default',
        workItemKind: params.workItemKind,
        explicitRequest,
        agentRequest: params.agentRequest ?? null,
        sessionTarget,
        sessionLocked: params.sessionLocked,
        requirements: params.requirements,
      }

      let resolution = resolvePlacementFromContext(placementInput, context, null)

      if (!resolution.ok && resolution.code === 'node_offline' && params.allowManagedCloudStart !== false) {
        const defaultSelection = resolveBotDefaultTarget({
          ownerUserId,
          policy: toPolicyInput(context.policyRecord),
          legacyDefaultExecutorId: context.agent ? readLegacyDefaultExecutorId(context.agent) : '',
          activeComputerBinding: toBindingInput(context.binding),
          requirements: params.requirements,
          candidates: context.candidates,
        })
        const attemptedTarget = explicitRequest ?? sessionTarget ?? defaultSelection.target
        if (attemptedTarget.kind !== 'cloud-headless') {
          const nodeId = attemptedTarget.kind === 'computer' ? attemptedTarget.computerId : attemptedTarget.executorId
          const candidateExecutor = executors.getExecutor(nodeId)
          if (candidateExecutor && isManagedExecutor(candidateExecutor)) {
            const state = params.state ?? loadState()
            const started = await cloud.startManagedExecutor({
              ownerUserId,
              executorId: nodeId,
              workspaceId: params.workspaceId?.trim() || undefined,
              state,
            })
            if (!started.ok) {
              return deny(started.code, botPlacementFailureStatus(started.code), started.message)
            }
            const refreshed = await loadWorkItemContext(ownerUserId, botId || null)
            if (refreshed.ok) {
              context = refreshed
              resolution = resolvePlacementFromContext({
                ...placementInput,
                explicitRequest: explicitRequest ?? targetFromExecutorNodeId(
                  params.explicitExecutorId,
                  context.candidates,
                  { binding: context.binding, requirements: params.requirements },
                ),
                sessionTarget: sessionTarget ?? targetFromExecutorNodeId(
                  params.sessionExecutorId,
                  context.candidates,
                  { binding: context.binding, requirements: params.requirements },
                ),
              }, context, null)
            }
          }
        }
      }

      if (!resolution.ok) {
        return deny(resolution.code, botPlacementFailureStatus(resolution.code), resolution.message, resolution.alternatives)
      }

      if (resolution.decision.target.kind === 'cloud-headless') {
        if (params.ensureCloud === false) {
          const snapshot = buildSnapshot({
            ownerUserId,
            botId: botId || 'owner-default',
            decision: resolution.decision,
            context: attributionContext,
          })
          await recordResolved({
            ownerUserId,
            botId: botId || 'owner-default',
            decision: resolution.decision,
            snapshot,
            context: attributionContext,
          })
          return {
            ok: true,
            decision: resolution.decision,
            snapshot,
            executorId: resolution.decision.resolved.nodeId,
            executor: null,
            cloudEnsured: false,
          }
        }
        const state = params.state ?? loadState()
        const ensured = await cloud.ensureHeadless({
          ownerUserId,
          workspaceId: params.workspaceId?.trim() || undefined,
          state,
        })
        if (!ensured.ok) {
          return deny(ensured.code, botPlacementFailureStatus(ensured.code), ensured.message)
        }
        const decision = {
          ...resolution.decision,
          resolved: {
            nodeId: ensured.executorId,
            kind: 'cloud-headless' as const,
            displayName: ensured.displayName?.trim() || resolution.decision.resolved.displayName,
          },
        }
        const snapshot = buildSnapshot({
          ownerUserId,
          botId: botId || 'owner-default',
          decision,
          context: attributionContext,
        })
        await recordResolved({
          ownerUserId,
          botId: botId || 'owner-default',
          decision,
          snapshot,
          context: attributionContext,
        })
        const executor = ensured.executor ?? executors.getExecutor(ensured.executorId) ?? null
        return {
          ok: true,
          decision,
          snapshot,
          executorId: ensured.executorId,
          executor,
          cloudEnsured: true,
        }
      }

      const executorId = resolution.decision.resolved.nodeId
      const executor = executors.getExecutor(executorId) ?? null
      const bound = await buildBoundComputerContext({
        ownerUserId,
        botId,
        binding: context.binding,
        decisionTarget: resolution.decision.target,
        executor,
        workspaceId: params.workspaceId,
        workspaceSessionId: params.workspaceSessionId,
        promptRequestId: params.promptRequestId,
      })
      if (!bound.ok) {
        return deny(bound.code, botPlacementFailureStatus(bound.code), bound.message)
      }
      const snapshot = buildSnapshot({
        ownerUserId,
        botId: botId || 'owner-default',
        decision: resolution.decision,
        context: attributionContext,
      })
      await recordResolved({
        ownerUserId,
        botId: botId || 'owner-default',
        decision: resolution.decision,
        snapshot,
        context: attributionContext,
      })
      return {
        ok: true,
        decision: resolution.decision,
        snapshot,
        executorId,
        executor,
        cloudEnsured: false,
        ...(bound.computerContext ? { computerContext: bound.computerContext } : {}),
        ...(bound.botWorkspaceRoot ? { botWorkspaceRoot: bound.botWorkspaceRoot } : {}),
      }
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

    async resolveConfiguredBotDefaultTarget(
      ownerUserId: string,
      botId: string,
    ): Promise<import('@shared/runtime-placement').RuntimeTargetBotDefault | null> {
      const normalizedOwner = ownerUserId.trim()
      if (!normalizedOwner || !botId.trim()) {
        return null
      }
      const agent = getOwnedAgent(normalizedOwner, botId)
      if (!agent) {
        return null
      }
      const policyRaw = await policyStore.getPolicy(botId)
      const policyRecord = policyRaw && policyRaw.ownerUserId === normalizedOwner ? policyRaw : null
      const bindingRaw = await loadBindingForBot(botId)
      const binding = bindingRaw && bindingRaw.ownerUserId === normalizedOwner ? bindingRaw : null
      const candidates = await buildCandidates(normalizedOwner)
      const selection = resolveBotDefaultTarget({
        ownerUserId: normalizedOwner,
        policy: toPolicyInput(policyRecord),
        legacyDefaultExecutorId: readLegacyDefaultExecutorId(agent),
        activeComputerBinding: toBindingInput(binding),
        candidates,
      })
      const source = selection.source === 'binding-compat'
        ? 'bot-binding' as const
        : selection.source === 'system-default'
          ? 'system-default' as const
          : policyRecord
            ? 'bot-policy' as const
            : 'bot-legacy-default' as const
      return {
        target: selection.target,
        source,
      }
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
