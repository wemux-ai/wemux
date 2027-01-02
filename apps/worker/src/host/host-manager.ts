// [INPUT]: Worker persisted host state, feature flags, loopback host commands, and enroll results.
// [OUTPUT]: Double-opt-in host reporting state, capabilities snapshots, approval status mirror, and local host status.
// [POS]: Worker-side Computer host lifecycle gate (double opt-in, capability reporting, session runtime wiring, local host status).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerAccessPolicy,
  ComputerApprovalStatus,
  ComputerEnrollExchangeResponse,
  ComputerHostCapabilities,
  WorkerConfig,
  WorkerHostLocalState,
  WorkerHostStatusResponse,
} from '@shared/types'
import { loadWorkerConfig, saveWorkerConfig } from '../core/config'
import { getWorkerVersion } from '../core/app-root'
import { getWorkerRuntimeState, updateWorkerRuntimeState } from '../core/runtime-state'
import type { HostDriver, HostPermissionName } from './drivers/types'
import { buildHostCapabilities } from './host-capabilities'
import {
  HostRuntime,
  type HostSessionOpenMessage,
  type HostSessionStatusSender,
} from './host-runtime'

const nowIso = () => new Date().toISOString()

const persistHostCapabilities = (capabilities: ComputerHostCapabilities) => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost) {
    return current
  }
  if (JSON.stringify(existingHost.capabilities ?? null) === JSON.stringify(capabilities)) {
    return current
  }
  return persistHostConfig({
    ...current,
    hostComputer: {
      ...existingHost,
      capabilities,
      updatedAt: existingHost.updatedAt ?? nowIso(),
    },
  })
}

export const hostRuntime = new HostRuntime({
  getConfig: () => loadWorkerConfig(),
  getVersion: () => getWorkerVersion(),
  onCapabilities: (capabilities) => {
    persistHostCapabilities(capabilities)
  },
  onLog: (message, details) => {
    console.log('[host-runtime]', message, details ? JSON.stringify(details) : '')
  },
})

export const getHostRuntime = () => hostRuntime

/**
 * Agent computer tools are supported on the fake driver (CI/dev proof) and on the
 * P1.3 macOS native sidecar driver when its sidecar binary is available.
 * The darwin driver reports itself as `darwin-sidecar`; accept the legacy `darwin` alias too.
 */
export const isSupportedComputerToolHostDriver = (driver: HostDriver | null | undefined) => {
  if (!driver || !driver.isAvailable()) {
    return false
  }
  return driver.name === 'fake' || driver.name === 'darwin' || driver.name === 'darwin-sidecar'
}

export const isHostComputerToolDriverAvailable = () => isSupportedComputerToolHostDriver(hostRuntime.getDriver())

const getActiveConfig = () => getWorkerRuntimeState().config ?? loadWorkerConfig()

const persistHostConfig = (next: WorkerConfig) => {
  saveWorkerConfig(next)
  updateWorkerRuntimeState({
    config: next,
    paired: Boolean(next.executorId && next.executorToken),
    executorId: next.executorId,
    featureFlags: next.featureFlags,
  })
  return next
}

export const isHostFeatureFlagEnabled = (config: WorkerConfig) => {
  return config.featureFlags?.hostComputer === true
}

export const isHostLocallyEnabled = (config: WorkerConfig) => {
  return config.hostComputer?.enabled === true && !config.hostComputer.emergencyStoppedAt
}

export const isHostReportingActive = (config: WorkerConfig = getActiveConfig()) => {
  return isHostFeatureFlagEnabled(config)
    && isHostLocallyEnabled(config)
    && Boolean(config.hostComputer?.computerId)
    && Boolean(config.executorId && config.executorToken)
}

export const buildHostStatus = (config: WorkerConfig = getActiveConfig()): WorkerHostStatusResponse => {
  const runtime = getWorkerRuntimeState()
  const host = config.hostComputer
  const hostRuntimeStatus = hostRuntime.getStatus()
  const capabilities = host?.capabilities ?? hostRuntimeStatus.capabilities
  return {
    hostEnabled: isHostLocallyEnabled(config),
    featureFlagEnabled: isHostFeatureFlagEnabled(config),
    reportingActive: isHostReportingActive(config),
    paired: Boolean(config.executorId && config.executorToken),
    connected: runtime.connected,
    executorId: config.executorId,
    computerId: host?.computerId,
    name: host?.name,
    approvalStatus: host?.approvalStatus,
    approvalCode: host?.approvalCode,
    approvalCodeExpiresAt: host?.approvalCodeExpiresAt,
    capabilities,
    permissions: hostRuntimeStatus.permissions ?? (capabilities ? {
      screenRecording: capabilities.screen.permission,
      accessibility: capabilities.input.permission,
    } : undefined),
    driver: hostRuntimeStatus.driver,
    sidecarAvailable: hostRuntimeStatus.sidecarAvailable,
    activeSessionId: hostRuntimeStatus.activeSessionId,
    remoteControlActive: hostRuntimeStatus.remoteControlActive,
    emergencyStoppedAt: host?.emergencyStoppedAt,
    updatedAt: host?.updatedAt,
  }
}

export const buildHostReportCapabilities = (
  config: WorkerConfig = getActiveConfig(),
): ComputerHostCapabilities | undefined => {
  if (!isHostReportingActive(config)) {
    return undefined
  }
  return hostRuntime.getCapabilitiesSnapshot()
    ?? config.hostComputer?.capabilities
    ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
}

export const buildWorkerReportedCapabilities = (
  config: WorkerConfig = getActiveConfig(),
): string[] => {
  const base = Array.isArray(config.capabilities) ? config.capabilities : []
  const extras: string[] = []
  if (isHostReportingActive(config) && isHostComputerToolDriverAvailable()) {
    extras.push('host.computer', 'experimental.computerUse')
  }
  return Array.from(new Set([...base, ...extras]))
}

export const buildEnrollmentReportedCapabilities = (
  config: WorkerConfig = getActiveConfig(),
): string[] => {
  const base = Array.isArray(config.capabilities) ? config.capabilities : []
  const hostOptIn = config.hostComputer?.enabled === true
    || Boolean(config.hostComputer?.computerId)
    || config.featureFlags?.hostComputer === true
  const extras = hostOptIn && isHostComputerToolDriverAvailable()
    ? ['host.computer', 'experimental.computerUse']
    : []
  return Array.from(new Set([...base, ...extras]))
}

export const applyHostEnrollment = (response: ComputerEnrollExchangeResponse) => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  const approvalStatus = response.computer.approvalStatus === 'pending_approval'
    ? 'approved'
    : response.computer.approvalStatus
  const nextHost: WorkerHostLocalState = {
    enabled: existingHost?.enabled ?? false,
    computerId: response.computer.id,
    name: response.computer.name,
    approvalStatus,
    approvalCode: undefined,
    approvalCodeExpiresAt: undefined,
    capabilities: response.computer.capabilities.host ?? existingHost?.capabilities,
    emergencyStoppedAt: undefined,
    updatedAt: nowIso(),
  }
  return persistHostConfig({
    ...current,
    executorId: response.executorId,
    executorToken: response.executorToken,
    executorName: response.computer.name,
    hostComputer: nextHost,
  })
}

export const applyHostApprovalUpdated = (
  approvalStatus: ComputerApprovalStatus,
  _accessPolicy?: ComputerAccessPolicy,
) => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost) {
    return current
  }
  // Computers are approved by default now; legacy pending updates are normalized
  // to approved so old devices do not stay stuck behind the removed approval gate.
  const normalizedStatus: ComputerApprovalStatus = approvalStatus === 'pending_approval' ? 'approved' : approvalStatus
  const nextHost: WorkerHostLocalState = {
    ...existingHost,
    approvalStatus: normalizedStatus,
    approvalCode: undefined,
    approvalCodeExpiresAt: undefined,
    enabled: normalizedStatus === 'revoked' || normalizedStatus === 'rejected' ? false : existingHost.enabled,
    updatedAt: nowIso(),
  }
  const next = persistHostConfig({
    ...current,
    hostComputer: nextHost,
  })
  if (normalizedStatus === 'revoked' || normalizedStatus === 'rejected') {
    void hostRuntime.stopAll(normalizedStatus === 'revoked' ? 'computer_revoked' : 'computer_rejected', {
      notify: true,
      status: 'closed',
    })
  }
  return next
}

export const applyRotatedApprovalCode = (approvalCode: string, expiresAt: string) => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost) {
    return current
  }
  return persistHostConfig({
    ...current,
    hostComputer: {
      ...existingHost,
      approvalCode,
      approvalCodeExpiresAt: expiresAt,
      approvalStatus: 'pending_approval',
      updatedAt: nowIso(),
    },
  })
}

export const enableHostLocally = () => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost?.computerId) {
    return null
  }
  const capabilities = existingHost.capabilities ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
  return persistHostConfig({
    ...current,
    hostComputer: {
      ...existingHost,
      enabled: true,
      capabilities,
      emergencyStoppedAt: undefined,
      updatedAt: nowIso(),
    },
  })
}

export const emergencyStopHostLocally = () => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost) {
    return current
  }
  const stoppedAt = nowIso()
  return persistHostConfig({
    ...current,
    hostComputer: {
      ...existingHost,
      enabled: false,
      emergencyStoppedAt: stoppedAt,
      updatedAt: stoppedAt,
    },
  })
}

export const clearHostStateLocally = () => {
  const current = loadWorkerConfig()
  const { hostComputer: _hostComputer, ...rest } = current
  void hostRuntime.stopAll('unpaired', { notify: false })
  return persistHostConfig(rest)
}

export const refreshHostCapabilitiesLocally = () => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  if (!existingHost) {
    return null
  }
  return persistHostConfig({
    ...current,
    hostComputer: {
      ...existingHost,
      capabilities: buildHostCapabilities({ hostVersion: getWorkerVersion() }),
      updatedAt: nowIso(),
    },
  })
}

export const refreshHostCapabilitiesFromRuntime = async () => {
  return hostRuntime.probeCapabilities({ persist: true })
}

export const refreshHostPermissionsFromRuntime = async () => {
  return hostRuntime.refreshPermissions()
}

export const promptHostPermissionFromRuntime = async (permission: HostPermissionName) => {
  return hostRuntime.promptPermission(permission)
}

export const getActiveHostRemoteControlHolder = () => hostRuntime.getActiveControlHolder()

export const openHostSessionFromControlPlane = async (
  message: HostSessionOpenMessage,
  sendStatus?: HostSessionStatusSender,
) => {
  return hostRuntime.openSession(message, { sendStatus })
}

export const closeHostSessionFromControlPlane = async (sessionId: string, reason?: string) => {
  return hostRuntime.closeSession(sessionId, { notify: false, reason })
}

export const stopHostRuntime = async (
  reason: string,
  options: { notify?: boolean; status?: 'closed' | 'error' } = {},
) => {
  await hostRuntime.stopAll(reason, options)
}

export const disposeHostRuntime = async () => {
  await hostRuntime.dispose()
}
