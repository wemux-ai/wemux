// [INPUT]: Control-plane Computer messages, worker host/feature-flag config, and host runtime.
// [OUTPUT]: Worker host approval mirror, capability responses, session open/close routing, and fail-closed denial when inactive.
// [POS]: Worker message-dispatch boundary for Computer registry/host/desktop-session messages (P1.1-P1.3).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ControlPlaneToExecutorMessage } from '@shared/types'
import { loadWorkerConfig } from '../../core/config'
import { getWorkerVersion } from '../../core/app-root'
import { buildHostCapabilities } from '../../host/host-capabilities'
import {
  applyHostApprovalUpdated,
  closeHostSessionFromControlPlane,
  isHostReportingActive,
  openHostSessionFromControlPlane,
  refreshHostCapabilitiesFromRuntime,
} from '../../host/host-manager'
import type { ControlPlaneMessageHandlerParams } from './types'

const logComputerMessageError = (stage: string, error: unknown) => {
  console.warn('[worker-computer]', stage, error instanceof Error ? error.message : String(error))
}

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
    const executorId = config.executorId
    const computerId = config.hostComputer?.computerId
    void refreshHostCapabilitiesFromRuntime()
      .then((capabilities) => {
        const latest = loadWorkerConfig()
        params.setConfig(latest)
        params.syncRuntimeState()
        params.send({
          type: 'computer.host.capabilities',
          executorId: latest.executorId ?? executorId,
          computerId: latest.hostComputer?.computerId ?? computerId,
          capabilities,
          at: new Date().toISOString(),
        })
      })
      .catch((error) => {
        logComputerMessageError('capabilities.request failed', error)
        const fallback = config.hostComputer?.capabilities
          ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
        params.send({
          type: 'computer.host.capabilities',
          executorId,
          computerId,
          capabilities: fallback,
          at: new Date().toISOString(),
        })
      })
    return true
  }

  if (message.type === 'computer.desktop.session.open') {
    const config = loadWorkerConfig()
    params.setConfig(config)
    const executorId = config.executorId
    if (!isHostReportingActive(config) || !executorId) {
      if (executorId) {
        params.send({
          type: 'computer.desktop.session.status',
          executorId,
          sessionId: message.sessionId,
          status: 'error',
          message: 'host_disabled',
          at: new Date().toISOString(),
        })
      }
      return true
    }
    const sendStatus: Parameters<typeof openHostSessionFromControlPlane>[1] = (status, detail) => {
      params.send({
        type: 'computer.desktop.session.status',
        executorId,
        sessionId: message.sessionId,
        status,
        ...(detail ? { message: detail } : {}),
        at: new Date().toISOString(),
      })
    }
    void openHostSessionFromControlPlane(message, sendStatus).catch((error) => {
      logComputerMessageError('desktop session open failed', error)
      sendStatus('error', error instanceof Error ? error.message : 'host_session_open_failed')
    })
    return true
  }

  if (message.type === 'computer.desktop.session.close') {
    const config = loadWorkerConfig()
    const executorId = config.executorId
    if (!executorId) {
      return true
    }
    void closeHostSessionFromControlPlane(message.sessionId, message.reason)
      .catch((error) => {
        logComputerMessageError('desktop session close failed', error)
      })
      .finally(() => {
        params.send({
          type: 'computer.desktop.session.status',
          executorId,
          sessionId: message.sessionId,
          status: 'closed',
          message: message.reason,
          at: message.at,
        })
      })
    return true
  }

  return false
}
