// [INPUT]: Local host status driver/os hints and normalized screen-recording/accessibility permission states.
// [OUTPUT]: Derived macOS permission onboarding state: applicable flag, ordered steps, completion, and restart/reauthorization guidance flags.
// [POS]: Pure onboarding state for ComputerHostLocalPanel; no DOM or native calls.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerPermissionState } from '@shared/types'

export type HostPermissionGuidePermission = 'screenRecording' | 'accessibility'

export interface HostPermissionGuideInput {
  screenRecording?: ComputerPermissionState | string
  accessibility?: ComputerPermissionState | string
  driver?: string
  osFamily?: string
}

export interface HostPermissionGuideStep {
  permission: HostPermissionGuidePermission
  state: ComputerPermissionState
  completed: boolean
  canRequestAuthorization: boolean
  canOpenSettings: boolean
}

export interface HostPermissionOnboarding {
  applicable: boolean
  allGranted: boolean
  steps: HostPermissionGuideStep[]
  missing: HostPermissionGuidePermission[]
  showsRestartHint: boolean
  showsReauthorizationNotice: boolean
}

const normalizeState = (value: unknown): ComputerPermissionState => (
  value === 'granted' || value === 'denied' || value === 'unknown' || value === 'not_applicable'
    ? value
    : 'unknown'
)

export const isMacHostComputerStatus = (input: { driver?: string; osFamily?: string }): boolean => {
  const driver = (input.driver ?? '').trim().toLowerCase()
  return driver === 'darwin'
    || driver === 'darwin-sidecar'
    || (input.osFamily ?? '').trim().toLowerCase() === 'macos'
    || (input.osFamily ?? '').trim().toLowerCase() === 'darwin'
}

export const buildHostPermissionOnboarding = (input: HostPermissionGuideInput): HostPermissionOnboarding => {
  const applicable = isMacHostComputerStatus(input)
  const steps: HostPermissionGuideStep[] = (['screenRecording', 'accessibility'] as const).map((permission) => {
    const state = normalizeState(input[permission])
    const completed = state === 'granted' || state === 'not_applicable'
    return {
      permission,
      state,
      completed,
      canRequestAuthorization: applicable,
      canOpenSettings: applicable,
    }
  })
  const missing = steps.filter((step) => !step.completed).map((step) => step.permission)
  const allGranted = missing.length === 0
  return {
    applicable,
    allGranted,
    steps,
    missing,
    showsRestartHint: applicable && !allGranted,
    showsReauthorizationNotice: applicable,
  }
}
