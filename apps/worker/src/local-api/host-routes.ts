// [INPUT]: Loopback worker local API host requests (state-changing writes pass the shared write-auth guard), active computer lease state, and host/enroll client helpers.
// [OUTPUT]: Local-only /api/host/* endpoints: enroll, status (including active control holder), rotate, enable, stop, unpair, emergency-stop; cross-origin/simple/non-loopback writes fail closed with 403 before mutation.
// [POS]: Worker local host control boundary; never exposed to non-loopback sources (P1.1/P2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type http from 'node:http'
import type { ComputerHostEnrollLocalRequest, WorkerHostStatusResponse } from '@shared/types'
import { getWorkerVersion } from '../core/app-root'
import { clearWorkerPairing, loadWorkerConfig } from '../core/config'
import { getWorkerRuntimeState, updateWorkerRuntimeState } from '../core/runtime-state'
import {
  enrollComputerWithControlPlane,
  rotateComputerApprovalCodeWithControlPlane,
  unpairComputerFromControlPlane,
} from '../control-plane/computer-enroll-client'
import { RequestJsonError } from '../control-plane/request-json'
import { disconnectWorkerControlPlane, reconnectWorkerControlPlane } from '../runtime/daemon'
import { buildHostCapabilities } from '../host/host-capabilities'
import { clearHostComputerRuntime, getActiveHostComputerController } from '../host/computer/runtime'
import {
  applyHostEnrollment,
  applyRotatedApprovalCode,
  buildEnrollmentReportedCapabilities,
  buildHostStatus,
  clearHostStateLocally,
  emergencyStopHostLocally,
  enableHostLocally,
  refreshHostCapabilitiesFromRuntime,
  stopHostRuntime,
} from '../host/host-manager'
import {
  authorizeLocalWorkerWriteRequest,
  isLoopbackLocalRequest,
  isStateChangingLocalApiMethod,
} from './write-auth'

export { isLoopbackLocalRequest } from './write-auth'

const attachHostControlState = (status: WorkerHostStatusResponse): WorkerHostStatusResponse => {
  const controller = getActiveHostComputerController(loadWorkerConfig())
  const lease = controller?.leaseGuard.getState()
  if (!lease) {
    return status
  }
  return {
    ...status,
    control: {
      status: lease.status,
      ...(lease.holderActorType ? { holderActorType: lease.holderActorType } : {}),
      ...(lease.holderActorId ? { holderActorId: lease.holderActorId } : {}),
    },
  }
}

type SendJson = (response: http.ServerResponse, statusCode: number, payload: unknown) => void
type ReadJsonBody = <T,>(request: http.IncomingMessage) => Promise<T>

const errorPayload = (error: unknown) => {
  if (error instanceof RequestJsonError) {
    return {
      status: error.status >= 400 && error.status < 600 ? error.status : 400,
      body: { message: error.message },
    }
  }
  return {
    status: 400,
    body: { message: error instanceof Error ? error.message : 'host request failed' },
  }
}

export const handleHostLocalApiRequest = async (params: {
  request: http.IncomingMessage
  response: http.ServerResponse
  url: URL
  sendJson: SendJson
  readJsonBody: ReadJsonBody
}) => {
  const { request, response, url, sendJson, readJsonBody } = params
  if (!url.pathname.startsWith('/api/host/')) {
    return false
  }

  if (isStateChangingLocalApiMethod(request.method)) {
    const authorization = authorizeLocalWorkerWriteRequest({
      method: request.method,
      remoteAddress: request.socket.remoteAddress,
      localPort: request.socket.localPort,
      headers: request.headers,
    })
    if (!authorization.allowed) {
      sendJson(response, authorization.statusCode, { message: authorization.message, code: authorization.code })
      return true
    }
  }

  if (!isLoopbackLocalRequest(request.socket.remoteAddress)) {
    sendJson(response, 403, { message: 'host API is local-only' })
    return true
  }

  if (request.method === 'GET' && url.pathname === '/api/host/status') {
    sendJson(response, 200, attachHostControlState(buildHostStatus()))
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/enroll') {
    let payload: Partial<ComputerHostEnrollLocalRequest>
    try {
      payload = await readJsonBody<Partial<ComputerHostEnrollLocalRequest>>(request)
    } catch {
      sendJson(response, 400, { message: 'invalid json body' })
      return true
    }
    const enrollmentCode = payload.enrollmentCode?.trim() || ''
    if (!enrollmentCode) {
      sendJson(response, 400, { message: 'enrollmentCode is required' })
      return true
    }
    const current = loadWorkerConfig()
    try {
      // Capabilities are only reported when the local host opt-in is already enabled.
      const hostCapabilities = current.hostComputer?.enabled
        ? await refreshHostCapabilitiesFromRuntime().catch(() => buildHostCapabilities({ hostVersion: getWorkerVersion() }))
        : undefined
      const enrolled = await enrollComputerWithControlPlane({
        enrollmentCode,
        machineId: current.machineId,
        machineName: payload.machineName?.trim() || current.machineName,
        name: payload.name?.trim() || current.executorName?.trim() || current.machineName,
        workspaceRoot: current.workspaceRoot,
        maxConcurrency: current.maxConcurrency,
        capabilities: buildEnrollmentReportedCapabilities(current),
        labels: current.labels,
        platform: payload.platform?.trim() || process.platform,
        version: getWorkerVersion(),
        hostCapabilities,
      }, current.cloudUrl)
      const next = applyHostEnrollment(enrolled)
      updateWorkerRuntimeState({
        paired: true,
        executorId: next.executorId,
        config: next,
        daemonMode: 'starting',
      })
      try {
        reconnectWorkerControlPlane()
      } catch {
        // Enrollment succeeded; the daemon will connect on its next reconnect attempt.
      }
      const status = buildHostStatus(next)
      sendJson(response, 200, {
        ...enrolled,
        hostEnabled: status.hostEnabled,
        reportingActive: status.reportingActive,
      })
    } catch (error) {
      const failure = errorPayload(error)
      sendJson(response, failure.status, failure.body)
    }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/approval-code/rotate') {
    const config = loadWorkerConfig()
    if (!config.executorToken?.trim()) {
      sendJson(response, 409, { message: 'Worker is not enrolled yet.' })
      return true
    }
    try {
      const rotated = await rotateComputerApprovalCodeWithControlPlane(config.executorToken, config.cloudUrl)
      applyRotatedApprovalCode(rotated.approvalCode, rotated.expiresAt)
      sendJson(response, 200, rotated)
    } catch (error) {
      const failure = errorPayload(error)
      sendJson(response, failure.status, failure.body)
    }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/enable') {
    const next = enableHostLocally()
    if (!next) {
      sendJson(response, 409, { message: 'Worker is not enrolled as a Computer yet.' })
      return true
    }
    try {
      await refreshHostCapabilitiesFromRuntime()
    } catch {
      // Local opt-in still succeeds; the host status reports fail-closed capabilities.
    }
    const latest = loadWorkerConfig()
    updateWorkerRuntimeState({ config: latest })
    sendJson(response, 200, attachHostControlState(buildHostStatus(latest)))
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/stop') {
    await stopHostRuntime('local_stop', { notify: true, status: 'closed' })
    clearHostComputerRuntime()
    const config = loadWorkerConfig()
    sendJson(response, 200, {
      ok: true,
      status: attachHostControlState(buildHostStatus(config)),
    })
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/unpair') {
    const config = loadWorkerConfig()
    await stopHostRuntime('unpaired', { notify: false })
    if (config.executorToken?.trim() && config.executorId?.trim()) {
      try {
        await unpairComputerFromControlPlane(config.executorToken, config.cloudUrl)
      } catch {
        // Local unpair always completes even if the control plane is unreachable.
      }
    }
    clearWorkerPairing()
    clearHostStateLocally()
    const cleared = loadWorkerConfig()
    disconnectWorkerControlPlane()
    updateWorkerRuntimeState({
      daemonMode: 'unpaired',
      paired: false,
      connected: false,
      executorId: undefined,
      config: cleared,
      effectiveCloudUrl: undefined,
      routeSelection: undefined,
      lastError: 'Local host unpair completed.',
    })
    clearHostComputerRuntime()
    sendJson(response, 200, { ok: true, status: attachHostControlState(buildHostStatus(cleared)) })
    return true
  }

  if (request.method === 'POST' && url.pathname === '/api/host/emergency-stop') {
    await stopHostRuntime('emergency_stop', { notify: true, status: 'closed' })
    clearHostComputerRuntime()
    const next = emergencyStopHostLocally()
    updateWorkerRuntimeState({ config: next })
    sendJson(response, 200, {
      ok: true,
      status: attachHostControlState(buildHostStatus(next)),
      runtime: getWorkerRuntimeState().daemonMode,
    })
    return true
  }

  sendJson(response, 404, { message: 'not found' })
  return true
}
