// [INPUT]: Executor records, linked computer DTOs, workspace filter, and managed-cloud start capability.
// [OUTPUT]: Pure unified node-list filtering, managed-cloud lifecycle labels, and quick-action availability.
// [POS]: Testable view-model logic for the unified node list and Remote Terminal / Remote Desktop actions.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerDto, ExecutorRecord } from '@shared/types'
import type { CollaborationWorkspace } from '../../lib/api'
import { resolveManagedCloudLifecycleStateForDisplay } from '../../lib/managed-cloud-executor'

export const findLinkedComputer = (
  computers: readonly ComputerDto[],
  executorId: string,
): ComputerDto | null => (
  computers.find((computer) => computer.executorId === executorId || computer.id === executorId) ?? null
)

export const resolveManagedCloudLifecycleState = resolveManagedCloudLifecycleStateForDisplay

export const isManagedCloudExecutorRecord = (
  executor: Pick<ExecutorRecord, 'executorSource' | 'managedBy'>,
) => (
  executor.executorSource === 'managed-cloud' || executor.managedBy === 'vibemux'
)

export const filterUnifiedExecutorList = (params: {
  executors: ExecutorRecord[]
  filterWorkspaceId?: string
  workspaces: CollaborationWorkspace[]
}) => {
  if (!params.filterWorkspaceId) {
    return params.executors
  }

  const targetWorkspace = params.workspaces.find((workspace) => workspace.id === params.filterWorkspaceId)
  if (!targetWorkspace?.activeExecutorNodeId) {
    return []
  }

  return params.executors.filter((executor) => executor.executorId === targetWorkspace.activeExecutorNodeId)
}

export const filterExecutorNodeList = filterUnifiedExecutorList

export const resolveManagedCloudLifecycleBadge = (
  executor: Pick<ExecutorRecord, 'status' | 'managedCloudLifecycle'>,
) => {
  const state = resolveManagedCloudLifecycleStateForDisplay(executor)
  if (!state) {
    return null
  }

  if (state === 'active') {
    return { state, zh: '运行中', en: 'Active' }
  }
  if (state === 'auto-stopped') {
    return { state, zh: '自动停止', en: 'Auto-stopped' }
  }
  if (state === 'stopped') {
    return { state, zh: '已停止', en: 'Stopped' }
  }
  return { state, zh: state, en: state }
}

export const resolveExecutorQuickActions = (params: {
  executor: Pick<ExecutorRecord, 'executorId' | 'status' | 'capabilities' | 'executorSource' | 'managedBy'>
  linkedComputer?: Pick<ComputerDto, 'id' | 'approvalStatus' | 'accessPolicy' | 'online' | 'controllable'> | null
  canStartManagedCloud?: boolean
}) => {
  const isManagedCloud = isManagedCloudExecutorRecord(params.executor)
  const isOnline = params.executor.status === 'online'
  const canOpenTerminal = isOnline
  const canWakeManagedCloud = !isOnline && isManagedCloud && Boolean(params.canStartManagedCloud)
  const hasComputerCapability = params.executor.capabilities.includes('host.computer')
  const linkedComputer = params.linkedComputer ?? null
  const remoteDesktopComputerId = linkedComputer?.id
    || (hasComputerCapability ? params.executor.executorId : '')
  const showRemoteDesktop = Boolean(
    remoteDesktopComputerId
    && (linkedComputer ? linkedComputer.approvalStatus === 'approved' : hasComputerCapability),
  )
  const canOpenRemoteDesktop = showRemoteDesktop && Boolean(
    linkedComputer
      ? linkedComputer.online
        && linkedComputer.approvalStatus === 'approved'
        && linkedComputer.accessPolicy.allowRemoteDesktop
      : isOnline,
  )

  return {
    isManagedCloud,
    isOnline,
    canOpenTerminal,
    canWakeManagedCloud,
    showRemoteDesktop,
    canOpenRemoteDesktop,
    remoteDesktopComputerId,
  }
}
