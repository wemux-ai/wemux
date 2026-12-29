// [INPUT]: Owner-scoped computer records, visible executor descriptors, and optional cloud availability.
// [OUTPUT]: Shared candidate-set loader plus Bot placement node and RuntimeTargetOption projections.
// [POS]: Single server-side candidate projection reused by Bot placement and organization runtime-target APIs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { BotPlacementNode } from '@shared/bot-placement'
import type {
  RuntimeCloudAvailability,
  RuntimePlacementTarget,
  RuntimeTargetOption,
  RuntimeTargetState,
} from '@shared/runtime-placement'
import { RUNTIME_TARGET_CLOUD_UNSUPPORTED } from '@shared/runtime-placement'
import type { ExecutorDescriptor } from '@shared/types'
import type { ComputerRecord } from '../storage/postgres/computer-store-types'

export interface PlacementCandidateSources {
  listComputersByOwner(ownerUserId: string): Promise<ComputerRecord[]> | ComputerRecord[]
  listVisibleExecutors(ownerUserId: string): ExecutorDescriptor[] | Promise<ExecutorDescriptor[]>
  getExecutor(executorId: string): ExecutorDescriptor | null
}

export interface PlacementCandidateSet {
  ownerUserId: string
  computers: ComputerRecord[]
  visibleExecutors: ExecutorDescriptor[]
  executorByComputerId: Map<string, ExecutorDescriptor | null>
}

export const loadPlacementCandidateSet = async (
  ownerUserId: string,
  sources: PlacementCandidateSources,
): Promise<PlacementCandidateSet> => {
  const [computers, visibleExecutors] = await Promise.all([
    Promise.resolve(sources.listComputersByOwner(ownerUserId)),
    Promise.resolve(sources.listVisibleExecutors(ownerUserId)),
  ])
  const executorsById = new Map(visibleExecutors.map((executor) => [executor.executorId, executor]))
  const executorByComputerId = new Map<string, ExecutorDescriptor | null>()
  for (const computer of computers) {
    executorByComputerId.set(computer.id, executorsById.get(computer.id) ?? sources.getExecutor(computer.id))
  }
  return {
    ownerUserId,
    computers,
    visibleExecutors,
    executorByComputerId,
  }
}

export const computerRuntimeTargetState = (
  computer: Pick<ComputerRecord, 'approvalStatus' | 'revokedAt'>,
  executor: Pick<ExecutorDescriptor, 'status'> | null | undefined,
): RuntimeTargetState => {
  if (computer.approvalStatus === 'revoked' || Boolean(computer.revokedAt)) {
    return 'revoked'
  }
  if (computer.approvalStatus === 'pending_approval') {
    return 'pending_approval'
  }
  if (computer.approvalStatus !== 'approved') {
    return 'revoked'
  }
  if (!executor || executor.status === 'disabled') {
    return 'not_set_up'
  }
  return executor.status === 'online' ? 'available' : 'offline'
}

export const executorRuntimeTargetState = (
  executor: Pick<ExecutorDescriptor, 'status'>,
): RuntimeTargetState => {
  if (executor.status === 'online') {
    return 'available'
  }
  if (executor.status === 'disabled') {
    return 'revoked'
  }
  if (executor.status === 'pairing') {
    return 'not_set_up'
  }
  return 'offline'
}

export const isSelectableRuntimeTargetState = (state: RuntimeTargetState): boolean => (
  state === 'available' || state === 'offline'
)

export const buildRuntimeTargetOptions = (params: {
  candidates: PlacementCandidateSet
  actorUserId: string
  cloud: RuntimeCloudAvailability
  currentTarget?: RuntimePlacementTarget | null
  thisComputerId?: string | null
}): RuntimeTargetOption[] => {
  const { candidates, actorUserId, cloud, currentTarget } = params
  const currentKind = currentTarget?.kind
  const thisComputerId = params.thisComputerId?.trim() || ''
  const options: RuntimeTargetOption[] = []

  options.push({
    target: { kind: 'cloud-headless' },
    label: 'Cloud',
    group: 'cloud',
    state: cloud.state === 'available' ? 'available' : 'unsupported',
    ...(cloud.state === 'available' ? {} : { reason: cloud.message || cloud.reason || 'pending_support' }),
    selectable: cloud.state === 'available',
    isCurrent: currentKind === 'cloud-headless',
  })

  const computerIds = new Set<string>()
  const availableComputerIds = new Set<string>()
  for (const computer of candidates.computers) {
    computerIds.add(computer.id)
    const executor = candidates.executorByComputerId.get(computer.id) ?? null
    const state = computerRuntimeTargetState(computer, executor)
    if (state === 'available') {
      availableComputerIds.add(computer.id)
    }
    options.push({
      target: { kind: 'computer', computerId: computer.id },
      label: computer.name,
      group: 'my-computers',
      state,
      ...(state === 'not_set_up' ? { reason: 'not_set_up' } : {}),
      ...(computer.platform ? { platform: computer.platform } : {}),
      isCurrent: currentKind === 'computer' && currentTarget?.kind === 'computer' && currentTarget.computerId === computer.id,
      isThisComputer: Boolean(thisComputerId && computer.id === thisComputerId),
      ownerUserId: computer.ownerUserId,
      allowAgentControl: computer.accessPolicy.allowAgentControl === true,
      selectable: isSelectableRuntimeTargetState(state),
    })
  }

  for (const executor of candidates.visibleExecutors) {
    if (computerIds.has(executor.executorId) && availableComputerIds.has(executor.executorId)) {
      continue
    }
    const state = executorRuntimeTargetState(executor)
    options.push({
      target: { kind: 'executor', executorId: executor.executorId },
      label: executor.name || executor.machineName || executor.executorId,
      group: executor.ownerUserId === actorUserId ? 'my-computers' : 'shared-executors',
      state,
      ...(state === 'not_set_up' ? { reason: 'not_set_up' } : {}),
      isCurrent: currentKind === 'executor' && currentTarget?.kind === 'executor' && currentTarget.executorId === executor.executorId,
      ownerUserId: executor.ownerUserId,
      selectable: isSelectableRuntimeTargetState(state),
    })
  }

  return options
}

export const buildCloudRuntimeOption = (
  cloud: RuntimeCloudAvailability,
  currentTarget?: RuntimePlacementTarget | null,
): RuntimeTargetOption => ({
  target: { kind: 'cloud-headless' },
  label: 'Cloud',
  group: 'cloud',
  state: cloud.state === 'available' ? 'available' : 'unsupported',
  ...(cloud.state === 'available' ? {} : { reason: cloud.message || cloud.reason || 'pending_support' }),
  selectable: cloud.state === 'available',
  isCurrent: currentTarget?.kind === 'cloud-headless',
})

const toBotPlacementExecutorStatus = (
  status: ExecutorDescriptor['status'] | undefined,
): BotPlacementNode['status'] => {
  if (status === 'online') return 'online'
  if (status === 'pairing' || status === 'paired') return 'starting'
  if (status === 'disabled') return 'revoked'
  return 'offline'
}

export const buildBotPlacementNodes = (candidates: PlacementCandidateSet): BotPlacementNode[] => {
  const nodes: BotPlacementNode[] = []

  for (const computer of candidates.computers) {
    const executor = candidates.executorByComputerId.get(computer.id) ?? null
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

  for (const executor of candidates.visibleExecutors) {
    // Executor and computer records share the executor id, but represent different
    // capabilities. Keep the executor projection even when a pending/revoked computer
    // record exists, so ordinary work can run on an eligible online worker without
    // treating the computer as approved for host control.
    const intakePaused = (executor as { intakePaused?: boolean }).intakePaused === true
    nodes.push({
      nodeId: executor.executorId,
      kind: 'executor',
      displayName: executor.name || executor.machineName || executor.executorId,
      ownerUserId: executor.ownerUserId,
      visibility: executor.visibility,
      status: toBotPlacementExecutorStatus(executor.status),
      ...(executor.capabilities ? { capabilities: executor.capabilities } : {}),
      ...(executor.executorSource ? { executorSource: executor.executorSource } : {}),
      ...(executor.managedBy ? { managedBy: executor.managedBy } : {}),
      ...(intakePaused ? { intakePaused: true } : {}),
    })
  }

  return nodes
}

export const pickFirstOnlineLocalExecutorId = (
  visibleExecutors: ReadonlyArray<Pick<ExecutorDescriptor, 'executorId' | 'status' | 'executorSource' | 'managedBy'> & { intakePaused?: boolean }>,
): string | null => {
  const match = visibleExecutors.find((executor) => (
    executor.status === 'online'
    && executor.intakePaused !== true
    && executor.executorSource !== 'managed-cloud'
    && executor.managedBy !== 'vibemux'
    && executor.managedBy !== 'wemux'
  ))
  return match?.executorId ?? null
}

export const buildRuntimeTargetOptionsForOwner = async (params: {
  ownerUserId: string
  sources: PlacementCandidateSources
  cloud?: RuntimeCloudAvailability
  currentTarget?: RuntimePlacementTarget | null
  thisComputerId?: string | null
}): Promise<{ candidates: PlacementCandidateSet; options: RuntimeTargetOption[] }> => {
  const candidates = await loadPlacementCandidateSet(params.ownerUserId, params.sources)
  const options = buildRuntimeTargetOptions({
    candidates,
    actorUserId: params.ownerUserId,
    cloud: params.cloud ?? RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    currentTarget: params.currentTarget ?? null,
    thisComputerId: params.thisComputerId ?? null,
  })
  return { candidates, options }
}
