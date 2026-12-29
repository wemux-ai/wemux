// [INPUT]: Electron desktop bridge (host status/enroll/approve code), owner Computer APIs, and experimental settings API.
// [OUTPUT]: Reusable "this computer" status/enroll/approve/enable-worker actions plus hostComputer flag enabling.
// [POS]: Web-side desktop login-as-client loop (Phase 1.5) used by global auto-enroll and organization runtime-target settings.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { UserExperimentalSettings } from '@shared/user-experimental-settings'
import type { WorkerHostStatusResponse } from '@shared/types'
import { api } from './api'
import {
  enableComputerHostNative,
  enrollComputerHostNative,
  getComputerHostNativeApprovalCode,
  getComputerHostNativeStatus,
  invokeNativeShell,
  isDesktopNativeClient,
} from './native-client'
import { notifyExperimentalSettingsChanged } from './use-experimental-settings'

export interface DesktopComputerActionResult {
  ok: boolean
  status?: WorkerHostStatusResponse | null
  error?: string
}

export const ensureDesktopLocalWorker = async (): Promise<{ running?: boolean; reason?: string } | null> => {
  if (!isDesktopNativeClient()) {
    return null
  }
  try {
    return await invokeNativeShell<{ running?: boolean; reason?: string }>('ensure_local_worker')
  } catch {
    return null
  }
}

export const readDesktopComputerHostStatus = async (): Promise<WorkerHostStatusResponse | null> => {
  if (!isDesktopNativeClient()) {
    return null
  }
  const result = await getComputerHostNativeStatus()
  return result.ok ? (result.data ?? null) : null
}

export const enableHostComputerFlag = async (
  settings: UserExperimentalSettings,
): Promise<UserExperimentalSettings> => {
  if (settings.hostComputer) {
    return settings
  }
  const response = await api.saveMyExperimentalSettings({ ...settings, hostComputer: true })
  notifyExperimentalSettingsChanged()
  return response.settings
}

export const registerThisComputer = async (options?: {
  settings?: UserExperimentalSettings
  ensureWorker?: boolean
}): Promise<DesktopComputerActionResult> => {
  if (!isDesktopNativeClient()) {
    return { ok: false, error: 'desktop client unavailable' }
  }
  try {
    if (options?.ensureWorker !== false) {
      await ensureDesktopLocalWorker()
    }
    if (options?.settings) {
      await enableHostComputerFlag(options.settings)
    }
    const before = await getComputerHostNativeStatus()
    if (!before.ok) {
      return { ok: false, error: before.error || 'local worker unavailable' }
    }
    if (before.data?.computerId) {
      return { ok: true, status: before.data }
    }
    const desktopBridge = (typeof window !== 'undefined'
      ? (window as unknown as { __WEMUX_DESKTOP__?: { platform?: string } }).__WEMUX_DESKTOP__
      : undefined)
    const platform = desktopBridge?.platform || undefined
    const enrollment = await api.createComputerEnrollment(platform ? { platform } : {})
    const enrolled = await enrollComputerHostNative({ enrollmentCode: enrollment.code })
    if (!enrolled.ok) {
      return { ok: false, error: enrolled.error || 'enroll failed' }
    }
    const status = await readDesktopComputerHostStatus()
    return { ok: true, status }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export const approveThisComputer = async (): Promise<DesktopComputerActionResult> => {
  if (!isDesktopNativeClient()) {
    return { ok: false, error: 'desktop client unavailable' }
  }
  try {
    const status = await readDesktopComputerHostStatus()
    const computerId = status?.computerId?.trim() || ''
    if (!computerId) {
      return { ok: false, error: 'computer id unavailable' }
    }
    let approvalCode = status?.approvalCode?.trim() || ''
    if (!approvalCode) {
      const codeResult = await getComputerHostNativeApprovalCode()
      approvalCode = codeResult.ok ? (codeResult.data?.approvalCode?.trim() || '') : ''
    }
    if (!approvalCode) {
      return { ok: false, error: 'approval code unavailable' }
    }
    await api.approveComputer(computerId, { approvalCode, allowRemoteDesktop: true })
    const nextStatus = await readDesktopComputerHostStatus()
    return { ok: true, status: nextStatus }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export const startDesktopHostSharing = async (): Promise<DesktopComputerActionResult> => {
  if (!isDesktopNativeClient()) {
    return { ok: false, error: 'desktop client unavailable' }
  }
  try {
    await ensureDesktopLocalWorker()
    const result = await enableComputerHostNative()
    if (!result.ok) {
      return { ok: false, error: result.error || 'enable failed' }
    }
    const status = await readDesktopComputerHostStatus()
    return { ok: true, status: status ?? result.data ?? null }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
