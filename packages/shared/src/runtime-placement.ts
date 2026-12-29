// [INPUT]: BotTarget primitives plus server-projected runtime target options and capability flags.
// [OUTPUT]: Workspace default runtime target DTOs, placement priority resolver, and target update validation.
// [POS]: Shared cross-surface contract for organization-level "default runtime computer" (Phase 1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  botTargetFromParts,
  botTargetKey,
  normalizeBotTarget,
  sameBotTarget,
  type BotTarget,
} from './bot-placement'

export const RUNTIME_TARGET_KINDS = ['cloud-headless', 'computer', 'executor'] as const
export type RuntimeTargetKind = typeof RUNTIME_TARGET_KINDS[number]
/** Same shape/semantics as BotTarget; alias to keep one placement vocabulary. */
export type RuntimePlacementTarget = BotTarget

export const RUNTIME_TARGET_STATES = [
  'available',
  'offline',
  'pending_approval',
  'revoked',
  'not_set_up',
  'unsupported',
] as const
export type RuntimeTargetState = typeof RUNTIME_TARGET_STATES[number]

export type RuntimeTargetOptionGroup = 'cloud' | 'my-computers' | 'shared-executors'

export interface RuntimeTargetOption {
  target: RuntimePlacementTarget
  label: string
  group: RuntimeTargetOptionGroup
  state: RuntimeTargetState
  /** Localized reason explaining a non-available state. */
  reason?: string
  platform?: string
  isCurrent?: boolean
  /** This machine (desktop shell reports its local computer id). */
  isThisComputer?: boolean
  ownerUserId?: string
  /** False for states/options that cannot be saved (cloud unsupported, revoked, not set up). */
  selectable: boolean
  /** Computer access policy. Required when a work item needs computer tools. */
  allowAgentControl?: boolean
}

export type RuntimeCloudState = 'unsupported' | 'available'
export type RuntimeCloudReason = 'pending_support' | 'provider_disabled'

export interface RuntimeCloudAvailability {
  state: RuntimeCloudState
  reason?: RuntimeCloudReason
  message?: string
}

export interface WorkspaceRuntimeTargetDto {
  workspaceId: string
  target: RuntimePlacementTarget | null
  updatedByUserId?: string
  updatedAt?: string
}

export interface WorkspaceRuntimeTargetResponse {
  workspaceId: string
  target: RuntimePlacementTarget | null
  options: RuntimeTargetOption[]
  cloud: RuntimeCloudAvailability
  canEdit: boolean
  updatedByUserId?: string
  updatedAt?: string
}

export interface WorkspaceRuntimeTargetUpdateRequest {
  target: RuntimePlacementTarget | null
}

export const RUNTIME_TARGET_ERROR_CODES = [
  'runtime_target_unsupported',
  'no_runtime_target',
  'node_not_found',
  'node_not_allowed',
  'node_not_approved',
  'node_revoked',
  'node_not_set_up',
  'computer_offline',
  'node_offline',
  'capability_mismatch',
  'default_computer_offline',
] as const
export type RuntimeTargetErrorCode = typeof RUNTIME_TARGET_ERROR_CODES[number]

export type RuntimeTargetResolutionSource =
  | 'explicit'
  | 'bot-binding'
  | 'bot-policy'
  | 'bot-legacy-default'
  | 'workspace-session'
  | 'workspace'
  | 'org-default'
  | 'system-default'
  | 'user-default'
  | 'project-preferred'
  | 'first-online-local-computer'

export type RuntimeTargetResolution =
  | {
      ok: true
      target: RuntimePlacementTarget
      /** Executor node id used by legacy dispatch columns; null only for cloud targets. */
      executorNodeId: string | null
      source: RuntimeTargetResolutionSource
      why: string
    }
  | {
      ok: false
      code: RuntimeTargetErrorCode
      status: number
      message: string
      target?: RuntimePlacementTarget
      source?: RuntimeTargetResolutionSource
    }

export const RUNTIME_TARGET_ERROR_MESSAGES: Record<RuntimeTargetErrorCode, string> = {
  runtime_target_unsupported: '云端运行暂未开放（待支持）。当前请选择一台电脑运行；开放后可在这里直接切换。',
  no_runtime_target: '还没有可用的运行电脑，请先在组织设置中选择默认运行电脑或在「我的电脑」中启用本机。',
  node_not_found: '目标节点不存在或不可见。',
  node_not_allowed: '目标节点不可见或不属于当前账号。',
  node_not_approved: '目标电脑尚未通过所有者批准。',
  node_revoked: '目标电脑已被撤销。',
  node_not_set_up: '这台电脑尚未启用或未配对，请先完成启用。',
  computer_offline: '默认/目标电脑当前离线，请先启动该电脑，或改用其他电脑重试。',
  node_offline: '目标执行节点当前离线。',
  capability_mismatch: '目标节点不满足当前工作项能力要求。',
  default_computer_offline: '默认电脑当前离线，请启动该电脑，或显式改用其他电脑重试。',
}

export const runtimeTargetKey = (target: RuntimePlacementTarget): string => botTargetKey(target)

export const normalizeRuntimePlacementTarget = (target: RuntimePlacementTarget): RuntimePlacementTarget => (
  normalizeBotTarget(target)
)

export const sameRuntimeTarget = sameBotTarget

/** Parse persisted collab_workspaces.default_runtime_kind / default_runtime_id. NULL stays NULL. */
export const runtimeTargetFromStoredParts = (
  kind: string | null | undefined,
  targetId: string | null | undefined,
): RuntimePlacementTarget | null => {
  if (!kind?.trim()) {
    return null
  }
  return botTargetFromParts(kind, targetId)
}

export const runtimeTargetStoredParts = (
  target: RuntimePlacementTarget | null | undefined,
): { kind: RuntimeTargetKind | null; targetId: string | null } => {
  if (!target) {
    return { kind: null, targetId: null }
  }
  const normalized = normalizeRuntimePlacementTarget(target)
  if (normalized.kind === 'cloud-headless') {
    return { kind: 'cloud-headless', targetId: null }
  }
  if (normalized.kind === 'computer') {
    return { kind: 'computer', targetId: normalized.computerId || null }
  }
  return { kind: 'executor', targetId: normalized.executorId || null }
}

export const runtimeTargetExecutorNodeId = (target: RuntimePlacementTarget): string | null => {
  const normalized = normalizeRuntimePlacementTarget(target)
  if (normalized.kind === 'computer') {
    return normalized.computerId || null
  }
  if (normalized.kind === 'executor') {
    return normalized.executorId || null
  }
  return null
}

export const runtimeTargetNodeId = (target: RuntimePlacementTarget): string => {
  const normalized = normalizeRuntimePlacementTarget(target)
  if (normalized.kind === 'computer') {
    return normalized.computerId
  }
  if (normalized.kind === 'executor') {
    return normalized.executorId
  }
  return ''
}

const findOption = (
  options: readonly RuntimeTargetOption[],
  target: RuntimePlacementTarget,
): RuntimeTargetOption | undefined => (
  options.find((option) => sameRuntimeTarget(option.target, target))
)

const findOptionByNodeId = (
  options: readonly RuntimeTargetOption[],
  nodeId: string,
): RuntimeTargetOption | undefined => {
  const matches = options.filter((option) => (
    option.target.kind !== 'cloud-headless'
    && runtimeTargetNodeId(option.target) === nodeId
  ))
  // Legacy columns store an executor node id. When a computer record shares that id,
  // prefer the executor projection (e.g. an online worker next to a pending computer).
  return matches.find((option) => option.target.kind === 'executor') ?? matches[0]
}

const targetFromOption = (option: RuntimeTargetOption): RuntimePlacementTarget => (
  normalizeRuntimePlacementTarget(option.target)
)

const failure = (
  code: RuntimeTargetErrorCode,
  params: {
    status: number
    message?: string
    target?: RuntimePlacementTarget
    source?: RuntimeTargetResolutionSource
  },
): RuntimeTargetResolution => ({
  ok: false,
  code,
  status: params.status,
  message: params.message ?? RUNTIME_TARGET_ERROR_MESSAGES[code],
  ...(params.target ? { target: params.target } : {}),
  ...(params.source ? { source: params.source } : {}),
})

const validateResolutionTarget = (params: {
  target: RuntimePlacementTarget
  source: RuntimeTargetResolutionSource
  why: string
  options: readonly RuntimeTargetOption[]
  cloud: RuntimeCloudAvailability
  actorUserId?: string
  requirements?: { computer?: boolean }
  optionOverride?: RuntimeTargetOption
}): RuntimeTargetResolution => {
  const target = normalizeRuntimePlacementTarget(params.target)
  const fallback = { target, source: params.source }
  if (target.kind === 'cloud-headless') {
    if (params.cloud.state !== 'available') {
      return failure('runtime_target_unsupported', { status: 409, ...fallback })
    }
    return {
      ok: true,
      target,
      executorNodeId: null,
      source: params.source,
      why: params.why,
    }
  }
  const nodeId = runtimeTargetNodeId(target)
  if (!nodeId) {
    return failure('node_not_found', { status: 404, ...fallback })
  }
  const option = params.optionOverride
    ?? findOption(params.options, target)
    ?? (target.kind === 'executor' ? findOptionByNodeId(params.options, nodeId) : undefined)
  if (!option) {
    return failure('node_not_found', { status: 404, ...fallback })
  }
  // Legacy dispatch columns pass a generic executor node id; computer nodes are also executors.
  // An `executor` target may therefore resolve to the matching computer option, but not vice versa.
  if (option.target.kind !== target.kind && target.kind !== 'executor') {
    return failure('node_not_allowed', { status: 403, ...fallback })
  }
  if (target.kind === 'computer' && params.actorUserId && option.ownerUserId && option.ownerUserId !== params.actorUserId) {
    return failure('node_not_allowed', { status: 403, ...fallback })
  }
  if (params.actorUserId && option.ownerUserId && option.ownerUserId !== params.actorUserId && option.group === 'my-computers') {
    return failure('node_not_allowed', { status: 403, ...fallback })
  }
  if (option.state === 'revoked') {
    return failure('node_revoked', { status: 403, ...fallback })
  }
  if (option.state === 'pending_approval') {
    return failure('node_not_approved', { status: 403, ...fallback })
  }
  if (option.state === 'not_set_up') {
    return failure('node_not_set_up', { status: 409, ...fallback })
  }
  if (option.state === 'unsupported') {
    return failure('runtime_target_unsupported', { status: 409, ...fallback })
  }
  if (params.requirements?.computer && (target.kind !== 'computer' || option.allowAgentControl !== true)) {
    return failure('capability_mismatch', { status: 403, ...fallback })
  }
  if (option.state === 'offline') {
    const isComputer = target.kind === 'computer'
    return failure(isComputer ? 'computer_offline' : 'node_offline', { status: 503, ...fallback })
  }
  const resolvedTarget = targetFromOption(option)
  return {
    ok: true,
    target: resolvedTarget,
    executorNodeId: runtimeTargetExecutorNodeId(resolvedTarget),
    source: params.source,
    why: params.why,
  }
}

export interface RuntimeTargetBotDefault {
  target: RuntimePlacementTarget
  source: 'bot-binding' | 'bot-policy' | 'bot-legacy-default' | 'system-default'
}

export interface ResolveRuntimeTargetInput {
  explicitTarget?: RuntimePlacementTarget | null
  /** Only set when the Bot actually has a binding/policy/legacy default; absent means follow org default. */
  botDefault?: RuntimeTargetBotDefault | null
  workspaceExecutorNodeId?: string | null
  sessionExecutorNodeId?: string | null
  orgDefaultTarget?: RuntimePlacementTarget | null
  userDefaultExecutorId?: string | null
  projectPreferredExecutorId?: string | null
  /** Online local machine hint (desktop "this computer"). Used only after higher-priority targets are absent. */
  onlineLocalPreferenceExecutorId?: string | null
  firstOnlineLocalExecutorId?: string | null
  options: readonly RuntimeTargetOption[]
  cloud: RuntimeCloudAvailability
  /** When supplied, computer targets must belong to this user. */
  actorUserId?: string
  requirements?: { computer?: boolean }
}

/**
 * Pure server-authoritative runtime target resolver.
 * Precedence: explicit > Bot binding/policy/legacy default > fixed workspace/session node >
 * org default runtime target > user workspaceExecutionDefaults > project.preferredExecutorId >
 * first online local computer > explicit no_runtime_target error.
 * A configured target that is unusable fails with a typed error; it never falls through or falls back to cloud.
 */
export const resolveRuntimeTarget = (input: ResolveRuntimeTargetInput): RuntimeTargetResolution => {
  const common = {
    options: input.options,
    cloud: input.cloud,
    actorUserId: input.actorUserId,
    requirements: input.requirements,
  }

  if (input.explicitTarget) {
    return validateResolutionTarget({
      ...common,
      target: input.explicitTarget,
      source: 'explicit',
      why: 'Explicitly requested runtime target.',
    })
  }

  if (input.botDefault?.target) {
    return validateResolutionTarget({
      ...common,
      target: input.botDefault.target,
      source: input.botDefault.source,
      why: `Resolved from Bot placement (${input.botDefault.source}).`,
    })
  }

  const targetForNodeId = (nodeId: string): { target: RuntimePlacementTarget; option?: RuntimeTargetOption } => {
    const option = findOptionByNodeId(input.options, nodeId)
    return option
      ? { target: targetFromOption(option), option }
      : { target: { kind: 'executor', executorId: nodeId } }
  }

  const fixedNodeId = input.sessionExecutorNodeId?.trim() || input.workspaceExecutorNodeId?.trim()
  if (fixedNodeId) {
    const fixedSource: RuntimeTargetResolutionSource = input.sessionExecutorNodeId?.trim()
      ? 'workspace-session'
      : 'workspace'
    const fixed = targetForNodeId(fixedNodeId)
    return validateResolutionTarget({
      ...common,
      target: fixed.target,
      source: fixedSource,
      why: fixedSource === 'workspace-session'
        ? 'Workspace session already fixed to this executor node.'
        : 'Workspace already fixed to this executor node.',
      optionOverride: fixed.option,
    })
  }

  if (input.orgDefaultTarget) {
    const orgTarget = normalizeRuntimePlacementTarget(input.orgDefaultTarget)
    const validation = validateResolutionTarget({
      ...common,
      target: orgTarget,
      source: 'org-default',
      why: 'Organization default runtime computer.',
    })
    if (!validation.ok && orgTarget.kind === 'computer' && validation.code === 'computer_offline') {
      return failure('default_computer_offline', {
        status: 503,
        target: orgTarget,
        source: 'org-default',
      })
    }
    return validation
  }

  const userDefault = input.userDefaultExecutorId?.trim()
  if (userDefault) {
    const resolved = targetForNodeId(userDefault)
    return validateResolutionTarget({
      ...common,
      target: resolved.target,
      source: 'user-default',
      why: 'User workspaceExecutionDefaults.executorNodeId.',
      optionOverride: resolved.option,
    })
  }

  const projectPreferred = input.projectPreferredExecutorId?.trim()
  if (projectPreferred) {
    const resolved = targetForNodeId(projectPreferred)
    return validateResolutionTarget({
      ...common,
      target: resolved.target,
      source: 'project-preferred',
      why: 'Project preferredExecutorId.',
      optionOverride: resolved.option,
    })
  }

  const localPreference = input.onlineLocalPreferenceExecutorId?.trim()
  if (localPreference) {
    const resolved = targetForNodeId(localPreference)
    return validateResolutionTarget({
      ...common,
      target: resolved.target,
      source: 'first-online-local-computer',
      why: 'Online local computer preference.',
      optionOverride: resolved.option,
    })
  }

  const firstOnline = input.firstOnlineLocalExecutorId?.trim()
  if (firstOnline) {
    const resolved = targetForNodeId(firstOnline)
    return validateResolutionTarget({
      ...common,
      target: resolved.target,
      source: 'first-online-local-computer',
      why: 'First online local computer fallback.',
      optionOverride: resolved.option,
    })
  }

  return failure('no_runtime_target', { status: 409 })
}

export type RuntimeTargetUpdateValidation =
  | { ok: true; target: RuntimePlacementTarget | null }
  | { ok: false; status: number; code: RuntimeTargetErrorCode; message: string }

/**
 * Validate a PUT /runtime-target payload against server-projected options.
 * Allows null (clear) and offline targets (saved with warning); rejects cloud when unsupported,
 * cross-account computers, pending/revoked/not-set-up targets.
 */
export const validateRuntimeTargetUpdate = (input: {
  target: RuntimePlacementTarget | null
  actorUserId: string
  options: readonly RuntimeTargetOption[]
  cloud: RuntimeCloudAvailability
  requireComputerControl?: boolean
}): RuntimeTargetUpdateValidation => {
  if (input.target === null) {
    return { ok: true, target: null }
  }
  const target = normalizeRuntimePlacementTarget(input.target)
  if (target.kind === 'cloud-headless') {
    if (input.cloud.state !== 'available') {
      return {
        ok: false,
        status: 409,
        code: 'runtime_target_unsupported',
        message: RUNTIME_TARGET_ERROR_MESSAGES.runtime_target_unsupported,
      }
    }
    return { ok: true, target }
  }
  const nodeId = runtimeTargetNodeId(target)
  if (!nodeId) {
    return { ok: false, status: 400, code: 'node_not_found', message: '缺少目标电脑 ID。' }
  }
  const option = findOption(input.options, target)
    ?? (target.kind === 'computer' ? undefined : findOptionByNodeId(input.options, nodeId))
  if (!option) {
    return { ok: false, status: 404, code: 'node_not_found', message: RUNTIME_TARGET_ERROR_MESSAGES.node_not_found }
  }
  if (option.target.kind !== target.kind) {
    return {
      ok: false,
      status: 403,
      code: 'node_not_allowed',
      message: '目标节点类型不匹配。',
    }
  }
  if (target.kind === 'computer') {
    if (option.ownerUserId !== input.actorUserId) {
      return { ok: false, status: 403, code: 'node_not_allowed', message: '目标电脑不属于当前账号。' }
    }
  }
  if (option.group === 'my-computers' && option.ownerUserId && option.ownerUserId !== input.actorUserId) {
    return { ok: false, status: 403, code: 'node_not_allowed', message: '目标节点不可见或无权限访问。' }
  }
  if (option.state === 'revoked') {
    return { ok: false, status: 403, code: 'node_revoked', message: RUNTIME_TARGET_ERROR_MESSAGES.node_revoked }
  }
  if (option.state === 'pending_approval') {
    return { ok: false, status: 403, code: 'node_not_approved', message: RUNTIME_TARGET_ERROR_MESSAGES.node_not_approved }
  }
  if (option.state === 'not_set_up') {
    return { ok: false, status: 409, code: 'node_not_set_up', message: RUNTIME_TARGET_ERROR_MESSAGES.node_not_set_up }
  }
  if (option.state === 'unsupported') {
    return { ok: false, status: 409, code: 'runtime_target_unsupported', message: RUNTIME_TARGET_ERROR_MESSAGES.runtime_target_unsupported }
  }
  if (input.requireComputerControl && option.allowAgentControl !== true) {
    return { ok: false, status: 403, code: 'capability_mismatch', message: RUNTIME_TARGET_ERROR_MESSAGES.capability_mismatch }
  }
  return { ok: true, target: targetFromOption(option) }
}

export const RUNTIME_TARGET_CLOUD_UNSUPPORTED: RuntimeCloudAvailability = {
  state: 'unsupported',
  reason: 'pending_support',
  message: RUNTIME_TARGET_ERROR_MESSAGES.runtime_target_unsupported,
}

export const RUNTIME_TARGET_CLOUD_AVAILABLE: RuntimeCloudAvailability = {
  state: 'available',
}
