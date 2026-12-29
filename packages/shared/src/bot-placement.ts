// [INPUT]: Bot target/policy contracts, legacy config/binding compatibility data, and candidate node descriptors.
// [OUTPUT]: Shared placement DTOs, error codes, target helpers, and the pure resolveBotPlacement resolver.
// [POS]: Cross-surface BOT placement contract (A1/P3); no IO, storage, or runtime side effects.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { BotWorkItemKind } from './bot'
import { isManagedCloudAutoExecutorId, MANAGED_CLOUD_AUTO_EXECUTOR_ID } from './managed-cloud'

export const BOT_TARGET_KINDS = ['cloud-headless', 'computer', 'executor'] as const
export type BotTargetKind = typeof BOT_TARGET_KINDS[number]

export type BotTarget =
  | { kind: 'cloud-headless' }
  | { kind: 'computer'; computerId: string }
  | { kind: 'executor'; executorId: string }

export const BOT_PLACEMENT_ERROR_CODES = [
  'node_not_found',
  'node_not_allowed',
  'node_offline',
  'node_not_approved',
  'node_revoked',
  'computer_offline',
  'bot_computer_mismatch',
  'capability_mismatch',
  'quota_exceeded',
  'cloud_provider_disabled',
  'cloud_start_failed',
  'no_eligible_node',
  'agent_choice_disabled',
  'session_node_locked',
] as const
export type PlacementErrorCode = typeof BOT_PLACEMENT_ERROR_CODES[number]

export type BotPlacementSource =
  | 'explicit-user'
  | 'agent-choice'
  | 'session'
  | 'bot-default'
  | 'binding-compat'
  | 'system-default'

export interface BotPlacementPolicyDto {
  botId: string
  ownerUserId: string
  defaultTarget: BotTarget
  allowAgentChoice: boolean
  allowedTargets?: BotTarget[]
  createdByUserId?: string
  updatedByUserId?: string
  createdAt: string
  updatedAt: string
}

export interface BotPlacementPolicyUpdateRequest {
  defaultTarget: BotTarget
  allowAgentChoice?: boolean
  allowedTargets?: BotTarget[]
}

export interface BotEffectivePlacementPolicy {
  target: BotTarget
  source: BotPlacementSource
  allowAgentChoice: boolean
  why: string
  boundComputerId?: string
  /** False when this effective target is contract metadata not yet enforced by real dispatch (A1/T-47). */
  runtimeEnforced?: boolean
  note?: string
}

export interface BotPlacementPolicyResponse {
  botId: string
  /** Explicit persisted row in bot_runtime_policies, or null when none exists. */
  policy: BotPlacementPolicyDto | null
  /** Compatibility-resolved effective default target (binding/P2/legacy/system default). */
  effectivePolicy: BotEffectivePlacementPolicy
}

export interface PlacementResolvedNode {
  nodeId: string
  kind: BotTargetKind
  displayName: string
}

export interface PlacementDecision {
  resolved: PlacementResolvedNode
  target: BotTarget
  source: BotPlacementSource
  fallback: false
  why: string
}

export interface PlacementAlternative {
  nodeId: string
  kind: BotTargetKind
  displayName?: string
  unavailableReason?: string
}

export type PlacementFailure = {
  ok: false
  code: PlacementErrorCode
  message: string
  alternatives?: PlacementAlternative[]
}

export type BotPlacementResult =
  | { ok: true; decision: PlacementDecision }
  | PlacementFailure


export const BOT_WORK_ITEM_ENTRIES = [
  'main-chat',
  'channel',
  'workspace',
  'task',
  'agent-event',
  'cron',
] as const
export type BotWorkItemEntry = typeof BOT_WORK_ITEM_ENTRIES[number]

/**
 * Persisted work-item/execution attribution snapshot for A3.
 * Captures which Bot, which target/node, and which placement source produced the decision.
 */
export interface BotPlacementSnapshot {
  botId: string
  ownerUserId?: string
  entry?: BotWorkItemEntry
  workItemKind?: BotWorkItemKind
  workItemId?: string
  target: BotTarget
  resolvedNode: PlacementResolvedNode
  source: BotPlacementSource
  fallback: boolean
  why: string
  decidedAt: string
}

export const createBotPlacementSnapshot = (params: {
  decision: PlacementDecision
  botId: string
  ownerUserId?: string
  entry?: BotWorkItemEntry
  workItemKind?: BotWorkItemKind
  workItemId?: string
  decidedAt?: string
}): BotPlacementSnapshot => ({
  botId: params.botId,
  ...(params.ownerUserId ? { ownerUserId: params.ownerUserId } : {}),
  ...(params.entry ? { entry: params.entry } : {}),
  ...(params.workItemKind ? { workItemKind: params.workItemKind } : {}),
  ...(params.workItemId ? { workItemId: params.workItemId } : {}),
  target: params.decision.target,
  resolvedNode: params.decision.resolved,
  source: params.decision.source,
  fallback: params.decision.fallback,
  why: params.decision.why,
  decidedAt: params.decidedAt ?? new Date().toISOString(),
})

export interface BotPlacementPolicyInput {
  defaultTarget: BotTarget
  allowAgentChoice: boolean
  allowedTargets?: BotTarget[]
}

export interface BotPlacementNode {
  nodeId: string
  kind: Exclude<BotTargetKind, 'cloud-headless'>
  displayName?: string
  ownerUserId?: string
  visibility?: 'private' | 'team'
  status: 'online' | 'offline' | 'starting' | 'pending_approval' | 'revoked' | 'error'
  approvalStatus?: 'pending_approval' | 'approved' | 'rejected' | 'revoked'
  /** Computer access policy `allowAgentControl` (required for computer work items). */
  allowAgentControl?: boolean
  /** Executor capabilities, e.g. 'code-execution', 'git', 'host.computer'. */
  capabilities?: string[]
  /** Executor source when this node represents a worker descriptor. */
  executorSource?: string
  /** Executor manager flag when this node represents a worker descriptor. */
  managedBy?: string
  /** True while a worker is online but temporarily paused for new task intake. */
  intakePaused?: boolean
  quota?: {
    ok: boolean
    code?: 'quota_exceeded'
    message?: string
  }
}

export interface BotPlacementCloudState {
  providerAvailable: boolean
  reason?: 'cloud_provider_disabled' | 'cloud_start_failed' | 'quota_exceeded' | 'no_eligible_node'
  message?: string
  /** Actual managed executor id when known; otherwise the managed-cloud:auto sentinel. */
  nodeId?: string
  displayName?: string
}

export interface BotComputerBindingInput {
  computerId: string
  ownerUserId: string
  status?: 'active' | 'suspended' | 'revoked'
  revokedAt?: string | null
  /** Binding-level master switch; disabled bindings cannot be used. */
  permissions?: { enabled?: boolean }
}

export interface BotPlacementCapabilityRequirements {
  /** Work item needs real desktop/computer tools. */
  computer?: boolean
  /** Work item needs code/terminal execution capability. */
  code?: boolean
  /** Work item needs git capability. */
  git?: boolean
}

export interface ResolveBotDefaultTargetInput {
  /** Current account, used by the ordinary-execution local worker auto-selection. */
  ownerUserId?: string
  policy?: BotPlacementPolicyInput | null
  legacyDefaultExecutorId?: string | null
  /** Active P2 `computer_bot_bindings` row, owner-scoped by the caller. */
  activeComputerBinding?: BotComputerBindingInput | null
  /** Computer-only work items must never be auto-routed to an ordinary executor. */
  requirements?: BotPlacementCapabilityRequirements
  candidates: readonly BotPlacementNode[]
}

export interface BotTargetSelection {
  target: BotTarget
  source: BotPlacementSource
  why: string
  boundComputerId?: string
}

export interface ResolveBotPlacementInput {
  ownerUserId: string
  botId: string
  workItemKind?: BotWorkItemKind
  /** Persisted bot_runtime_policies row; null/undefined means no row. */
  policy?: BotPlacementPolicyInput | null
  /** Legacy agents.config_json.defaultExecutorId compatibility value. */
  legacyDefaultExecutorId?: string | null
  /** Active P2 computer_bot_bindings row for this BOT, if any. */
  activeComputerBinding?: BotComputerBindingInput | null
  /** Explicit user target override (highest precedence). */
  explicitRequest?: BotTarget | null
  /** Agent-requested target (P3; requires allowAgentChoice + allowedTargets). */
  agentRequest?: BotTarget | null
  /** Locked session/task affinity target. */
  sessionTarget?: BotTarget | null
  /** True while a run/turn/lease holds the current session node. */
  sessionLocked?: boolean
  /** Owner-scoped candidate nodes visible to the caller. */
  candidates: readonly BotPlacementNode[]
  /** Managed cloud availability; omitted means the pure resolver does not reject cloud-headless. */
  cloud?: BotPlacementCloudState | null
  /** Capability requirements validated against the resolved node. */
  requirements?: BotPlacementCapabilityRequirements
}

const trim = (value?: string | null) => value?.trim() || ''

export const normalizeBotTarget = (target: BotTarget): BotTarget => {
  if (target.kind === 'computer') {
    return { kind: 'computer', computerId: target.computerId.trim() }
  }
  if (target.kind === 'executor') {
    const executorId = target.executorId.trim()
    if (isManagedCloudAutoExecutorId(executorId)) {
      return { kind: 'cloud-headless' }
    }
    return { kind: 'executor', executorId }
  }
  return { kind: 'cloud-headless' }
}

export const botTargetKey = (target: BotTarget): string => {
  const normalized = normalizeBotTarget(target)
  if (normalized.kind === 'computer') {
    return `computer:${normalized.computerId}`
  }
  if (normalized.kind === 'executor') {
    return `executor:${normalized.executorId}`
  }
  return 'cloud-headless'
}

export const sameBotTarget = (left: BotTarget, right: BotTarget): boolean => (
  botTargetKey(left) === botTargetKey(right)
)

export const botTargetParts = (target: BotTarget): { kind: BotTargetKind; targetId: string | null } => {
  const normalized = normalizeBotTarget(target)
  if (normalized.kind === 'computer') {
    return { kind: 'computer', targetId: normalized.computerId || null }
  }
  if (normalized.kind === 'executor') {
    return { kind: 'executor', targetId: normalized.executorId || null }
  }
  return { kind: 'cloud-headless', targetId: null }
}

export const botTargetFromParts = (
  kind: string | null | undefined,
  targetId?: string | null,
): BotTarget | null => {
  const normalizedKind = typeof kind === 'string' ? kind.trim() : ''
  if (normalizedKind === 'cloud-headless') {
    return { kind: 'cloud-headless' }
  }
  const id = trim(targetId)
  if (!id) {
    return null
  }
  if (normalizedKind === 'computer') {
    return { kind: 'computer', computerId: id }
  }
  if (normalizedKind === 'executor') {
    return { kind: 'executor', executorId: id }
  }
  return null
}

const isRevokedBinding = (binding: BotComputerBindingInput) => (
  Boolean(binding.revokedAt) || binding.status === 'revoked'
)

const findCandidateByKind = (
  candidates: readonly BotPlacementNode[],
  nodeId: string,
  kind: BotPlacementNode['kind'],
): BotPlacementNode | undefined => (
  candidates.find((item) => item.nodeId === nodeId && item.kind === kind)
)

const isUsableComputerCandidate = (node: BotPlacementNode): boolean => (
  node.approvalStatus === 'approved'
  && node.status === 'online'
  && node.allowAgentControl === true
)

const resolveLegacyTarget = (
  legacyDefaultExecutorId: string,
  candidates: readonly BotPlacementNode[],
  requirements?: BotPlacementCapabilityRequirements,
): BotTarget => {
  const computer = findCandidateByKind(candidates, legacyDefaultExecutorId, 'computer')
  const executor = findCandidateByKind(candidates, legacyDefaultExecutorId, 'executor')
  if (computer) {
    // Legacy defaultExecutorId values are ordinary executor bindings (including the
    // desktop auto-binding). Only use the computer projection when the computer is
    // actually approved for host control, or when the caller explicitly needs host
    // capabilities. A pending/revoked computer must keep failing as a computer and
    // must never be bypassed for computer-only work.
    if (requirements?.computer) {
      return { kind: 'computer', computerId: legacyDefaultExecutorId }
    }
    if (computer.approvalStatus === 'pending_approval' || computer.status === 'pending_approval') {
      return executor
        ? { kind: 'executor', executorId: legacyDefaultExecutorId }
        : { kind: 'computer', computerId: legacyDefaultExecutorId }
    }
    if (computer.approvalStatus === 'approved' && executor && !isUsableComputerCandidate(computer)) {
      return { kind: 'executor', executorId: legacyDefaultExecutorId }
    }
    return { kind: 'computer', computerId: legacyDefaultExecutorId }
  }
  return { kind: 'executor', executorId: legacyDefaultExecutorId }
}

const isAutoSelectableLocalExecutor = (
  node: BotPlacementNode,
  ownerUserId: string,
  requirements?: BotPlacementCapabilityRequirements,
): boolean => {
  if (node.kind !== 'executor') return false
  if (node.ownerUserId !== ownerUserId) return false
  if (node.status !== 'online' || node.intakePaused === true) return false
  if (node.executorSource === 'managed-cloud') return false
  if (node.managedBy === 'vibemux' || node.managedBy === 'wemux') return false
  if (node.quota && !node.quota.ok) return false
  if (requirements?.computer) return false
  if (requirements?.code && !(node.capabilities ?? []).includes('code-execution')) return false
  if (requirements?.git && !(node.capabilities ?? []).includes('git')) return false
  return true
}

/**
 * Resolve the BOT default placement target without checking node availability.
 * Precedence (A1): active P2 bindings > bot_runtime_policies > legacy defaultExecutorId >
 * online local executor owned by the current user (ordinary work only) > system default.
 * An active P2 binding is a hard override until the P3 binding migration, preserving P2 semantics.
 */
export const resolveBotDefaultTarget = (input: ResolveBotDefaultTargetInput): BotTargetSelection => {
  const binding = input.activeComputerBinding
  if (binding && !isRevokedBinding(binding)) {
    const computerId = trim(binding.computerId)
    if (computerId) {
      return {
        target: { kind: 'computer', computerId },
        source: 'binding-compat',
        boundComputerId: computerId,
        why: 'Active P2 computer_bot_bindings override takes precedence until the P3 binding migration.',
      }
    }
  }

  if (input.policy) {
    return {
      target: normalizeBotTarget(input.policy.defaultTarget),
      source: 'bot-default',
      why: 'Resolved from bot_runtime_policies.default_target.',
    }
  }

  const legacy = trim(input.legacyDefaultExecutorId)
  if (legacy) {
    if (isManagedCloudAutoExecutorId(legacy)) {
      return {
        target: { kind: 'cloud-headless' },
        source: 'bot-default',
        why: `Legacy defaultExecutorId=${MANAGED_CLOUD_AUTO_EXECUTOR_ID} maps to cloud-headless.`,
      }
    }
    return {
      target: resolveLegacyTarget(legacy, input.candidates, input.requirements),
      source: 'bot-default',
      why: `Resolved from legacy agents.config_json.defaultExecutorId (${legacy}).`,
    }
  }

  const ownerUserId = trim(input.ownerUserId)
  if (ownerUserId && !input.requirements?.computer) {
    const localExecutor = input.candidates.find((node) => (
      isAutoSelectableLocalExecutor(node, ownerUserId, input.requirements)
    ))
    if (localExecutor) {
      return {
        target: { kind: 'executor', executorId: localExecutor.nodeId },
        source: 'system-default',
        why: `No explicit Bot target; auto-selected online local executor ${localExecutor.nodeId} owned by the current user.`,
      }
    }
  }

  return {
    target: { kind: 'cloud-headless' },
    source: 'system-default',
    why: 'No bot_runtime_policies row or legacy default; BOT-first default is cloud-headless.',
  }
}

const placementFailure = (
  code: PlacementErrorCode,
  message: string,
  alternatives?: PlacementAlternative[],
): PlacementFailure => ({
  ok: false,
  code,
  message,
  ...(alternatives && alternatives.length > 0 ? { alternatives } : {}),
})

const isVisibleToOwner = (
  node: BotPlacementNode,
  ownerUserId: string,
  options: { requireSameOwner: boolean },
) => {
  if (node.ownerUserId === ownerUserId) {
    return true
  }
  if (options.requireSameOwner) {
    return false
  }
  return node.visibility === 'team'
}

const buildComputerAlternatives = (
  candidates: readonly BotPlacementNode[],
  ownerUserId: string,
): PlacementAlternative[] => (
  candidates
    .filter((node) => (
      node.kind === 'computer'
      && node.ownerUserId === ownerUserId
      && node.approvalStatus === 'approved'
      && node.status === 'online'
      && node.allowAgentControl === true
    ))
    .map((node) => ({
      nodeId: node.nodeId,
      kind: node.kind,
      displayName: node.displayName,
    }))
)

const validateTargetCapabilities = (
  target: BotTarget,
  node: BotPlacementNode | null,
  requirements: BotPlacementCapabilityRequirements | undefined,
  candidates: readonly BotPlacementNode[],
  ownerUserId: string,
): PlacementFailure | null => {
  if (!requirements) {
    return null
  }
  if (requirements.computer) {
    if (target.kind !== 'computer' || !node || node.kind !== 'computer') {
      return placementFailure(
        'capability_mismatch',
        '该工作项需要电脑桌面能力，当前目标节点不支持电脑操作。',
        target.kind === 'cloud-headless' ? buildComputerAlternatives(candidates, ownerUserId) : undefined,
      )
    }
  }
  if (target.kind === 'cloud-headless') {
    return null
  }
  if (!node) {
    return null
  }
  if (requirements.code && !(node.capabilities ?? []).includes('code-execution')) {
    return placementFailure('capability_mismatch', '目标节点缺少 code-execution 能力。')
  }
  if (requirements.git && !(node.capabilities ?? []).includes('git')) {
    return placementFailure('capability_mismatch', '目标节点缺少 git 能力。')
  }
  return null
}

const resolveTargetDecision = (params: {
  target: BotTarget
  source: BotPlacementSource
  why: string
  input: ResolveBotPlacementInput
}): BotPlacementResult => {
  const { input } = params
  const target = normalizeBotTarget(params.target)
  const ownerUserId = trim(input.ownerUserId)
  const requirements = input.requirements

  if (target.kind === 'cloud-headless') {
    if (input.cloud && input.cloud.providerAvailable === false) {
      const code = input.cloud.reason ?? 'cloud_provider_disabled'
      return placementFailure(code, input.cloud.message || `托管云节点不可用（${code}）。`)
    }
    const capabilityFailure = validateTargetCapabilities(target, null, requirements, input.candidates, ownerUserId)
    if (capabilityFailure) {
      return capabilityFailure
    }
    return {
      ok: true,
      decision: {
        resolved: {
          nodeId: trim(input.cloud?.nodeId) || MANAGED_CLOUD_AUTO_EXECUTOR_ID,
          kind: 'cloud-headless',
          displayName: trim(input.cloud?.displayName) || 'Backend Headless Worker',
        },
        target,
        source: params.source,
        fallback: false,
        why: params.why,
      },
    }
  }

  const targetId = target.kind === 'computer' ? target.computerId : target.executorId
  if (!targetId) {
    return placementFailure('node_not_found', '目标节点 ID 为空。')
  }
  const matchingNodes = input.candidates.filter((candidate) => candidate.nodeId === targetId)
  const node = matchingNodes.find((candidate) => candidate.kind === target.kind) ?? matchingNodes[0] ?? null
  if (!node) {
    return placementFailure('node_not_found', `目标节点不存在或不可见：${targetId}`)
  }
  if (node.kind !== target.kind) {
    return placementFailure('node_not_allowed', `目标节点类型不匹配：${targetId} 需要 ${target.kind}，实际为 ${node.kind}。`)
  }
  if (!isVisibleToOwner(node, ownerUserId, { requireSameOwner: target.kind === 'computer' })) {
    return placementFailure('node_not_allowed', '目标节点不可见或不属于当前账号。')
  }
  if (target.kind === 'computer') {
    if (node.approvalStatus === 'revoked' || node.status === 'revoked') {
      return placementFailure('node_revoked', '目标电脑已被撤销。')
    }
    if ((node.approvalStatus && node.approvalStatus !== 'approved') || node.status === 'pending_approval') {
      return placementFailure('node_not_approved', '目标电脑尚未通过所有者批准。')
    }
    if (requirements?.computer && node.allowAgentControl !== true) {
      return placementFailure('node_not_allowed', '目标电脑未开启「允许 BOT 操作此电脑」。')
    }
  }
  if (node.quota && !node.quota.ok) {
    return placementFailure(node.quota.code ?? 'quota_exceeded', node.quota.message || '目标节点配额不足。')
  }
  if (node.status !== 'online') {
    if (target.kind === 'computer') {
      return placementFailure('computer_offline', '目标电脑当前离线，无法执行任务。')
    }
    if (node.status === 'revoked') {
      return placementFailure('node_revoked', '目标执行节点已停用或已被撤销。')
    }
    return placementFailure('node_offline', '目标执行节点当前离线。')
  }
  const capabilityFailure = validateTargetCapabilities(target, node, requirements, input.candidates, ownerUserId)
  if (capabilityFailure) {
    return capabilityFailure
  }
  return {
    ok: true,
    decision: {
      resolved: {
        nodeId: node.nodeId,
        kind: node.kind,
        displayName: trim(node.displayName) || node.nodeId,
      },
      target,
      source: params.source,
      fallback: false,
      why: params.why,
    },
  }
}

const isActiveBindingForOwner = (
  binding: BotComputerBindingInput | null | undefined,
  ownerUserId: string,
): { binding?: BotComputerBindingInput; failure?: PlacementFailure } => {
  if (!binding || isRevokedBinding(binding)) {
    return {}
  }
  if (trim(binding.ownerUserId) !== ownerUserId) {
    return { failure: placementFailure('node_not_allowed', 'BOT 绑定的电脑归属账号与当前账号不一致。') }
  }
  if (binding.status === 'suspended' || binding.permissions?.enabled === false) {
    return { failure: placementFailure('node_not_allowed', 'BOT 的电脑绑定当前已停用。') }
  }
  if (!trim(binding.computerId)) {
    return { failure: placementFailure('node_not_found', 'BOT 绑定的电脑 ID 为空。') }
  }
  return { binding }
}

const matchesBindingTarget = (target: BotTarget, binding: BotComputerBindingInput) => (
  target.kind === 'computer' && target.computerId.trim() === trim(binding.computerId)
)

const isTargetAllowedByPolicy = (
  target: BotTarget,
  policy: BotPlacementPolicyInput | null | undefined,
) => {
  if (!policy || policy.allowAgentChoice !== true) {
    return false
  }
  if (policy.allowedTargets === undefined) {
    return true
  }
  return policy.allowedTargets.some((allowed) => sameBotTarget(allowed, target))
}

/**
 * Pure BOT placement resolver. No silent fallback to another node: every rejection returns a typed error.
 * Precedence: explicit user > agent request (when allowed) > session affinity > active P2 binding >
 * bot_runtime_policies > legacy defaultExecutorId > online local executor (ordinary work) >
 * cloud-headless system default.
 */
export const resolveBotPlacement = (input: ResolveBotPlacementInput): BotPlacementResult => {
  const ownerUserId = trim(input.ownerUserId)
  if (!ownerUserId) {
    return placementFailure('node_not_allowed', '缺少有效的 ownerUserId。')
  }

  const bindingState = isActiveBindingForOwner(input.activeComputerBinding, ownerUserId)
  if (bindingState.failure) {
    return bindingState.failure
  }
  const activeBinding = bindingState.binding

  const rejectBindingMismatch = (target: BotTarget): PlacementFailure | null => {
    if (!activeBinding) {
      return null
    }
    if (!matchesBindingTarget(target, activeBinding)) {
      return placementFailure('bot_computer_mismatch', '请求目标与 BOT 已绑定的电脑不一致。')
    }
    return null
  }

  if (input.explicitRequest) {
    const target = normalizeBotTarget(input.explicitRequest)
    const mismatch = rejectBindingMismatch(target)
    if (mismatch) {
      return mismatch
    }
    return resolveTargetDecision({
      target,
      source: 'explicit-user',
      why: 'Explicit user placement override.',
      input,
    })
  }

  if (input.agentRequest) {
    if (input.sessionLocked) {
      return placementFailure('session_node_locked', '当前会话节点已锁定，不能在运行中切换节点。')
    }
    if (!isTargetAllowedByPolicy(normalizeBotTarget(input.agentRequest), input.policy)) {
      if (input.policy?.allowAgentChoice !== true) {
        return placementFailure('agent_choice_disabled', 'BOT 策略未允许 Bot 自主选择节点。')
      }
      return placementFailure('node_not_allowed', 'Bot 请求的目标不在允许节点列表中。')
    }
    const target = normalizeBotTarget(input.agentRequest)
    const mismatch = rejectBindingMismatch(target)
    if (mismatch) {
      return mismatch
    }
    return resolveTargetDecision({
      target,
      source: 'agent-choice',
      why: 'Bot-requested placement inside the allowed target set.',
      input,
    })
  }

  if (input.sessionTarget) {
    const target = normalizeBotTarget(input.sessionTarget)
    const mismatch = rejectBindingMismatch(target)
    if (mismatch) {
      return mismatch
    }
    return resolveTargetDecision({
      target,
      source: 'session',
      why: 'Session-affinity placement target.',
      input,
    })
  }

  const selection = resolveBotDefaultTarget({
    ownerUserId,
    policy: input.policy,
    legacyDefaultExecutorId: input.legacyDefaultExecutorId,
    activeComputerBinding: activeBinding,
    requirements: input.requirements,
    candidates: input.candidates,
  })
  return resolveTargetDecision({
    target: selection.target,
    source: selection.source,
    why: selection.why,
    input,
  })
}
