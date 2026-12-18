// [INPUT]: Computer DTOs, approval status, access policy, and current owner user id.
// [OUTPUT]: Pure list partitioning, owner-only action availability, approval-code input normalization, and display labels.
// [POS]: Testable view-model logic for My Computers list/approval dialog and desktop host panel.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerApprovalStatus, ComputerDto } from '@shared/types'

export interface ComputerRowActions {
  isOwner: boolean
  canApprove: boolean
  canReject: boolean
  canOpenConsole: boolean
  canToggleRemoteDesktop: boolean
  canRevoke: boolean
  canShowPendingApproval: boolean
}

export interface PartitionedComputers {
  pending: ComputerDto[]
  active: ComputerDto[]
  inactive: ComputerDto[]
}

export const normalizeApprovalCodeInput = (value: string): string => (
  value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32)
)

export const canSubmitApprovalCode = (value: string, busy = false): boolean => (
  !busy && normalizeApprovalCodeInput(value).length > 0
)

export const getComputerRowActions = (
  computer: Pick<ComputerDto, 'ownerUserId' | 'approvalStatus' | 'controllable'>,
  viewerUserId: string | null | undefined,
): ComputerRowActions => {
  const isOwner = Boolean(viewerUserId && computer.ownerUserId === viewerUserId)
  if (!isOwner) {
    return {
      isOwner: false,
      canApprove: false,
      canReject: false,
      canOpenConsole: false,
      canToggleRemoteDesktop: false,
      canRevoke: false,
      canShowPendingApproval: false,
    }
  }
  const pending = computer.approvalStatus === 'pending_approval'
  return {
    isOwner: true,
    canApprove: pending,
    canReject: pending,
    canOpenConsole: computer.approvalStatus === 'approved' && computer.controllable,
    canToggleRemoteDesktop: computer.approvalStatus === 'approved',
    canRevoke: computer.approvalStatus !== 'revoked',
    canShowPendingApproval: pending,
  }
}

export const getComputerApprovalLabelKey = (status: ComputerApprovalStatus): string => {
  switch (status) {
    case 'pending_approval':
      return 'computers.status.pending'
    case 'approved':
      return 'computers.status.approved'
    case 'rejected':
      return 'computers.status.rejected'
    case 'revoked':
      return 'computers.status.revoked'
  }
}

export const getComputerApprovalTone = (status: ComputerApprovalStatus): 'success' | 'warning' | 'neutral' => {
  if (status === 'approved') return 'success'
  if (status === 'pending_approval') return 'warning'
  return 'neutral'
}

export const formatComputerPlatform = (
  computer: Pick<ComputerDto, 'platform'> & Partial<Pick<ComputerDto, 'os'>>,
): string => {
  const raw = (computer.platform || computer.os || '').trim().toLowerCase()
  if (raw === 'macos' || raw === 'darwin') return 'macOS'
  if (raw === 'windows' || raw === 'win32') return 'Windows'
  if (raw === 'linux') return 'Linux'
  return computer.platform || computer.os || '—'
}

export const formatComputerPlatformDetail = (
  computer: Pick<ComputerDto, 'platform' | 'osVersion' | 'arch'>,
): string => {
  const parts = [formatComputerPlatform(computer)]
  if (computer.osVersion?.trim()) parts.push(computer.osVersion.trim())
  if (computer.arch?.trim()) parts.push(computer.arch.trim())
  return parts.join(' · ')
}

const timeValue = (value: string | undefined): number => {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export const partitionComputers = (computers: ComputerDto[]): PartitionedComputers => {
  const pending = computers.filter((computer) => computer.approvalStatus === 'pending_approval')
  const active = computers
    .filter((computer) => computer.approvalStatus === 'approved')
    .sort((left, right) => {
      if (left.online !== right.online) return left.online ? -1 : 1
      return timeValue(right.updatedAt) - timeValue(left.updatedAt)
    })
  const inactive = computers
    .filter((computer) => computer.approvalStatus === 'rejected' || computer.approvalStatus === 'revoked')
    .sort((left, right) => timeValue(right.updatedAt) - timeValue(left.updatedAt))
  pending.sort((left, right) => timeValue(right.updatedAt) - timeValue(left.updatedAt))
  return { pending, active, inactive }
}

export const getComputerAvailabilitySummary = (
  computer: Pick<ComputerDto, 'approvalStatus' | 'online' | 'accessPolicy'>,
): 'online' | 'offline' | 'remoteDesktopDisabled' | 'notApproved' => {
  if (computer.approvalStatus !== 'approved') {
    return 'notApproved'
  }
  if (!computer.accessPolicy.allowRemoteDesktop) {
    return 'remoteDesktopDisabled'
  }
  return computer.online ? 'online' : 'offline'
}

export const hasPermissionWarning = (computer: ComputerDto): boolean => {
  const host = computer.capabilities.host
  if (!host) {
    return false
  }
  const screen = host.screen
  const input = host.input
  const permissionNeedsAttention = (permission: string) => permission === 'denied' || permission === 'unknown'
  return (!screen.available && permissionNeedsAttention(screen.permission))
    || (!input.available && permissionNeedsAttention(input.permission))
    || permissionNeedsAttention(screen.permission)
    || permissionNeedsAttention(input.permission)
}
