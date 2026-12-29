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
import { hostComputerLocalActionHub } from '../../host/computer/local-action-events'
import { resetHostComputerRuntimeForTests } from '../../host/computer/runtime'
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


test('worker message flow: fake Mac window read -> single AX press -> re-read, local overlay events, and approval revoke stops', async () => {
  await withTempHostRuntime(async () => {
    resetHostComputerRuntimeForTests()
    hostComputerLocalActionHub.reset()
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
        approvalStatus: 'approved',
      },
    })
    const sent: ExecutorToControlPlaneMessage[] = []
    dispatch({
      type: 'executor.host-control.lease.state',
      computerId: 'computer-1',
      surface: 'pointer',
      status: 'controlled',
      leaseId: 'lease-1',
      generation: 1,
      epoch: 1,
      holder: { actorType: 'bot', actorId: 'bot-a' },
      expiresAt: '2099-01-01T00:00:00.000Z',
      at: '2026-12-29T00:00:00.000Z',
    }, sent)

    const computerRequest = (
      requestId: string,
      tool: 'computer.read_window' | 'computer.act_window',
      args: Record<string, unknown>,
      withLease = false,
    ): ControlPlaneToExecutorMessage => ({
      type: 'executor.computer.request',
      executorId: 'executor-1',
      requestId,
      call: {
        requestId,
        computerId: 'computer-1',
        botId: 'bot-a',
        ownerUserId: 'user-a',
        workspaceId: 'ws-1',
        workspaceSessionId: 'sess-window-1',
        tool,
        arguments: args,
        ...(tool === 'computer.read_window' || tool === 'computer.act_window'
          ? { targetPolicy: { sensitiveActions: 'ask' as const } }
          : {}),
        timeoutMs: 15_000,
        at: '2026-12-29T00:00:00.000Z',
      },
      ...(withLease ? { leaseId: 'lease-1', leaseGeneration: 1, leaseEpoch: 1 } : {}),
      at: '2026-12-29T00:00:00.000Z',
    })
    const dispatchRequest = (message: ControlPlaneToExecutorMessage) => {
      assert.equal(handleComputerMessage(message, createParams(sent)), true)
    }
    type ComputerResponseMessage = Extract<ExecutorToControlPlaneMessage, { type: 'executor.computer.response' }>
    const findResponse = (messages: ExecutorToControlPlaneMessage[], requestId: string) => messages.find(
      (message): message is ComputerResponseMessage => message.type === 'executor.computer.response' && message.requestId === requestId,
    )

    dispatchRequest(computerRequest('req-read-1', 'computer.read_window', { windowId: 'fake-window-2' }))
    await waitFor(() => Boolean(findResponse(sent, 'req-read-1')))
    const readResponse = findResponse(sent, 'req-read-1')
    assert.equal(readResponse?.ok, true)
    const snapshotId = readResponse?.result?.snapshotId as string
    assert.match(snapshotId, /^snap-/)
    assert.equal(hostComputerLocalActionHub.getRecent().length, 0)

    dispatchRequest(computerRequest('req-act-1', 'computer.act_window', {
      windowId: 'fake-window-2',
      snapshotId,
      ref: 'e2',
      action: 'press',
    }, true))
    await waitFor(() => Boolean(findResponse(sent, 'req-act-1')))
    const actResponse = findResponse(sent, 'req-act-1')
    assert.equal(actResponse?.ok, true)
    assert.equal(actResponse?.result?.changed, true)
    assert.equal(actResponse?.result?.executed, true)
    const local = hostComputerLocalActionHub.getRecent()
    assert.deepEqual(local.map((event) => event.kind), ['click', 'idle'])
    assert.equal(local[0]?.sessionId, 'req-act-1')
    assert.equal('workspaceSessionId' in (local[0] ?? {}), false)
    assert.equal('requestId' in (local[0] ?? {}), false)
    assert.equal('actionId' in (local[0] ?? {}), false)
    // The in-memory fake driver is not authoritative: overlay gate must reject these synthetic events.
    assert.equal(local[0]?.origin, 'synthetic')
    assert.equal(local[0]?.authoritative, false)
    assert.equal(local[0]?.demo, true)
    assert.deepEqual(local[0]?.point, { space: 'desktop-logical', x: 260, y: 256, displayId: 'fake-display-1' })
    assert.deepEqual(local[0]?.click, { button: 'left', count: 1 })
    assert.deepEqual(local[0]?.target, {
      windowId: 'fake-window-2',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: 'fake-display-1',
    })
    assert.equal(local[1]?.outcome, 'changed')
    assert.equal(JSON.stringify(local).includes('Increment'), false)

    // Replay of the consumed snapshot is rejected; a fresh read sees the updated counter value.
    const outReplay: ExecutorToControlPlaneMessage[] = []
    handleComputerMessage(computerRequest('req-act-replay', 'computer.act_window', {
      windowId: 'fake-window-2',
      snapshotId,
      ref: 'e2',
      action: 'press',
    }, true), createParams(outReplay))
    await waitFor(() => outReplay.some((message) => message.type === 'executor.computer.response'))
    const replayResponse = outReplay.find((message): message is ComputerResponseMessage => message.type === 'executor.computer.response')
    assert.equal(replayResponse?.ok, false)
    assert.equal(replayResponse?.error?.code, 'stale_snapshot')

    dispatchRequest(computerRequest('req-read-2', 'computer.read_window', { windowId: 'fake-window-2' }))
    await waitFor(() => Boolean(findResponse(sent, 'req-read-2')))
    const readAgain = findResponse(sent, 'req-read-2')
    const rereadElements = readAgain?.result?.elements as Array<{ ref: string; value?: string }>
    assert.equal(rereadElements.find((element) => element.ref === 'e1')?.value, 'Count: 1')

    // Approval revoked: runtime is cleared with approval_revoked, cached snapshots dropped, further input denied.
    const snapshotBeforeRevoke = readAgain?.result?.snapshotId as string
    dispatch({
      type: 'computer.approval.updated',
      computerId: 'computer-1',
      approvalStatus: 'revoked',
      accessPolicy: { allowRemoteDesktop: false, allowAgentControl: false },
      at: '2026-12-29T00:00:01.000Z',
    }, sent)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stopEvent = hostComputerLocalActionHub.getRecent().at(-1)
    assert.equal(stopEvent?.kind, 'stop')
    assert.equal(stopEvent?.stopReason, 'approval_revoked')
    const outAfterRevoke: ExecutorToControlPlaneMessage[] = []
    handleComputerMessage(computerRequest('req-act-revoked', 'computer.act_window', {
      windowId: 'fake-window-2',
      snapshotId: snapshotBeforeRevoke,
      ref: 'e2',
      action: 'press',
    }, true), createParams(outAfterRevoke))
    await waitFor(() => outAfterRevoke.some((message) => message.type === 'executor.computer.response'))
    const revokedResponse = outAfterRevoke.find((message): message is ComputerResponseMessage => message.type === 'executor.computer.response')
    assert.equal(revokedResponse?.ok, false)
    assert.ok(['feature_disabled', 'control_lost', 'stale_snapshot'].includes(revokedResponse?.error?.code ?? ''))
    assert.equal(hostComputerLocalActionHub.getRecent().filter((event) => event.kind === 'click').length, 1)

    resetHostComputerRuntimeForTests()
    hostComputerLocalActionHub.reset()
  })
})
