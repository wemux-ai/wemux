import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ControlPlaneToExecutorMessage, ExecutorToControlPlaneMessage, WorkerConfig } from '@shared/types'
import { defaultExecutorFeatureFlags } from '@shared/user-experimental-settings'
import { loadWorkerConfig, saveWorkerConfig } from '../../core/config'
import { updateWorkerRuntimeState } from '../../core/runtime-state'
import { handleComputerMessage } from './computer'
import type { ControlPlaneMessageHandlerParams } from './types'

const withTempHostRuntime = async (run: () => Promise<void> | void) => {
  const previousHome = process.env.WEMUX_WORKER_HOME
  const previousDriver = process.env.WEMUX_HOST_DRIVER
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wemux-computer-message-test-'))
  process.env.WEMUX_WORKER_HOME = tmp
  process.env.WEMUX_HOST_DRIVER = 'fake'
  updateWorkerRuntimeState({
    config: undefined,
    featureFlags: undefined,
    paired: false,
    connected: false,
    executorId: undefined,
  })
  try {
    await run()
  } finally {
    if (previousHome === undefined) delete process.env.WEMUX_WORKER_HOME
    else process.env.WEMUX_WORKER_HOME = previousHome
    if (previousDriver === undefined) delete process.env.WEMUX_HOST_DRIVER
    else process.env.WEMUX_HOST_DRIVER = previousDriver
    await rm(tmp, { recursive: true, force: true })
  }
}

const createParams = (sent: ExecutorToControlPlaneMessage[]) => {
  let config = loadWorkerConfig()
  const params = {
    expectedSocket: {} as WebSocket,
    getConnection: () => null,
    getCurrentSocket: () => undefined,
    send: (message: ExecutorToControlPlaneMessage) => {
      sent.push(message)
      return true
    },
    requestShutdown: () => {},
    openTerminalSession: async () => {
      throw new Error('not used')
    },
    runTerminalCommand: async () => {
      throw new Error('not used')
    },
    terminalSessions: {} as ControlPlaneMessageHandlerParams['terminalSessions'],
    assignedTasks: new Map(),
    activeExecutions: new Map(),
    getConfig: () => config,
    setConfig: (next: WorkerConfig) => {
      config = next
    },
    getQueuedTaskIds: () => [],
    setQueuedTaskIds: () => {},
    getRunningTaskIds: () => [],
    setRunningTaskIds: () => {},
    syncRuntimeState: () => {},
    drainExecutionQueue: () => {},
  } as unknown as ControlPlaneMessageHandlerParams
  return params
}

const dispatch = (
  message: ControlPlaneToExecutorMessage,
  sent: ExecutorToControlPlaneMessage[],
) => {
  const params = createParams(sent)
  return handleComputerMessage(message, params)
}

const waitFor = async (probe: () => boolean, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (probe()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for worker message')
}

test('computer messages deny session opens when host reporting is inactive and mirror approval updates', async () => {
  await withTempHostRuntime(async () => {
    saveWorkerConfig({
      ...loadWorkerConfig(),
      executorId: 'executor-1',
      executorToken: 'executor-token',
      machineId: 'machine-1',
      machineName: 'mac-mini',
    })
    const sent: ExecutorToControlPlaneMessage[] = []
    assert.equal(dispatch({
      type: 'computer.desktop.session.open',
      sessionId: 'session-1',
      computerId: 'computer-1',
      tunnelUrl: 'ws://127.0.0.1:8989/api/computer-desktop/tunnels/ws',
      tunnelToken: 'tunnel-token',
      resume: false,
      config: { codec: 'jpeg', maxFps: 15, maxBitrateKbps: 1000, maxWidth: 1280, maxHeight: 720 },
      at: '2026-12-18T00:00:00.000Z',
    }, sent), true)
    const denied = sent.find((message) => message.type === 'computer.desktop.session.status')
    assert.equal(denied?.status, 'error')
    assert.equal(denied?.message, 'host_disabled')

    const sentCapabilities: ExecutorToControlPlaneMessage[] = []
    assert.equal(dispatch({
      type: 'computer.host.capabilities.request',
      requestId: 'request-1',
      at: '2026-12-18T00:00:00.000Z',
    }, sentCapabilities), true)
    assert.equal(sentCapabilities.length, 0)

    saveWorkerConfig({
      ...loadWorkerConfig(),
      featureFlags: { ...defaultExecutorFeatureFlags(), hostComputer: true },
      hostComputer: {
        enabled: true,
        computerId: 'computer-1',
        name: 'My Mac',
        approvalStatus: 'pending_approval',
      },
    })
    const sentApproval: ExecutorToControlPlaneMessage[] = []
    assert.equal(dispatch({
      type: 'computer.approval.updated',
      computerId: 'computer-1',
      approvalStatus: 'approved',
      accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
      at: '2026-12-18T00:00:00.000Z',
    }, sentApproval), true)
    assert.equal(loadWorkerConfig().hostComputer?.approvalStatus, 'approved')
  })
})

test('computer messages route capability probes and session open denial through the host runtime', async () => {
  await withTempHostRuntime(async () => {
    saveWorkerConfig({
      ...loadWorkerConfig(),
      executorId: 'executor-1',
      executorToken: 'executor-token',
      machineId: 'machine-1',
      machineName: 'mac-mini',
      featureFlags: { ...defaultExecutorFeatureFlags(), hostComputer: true },
      hostComputer: {
        enabled: true,
        computerId: 'computer-1',
        name: 'My Mac',
        approvalStatus: 'pending_approval',
      },
    })
    const capabilitiesSent: ExecutorToControlPlaneMessage[] = []
    dispatch({
      type: 'computer.host.capabilities.request',
      requestId: 'request-1',
      at: '2026-12-18T00:00:00.000Z',
    }, capabilitiesSent)
    await waitFor(() => capabilitiesSent.some((message) => message.type === 'computer.host.capabilities'))
    const capabilitiesMessage = capabilitiesSent.find((message) => message.type === 'computer.host.capabilities')
    assert.equal(capabilitiesMessage?.executorId, 'executor-1')
    assert.equal(capabilitiesMessage?.computerId, 'computer-1')
    assert.equal(capabilitiesMessage?.capabilities.screen.available, true)

    // Reporting is active but the computer is still pending approval: the runtime denies the session.
    const sent: ExecutorToControlPlaneMessage[] = []
    dispatch({
      type: 'computer.desktop.session.open',
      sessionId: 'session-1',
      computerId: 'computer-1',
      tunnelUrl: 'ws://127.0.0.1:8989/api/computer-desktop/tunnels/ws',
      tunnelToken: 'tunnel-token',
      resume: false,
      config: { codec: 'jpeg', maxFps: 15, maxBitrateKbps: 1000, maxWidth: 1280, maxHeight: 720 },
      at: '2026-12-18T00:00:00.000Z',
    }, sent)
    await waitFor(() => sent.some((message) => message.type === 'computer.desktop.session.status' && message.status === 'error'))
    const errorStatus = sent.find((message) => message.type === 'computer.desktop.session.status')
    assert.equal(errorStatus?.message, 'computer_not_approved')

    const closeSent: ExecutorToControlPlaneMessage[] = []
    dispatch({
      type: 'computer.desktop.session.close',
      sessionId: 'session-1',
      reason: 'owner_closed',
      at: '2026-12-18T00:00:01.000Z',
    }, closeSent)
    await waitFor(() => closeSent.some((message) => message.type === 'computer.desktop.session.status' && message.status === 'closed'))
    const closedStatus = closeSent.find((message) => message.type === 'computer.desktop.session.status')
    assert.equal(closedStatus?.message, 'owner_closed')
  })
})
