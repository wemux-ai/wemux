// [INPUT]: Worker persisted host state, feature flags, loopback host commands, and enroll results.
// [OUTPUT]: Double-opt-in host reporting state, capabilities snapshots, approval status mirror, and local host status.
// [POS]: Worker-side Computer host lifecycle gate for P1.1 (capture/input sidecar and tunnel stay in P1.2/P1.3).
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
import { buildHostCapabilities } from './host-capabilities'

const nowIso = () => new Date().toISOString()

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
    capabilities: host?.capabilities,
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
  return config.hostComputer?.capabilities ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
}

export const applyHostEnrollment = (response: ComputerEnrollExchangeResponse) => {
  const current = loadWorkerConfig()
  const existingHost = current.hostComputer
  const nextHost: WorkerHostLocalState = {
    enabled: existingHost?.enabled ?? false,
    computerId: response.computer.id,
    name: response.computer.name,
    approvalStatus: response.computer.approvalStatus,
    approvalCode: response.approvalCode,
    approvalCodeExpiresAt: response.approvalCodeExpiresAt,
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
  const nextHost: WorkerHostLocalState = {
    ...existingHost,
    approvalStatus,
    approvalCode: approvalStatus === 'pending_approval' ? existingHost.approvalCode : undefined,
    approvalCodeExpiresAt: approvalStatus === 'pending_approval' ? existingHost.approvalCodeExpiresAt : undefined,
    enabled: approvalStatus === 'revoked' || approvalStatus === 'rejected' ? false : existingHost.enabled,
    updatedAt: nowIso(),
  }
  return persistHostConfig({
    ...current,
    hostComputer: nextHost,
  })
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
