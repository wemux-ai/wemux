// [INPUT]: Driver permission snapshots and host platform.
// [OUTPUT]: Normalized permission summaries plus settings-deep-link guidance for screen recording and accessibility.
// [POS]: Worker-side permission self-check boundary; UI rendering and OS deep links stay in the desktop/web shells.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerPermissionState } from '@shared/types'
import type { HostPermissionName, HostPermissionSnapshot } from './drivers/types'

export type { HostPermissionName } from './drivers/types'

export interface HostPermissionGuidanceItem {
  permission: HostPermissionName
  state: ComputerPermissionState
  required: true
  settingsTarget: HostPermissionName
  platform: NodeJS.Platform
  settingsSupported: boolean
  message: string
}

export interface HostPermissionSummary {
  screenRecording: ComputerPermissionState
  accessibility: ComputerPermissionState
  screenRecordingGranted: boolean
  accessibilityGranted: boolean
  allGranted: boolean
  missing: HostPermissionName[]
}

const PERMISSION_STATES = new Set<ComputerPermissionState>([
  'granted',
  'denied',
  'unknown',
  'not_applicable',
])

export const normalizeHostPermissionState = (value: unknown): ComputerPermissionState => {
  return typeof value === 'string' && PERMISSION_STATES.has(value as ComputerPermissionState)
    ? value as ComputerPermissionState
    : 'unknown'
}

export const normalizeHostPermissionSnapshot = (input: Partial<HostPermissionSnapshot> | null | undefined): HostPermissionSnapshot => ({
  screenRecording: normalizeHostPermissionState(input?.screenRecording),
  accessibility: normalizeHostPermissionState(input?.accessibility),
})

export const isPermissionSettingsTargetSupported = (
  permission: HostPermissionName,
  platform: NodeJS.Platform = process.platform,
) => {
  if (platform === 'darwin') {
    return true
  }
  if (platform === 'win32') {
    return permission === 'screenRecording'
  }
  return false
}

export const buildHostPermissionGuidance = (params: {
  permissions: Partial<HostPermissionSnapshot>
  platform?: NodeJS.Platform
}): HostPermissionGuidanceItem[] => {
  const platform = params.platform ?? process.platform
  const permissions = normalizeHostPermissionSnapshot(params.permissions)
  return (['screenRecording', 'accessibility'] as const).map((permission) => {
    const state = permissions[permission]
    const label = permission === 'screenRecording' ? 'Screen Recording' : 'Accessibility'
    return {
      permission,
      state,
      required: true,
      settingsTarget: permission,
      platform,
      settingsSupported: isPermissionSettingsTargetSupported(permission, platform),
      message: state === 'granted'
        ? `${label} permission is granted.`
        : `Grant ${label} permission in system settings before remote desktop can work.`,
    }
  })
}

export const summarizeHostPermissions = (permissions: Partial<HostPermissionSnapshot>): HostPermissionSummary => {
  const normalized = normalizeHostPermissionSnapshot(permissions)
  const missing: HostPermissionName[] = []
  if (normalized.screenRecording !== 'granted') {
    missing.push('screenRecording')
  }
  if (normalized.accessibility !== 'granted') {
    missing.push('accessibility')
  }
  return {
    ...normalized,
    screenRecordingGranted: normalized.screenRecording === 'granted',
    accessibilityGranted: normalized.accessibility === 'granted',
    allGranted: missing.length === 0,
    missing,
  }
}
