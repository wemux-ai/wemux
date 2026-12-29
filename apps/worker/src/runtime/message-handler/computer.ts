// [INPUT]: Control-plane Computer messages, worker host/feature-flag config, and host runtime.
// [OUTPUT]: Worker host approval mirror, capability responses, session open/close routing, lease guard state, and executor.computer.request results.
// [POS]: Worker message-dispatch boundary for Computer registry/host/desktop-session/Agent tools (P1.1-P1.3, P2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ControlPlaneToExecutorMessage } from '@shared/types'
import { loadWorkerConfig } from '../../core/config'
import { getWorkerVersion } from '../../core/app-root'
import { buildHostCapabilities } from '../../host/host-capabilities'
import {
  applyHostApprovalUpdated,
  closeHostSessionFromControlPlane,
  isHostReportingActive,
  isHostComputerToolDriverAvailable,
  openHostSessionFromControlPlane,
  refreshHostCapabilitiesFromRuntime,
} from '../../host/host-manager'
import {
  clearHostComputerRuntime,
  getActiveHostComputerController,
  getHostComputerController,
} from '../../host/computer/runtime'
import type { ControlPlaneMessageHandlerParams } from './types'

const logComputerMessageError = (stage: string, error: unknown) => {
  console.warn('[worker-computer]', stage, error instanceof Error ? error.message : String(error))
}

const sendComputerResponse = (
  params: ControlPlaneMessageHandlerParams,
  input: {
    executorId: string
    requestId: string
    ok: boolean
    actionId: string
    result?: unknown
    error?: unknown
    actionEvents?: unknown
  },
) => {
  params.send({
    type: 'executor.computer.response',
    executorId: input.executorId,
    requestId: input.requestId,
    ok: input.ok,
    actionId: input.actionId,
    ...(input.result ? { result: input.result as import('@shared/types').ComputerToolResult } : {}),
    ...(input.error ? { error: input.error as import('@shared/types').ComputerToolError } : {}),
    ...(Array.isArray(input.actionEvents) && input.actionEvents.length > 0
      ? { actionEvents: input.actionEvents as import('@shared/types').ComputerActionEvent[] }
      : {}),
    at: new Date().toISOString(),
  })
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
    if (message.approvalStatus === 'revoked' || message.approvalStatus === 'rejected') {
      clearHostComputerRuntime(message.approvalStatus === 'revoked' ? 'approval_revoked' : 'approval_rejected')
    }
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

  if (message.type === 'executor.host-control.lease.state') {
    const config = loadWorkerConfig()
    if (config.hostComputer?.computerId && config.hostComputer.computerId !== message.computerId) {
      return true
    }
    if (!isHostReportingActive(config)) {
      return true
    }
    const controller = getActiveHostComputerController(config)
      ?? getHostComputerController(config, { computerId: message.computerId })
    controller.applyLeaseState({
      status: message.status,
      leaseId: message.leaseId,
      generation: message.generation,
      epoch: message.epoch,
      holderActorType: message.holder?.actorType,
      holderActorId: message.holder?.actorId,
      expiresAt: message.expiresAt,
      reason: message.reason,
    })
    return true
  }

  if (message.type === 'executor.computer.request') {
    const config = loadWorkerConfig()
    params.setConfig(config)
    const executorId = config.executorId
    if (!executorId || message.executorId !== executorId) {
      return true
    }
    if (!isHostReportingActive(config)) {
      sendComputerResponse(params, {
        executorId,
        requestId: message.requestId,
        ok: false,
        actionId: `rejected-${message.requestId}`,
        error: {
          code: 'feature_disabled',
          message: '电脑宿主功能未开启或未获批准。',
        },
      })
      return true
    }
    if (!isHostComputerToolDriverAvailable()) {
      sendComputerResponse(params, {
        executorId,
        requestId: message.requestId,
        ok: false,
        actionId: `rejected-${message.requestId}`,
        error: {
          code: 'unsupported_platform',
          message: '当前节点尚未安装电脑原生驱动。',
        },
      })
      return true
    }
    const hostComputerId = config.hostComputer?.computerId
    if (message.call.computerId !== hostComputerId) {
      sendComputerResponse(params, {
        executorId,
        requestId: message.requestId,
        ok: false,
        actionId: `rejected-${message.requestId}`,
        error: {
          code: 'computer_owner_mismatch',
          message: '请求目标电脑与当前宿主不匹配。',
        },
      })
      return true
    }
    const controller = getHostComputerController(config, { computerId: hostComputerId })
    void controller.handleRequest(message).then((result) => {
      sendComputerResponse(params, {
        executorId,
        requestId: message.requestId,
        ok: result.ok,
        actionId: result.actionId,
        result: result.result,
        error: result.error,
        actionEvents: result.events,
      })
    }).catch((error) => {
      sendComputerResponse(params, {
        executorId,
        requestId: message.requestId,
        ok: false,
        actionId: `failed-${message.requestId}`,
        error: {
          code: 'action_failed',
          message: error instanceof Error ? error.message : '电脑操作执行失败。',
        },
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
