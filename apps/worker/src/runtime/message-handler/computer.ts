// [INPUT]: Control-plane Computer messages and current worker host/feature-flag config.
// [OUTPUT]: Worker host approval mirror, capability responses, and explicit session-open denial when inactive.
// [POS]: Worker message-dispatch boundary for Computer registry/host messages (P1.1; tunnel runtime is P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ControlPlaneToExecutorMessage } from '@shared/types'
import { loadWorkerConfig } from '../../core/config'
import { getWorkerVersion } from '../../core/app-root'
import { buildHostCapabilities } from '../../host/host-capabilities'
import {
  applyHostApprovalUpdated,
  isHostReportingActive,
} from '../../host/host-manager'
import type { ControlPlaneMessageHandlerParams } from './types'

export const handleComputerMessage = (
  message: ControlPlaneToExecutorMessage,
  params: ControlPlaneMessageHandlerParams,
) => {
  if (message.type === 'computer.approval.updated') {
    const current = params.getConfig()
    if (current.hostComputer?.computerId && current.hostComputer.computerId !== message.computerId) {
      return true
    }
    applyHostApprovalUpdated(message.approvalStatus, message.accessPolicy)
    params.setConfig(loadWorkerConfig())
    params.syncRuntimeState()
    return true
  }

  if (message.type === 'computer.host.capabilities.request') {
    const config = loadWorkerConfig()
    params.setConfig(config)
    if (!isHostReportingActive(config) || !config.executorId) {
      return true
    }
    const capabilities = config.hostComputer?.capabilities ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
    params.send({
      type: 'computer.host.capabilities',
      executorId: config.executorId,
      computerId: config.hostComputer?.computerId,
      capabilities,
      at: new Date().toISOString(),
    })
    return true
  }

  if (message.type === 'computer.desktop.session.open') {
    const config = loadWorkerConfig()
    const at = new Date().toISOString()
    if (!isHostReportingActive(config) || !config.executorId) {
      return true
    }
    // Native capture/input and host tunnel are implemented in P1.2/P1.3.
    params.send({
      type: 'computer.desktop.session.status',
      executorId: config.executorId,
      sessionId: message.sessionId,
      status: 'error',
      message: 'host_runtime_not_implemented',
      at,
    })
    return true
  }

  if (message.type === 'computer.desktop.session.close') {
    const config = loadWorkerConfig()
    if (!config.executorId) {
      return true
    }
    params.send({
      type: 'computer.desktop.session.status',
      executorId: config.executorId,
      sessionId: message.sessionId,
      status: 'closed',
      message: message.reason,
      at: message.at,
    })
    return true
  }

  return false
}
