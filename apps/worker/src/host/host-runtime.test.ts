import assert from 'node:assert/strict'
import test from 'node:test'
import { WebSocketServer, type RawData, type WebSocket as WsSocket } from 'ws'
import type {
  ComputerHostCapabilities,
  DesktopSessionConfig,
  WorkerConfig,
} from '@shared/types'
import { decodeDesktopMediaFrame } from '@shared/types'
import { FakeHostDriver } from './drivers/fake-driver'
import { HostRuntime, isHostSessionAllowedByConfig } from './host-runtime'

const SESSION_ID = 'session-runtime-1'
const CONFIG: DesktopSessionConfig = {
  codec: 'h264',
  maxFps: 15,
  maxBitrateKbps: 1_000,
  maxWidth: 1_280,
  maxHeight: 720,
}

const makeConfig = (overrides: Partial<WorkerConfig> = {}): WorkerConfig => ({
  cloudUrl: 'http://127.0.0.1:18989',
  machineId: 'machine-1',
  machineName: 'mac-mini',
  executorId: 'computer-1',
  executorToken: 'executor-token',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 2,
  labels: [],
  capabilities: ['code-execution'],
  localServerPort: 48121,
  agentSettings: {} as WorkerConfig['agentSettings'],
  featureFlags: { hostComputer: true } as WorkerConfig['featureFlags'],
  hostComputer: {
    enabled: true,
    computerId: 'computer-1',
    name: 'My Mac',
    approvalStatus: 'approved',
  },
  ...overrides,
})

const sessionOpenMessage = (overrides: Record<string, unknown> = {}) => ({
  type: 'computer.desktop.session.open' as const,
  sessionId: SESSION_ID,
  computerId: 'computer-1',
  tunnelUrl: '',
  tunnelToken: 'tunnel-token-1',
  resume: false,
  config: CONFIG,
  at: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

type ServerEvent =
  | { kind: 'text'; message: Record<string, unknown> }
  | { kind: 'binary'; bytes: Uint8Array }

const toBytes = (data: RawData): Uint8Array => {
  if (Array.isArray(data)) {
    return new Uint8Array(Buffer.concat(data))
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

const waitFor = async <T,>(probe: () => T | undefined | false | null, label = 'condition', timeoutMs = 3_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = probe()
    if (value) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const createTunnelServer = async () => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((resolve) => server.on('listening', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const sockets: WsSocket[] = []
  const requests: string[] = []
  const events: ServerEvent[][] = []
  server.on('connection', (socket, request) => {
    sockets.push(socket)
    requests.push(request.url ?? '')
    const list: ServerEvent[] = []
    events.push(list)
    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        list.push({ kind: 'binary', bytes: toBytes(data) })
        return
      }
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
      try {
        list.push({ kind: 'text', message: JSON.parse(text) as Record<string, unknown> })
      } catch {
        // Ignore malformed test input.
      }
    })
  })
  const close = async () => {
    for (const socket of sockets) {
      try {
        socket.terminate()
      } catch {
        // Ignore already-closed sockets.
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return {
    url: `ws://127.0.0.1:${port}/api/computer-desktop/tunnels/ws`,
    sockets,
    requests,
    events,
    close,
  }
}

const findText = (list: ServerEvent[], type: string) => (
  list.find((event): event is { kind: 'text'; message: Record<string, unknown> } => (
    event.kind === 'text' && event.message.type === type
  ))
)

test('host runtime enforces double opt-in, approval, computer binding, and driver availability', async () => {
  const harness = await createTunnelServer()
  const fakeDriver = new FakeHostDriver()
  const statuses: Array<{ status: string; message?: string }> = []
  const sendStatus = (status: 'connecting' | 'open' | 'closed' | 'error', message?: string) => {
    statuses.push({ status, ...(message ? { message } : {}) })
  }
  let config = makeConfig({
    featureFlags: { hostComputer: false } as WorkerConfig['featureFlags'],
  })
  const runtime = new HostRuntime({
    getConfig: () => config,
    getVersion: () => '0.3.132',
    driverFactory: () => fakeDriver,
  })
  try {
    const message = sessionOpenMessage({ tunnelUrl: harness.url })
    assert.equal(await runtime.openSession(message, { sendStatus }), false)
    assert.equal(statuses.at(-1)?.message, 'host_disabled')
    assert.equal(isHostSessionAllowedByConfig(config), false)
    assert.equal(harness.sockets.length, 0)

    config = makeConfig({
      hostComputer: {
        enabled: true,
        computerId: 'computer-1',
        approvalStatus: 'pending_approval',
      } as WorkerConfig['hostComputer'],
    })
    assert.equal(await runtime.openSession(message, { sendStatus }), false)
    assert.equal(statuses.at(-1)?.message, 'computer_not_approved')
    assert.equal(harness.sockets.length, 0)

    config = makeConfig()
    assert.equal(await runtime.openSession(sessionOpenMessage({
      tunnelUrl: harness.url,
      computerId: 'computer-2',
    }), { sendStatus }), false)
    assert.equal(statuses.at(-1)?.message, 'computer_mismatch')

    const unavailableRuntime = new HostRuntime({
      getConfig: () => config,
      getVersion: () => '0.3.132',
      driverFactory: () => null,
    })
    assert.equal(await unavailableRuntime.openSession(message, { sendStatus }), false)
    assert.equal(statuses.at(-1)?.message, 'host_driver_unavailable')
    assert.equal(harness.sockets.length, 0)
  } finally {
    await runtime.dispose()
    await harness.close()
  }
})

test('host runtime opens a tunnel, captures frames, gates input, reports status, and closes cleanly', async () => {
  const harness = await createTunnelServer()
  const fakeDriver = new FakeHostDriver()
  const config = makeConfig()
  const persisted: ComputerHostCapabilities[] = []
  const runtime = new HostRuntime({
    getConfig: () => config,
    getVersion: () => '0.3.132',
    driverFactory: () => fakeDriver,
    tunnelOverrides: { reconnectDelaysMs: [10, 20] },
    onCapabilities: (capabilities) => persisted.push(capabilities),
  })
  const statuses: Array<{ status: string; message?: string }> = []
  const sendStatus = (status: 'connecting' | 'open' | 'closed' | 'error', message?: string) => {
    statuses.push({ status, ...(message ? { message } : {}) })
  }
  try {
    assert.equal(await runtime.openSession(sessionOpenMessage({ tunnelUrl: harness.url }), { sendStatus }), true)
    const socket = await waitFor(() => harness.sockets[0], 'first socket')
    const events = harness.events[0]!
    await waitFor(() => findText(events, 'desktop.host.hello'), 'hello')
    const hello = findText(events, 'desktop.host.hello')!.message
    assert.equal(hello.executorId, 'computer-1')
    assert.equal(hello.sessionId, SESSION_ID)
    const helloCapabilities = hello.capabilities as ComputerHostCapabilities
    assert.equal(helloCapabilities.hostVersion, '0.3.132')
    assert.equal(persisted.length >= 1, true)

    socket.send(JSON.stringify({
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-1',
      heartbeatIntervalMs: 15_000,
    }))
    await waitFor(() => statuses.some((item) => item.status === 'open'), 'open status')
    await waitFor(() => fakeDriver.startConfigs.length === 1, 'capture start')

    socket.send(JSON.stringify({
      type: 'desktop.host.configure',
      sessionId: SESSION_ID,
      config: CONFIG,
      reason: 'initial',
    }))
    await waitFor(() => fakeDriver.configureCalls.length === 1, 'configure')

    fakeDriver.emitFrame({
      codec: 'h264',
      keyframe: true,
      tsMs: 100,
      width: 640,
      height: 360,
      payload: new Uint8Array([0, 0, 0, 1, 0x65]),
    })
    const frame = await waitFor(
      () => events.find((event): event is { kind: 'binary'; bytes: Uint8Array } => event.kind === 'binary'),
      'binary frame',
    )
    const decoded = decodeDesktopMediaFrame(frame.bytes)
    assert.equal(decoded?.header.sessionId, SESSION_ID)
    assert.equal(decoded?.header.keyframe, true)

    socket.send(JSON.stringify({
      type: 'desktop.host.lease',
      sessionId: SESSION_ID,
      surface: 'pointer',
      lease: {
        status: 'controlled',
        surface: 'pointer',
        leaseId: 'lease-1',
        epoch: 1,
        holder: { kind: 'human', id: 'user-1' },
        expiresAt: new Date(Date.now() + 5_000).toISOString(),
      },
    }))
    socket.send(JSON.stringify({
      type: 'desktop.host.input',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-1',
      epoch: 1,
      seq: 1,
      event: { kind: 'pointer.move', x: 0.5, y: 0.5 },
    }))
    await waitFor(() => fakeDriver.injectedEvents.length === 1, 'input injection')

    const status = runtime.getStatus()
    assert.equal(status.driver, 'fake')
    assert.equal(status.sidecarAvailable, true)
    assert.equal(status.activeSessionId, SESSION_ID)
    assert.equal(status.remoteControlActive, true)
    assert.equal(status.state, 'open')
    assert.equal(status.permissions?.screenRecording, 'granted')
    assert.equal(status.tunnel?.framesSent, 1)

    socket.send(JSON.stringify({
      type: 'desktop.host.lease',
      sessionId: SESSION_ID,
      surface: 'pointer',
      lease: { status: 'free', surface: 'pointer' },
    }))
    await waitFor(() => fakeDriver.releaseAllInputCalls >= 1, 'release on free lease')

    assert.equal(await runtime.closeSession(SESSION_ID, { notify: true, reason: 'owner_closed' }), true)
    assert.equal(statuses.at(-1)?.status, 'closed')
    assert.equal(statuses.at(-1)?.message, 'owner_closed')
    assert.equal(runtime.getStatus().activeSessionId, undefined)
    assert.equal(runtime.getStatus().remoteControlActive, false)
    assert.equal(fakeDriver.stopCaptureCalls >= 1, true)

    // Re-open and verify emergency stop notifies the control plane with a closed status.
    assert.equal(await runtime.openSession(sessionOpenMessage({
      tunnelUrl: harness.url,
      tunnelToken: 'tunnel-token-2',
    }), { sendStatus }), true)
    await waitFor(() => harness.sockets[1], 'second socket')
    await waitFor(() => findText(harness.events[1]!, 'desktop.host.hello'), 'second hello')
    assert.match(harness.requests[1] ?? '', /token=tunnel-token-2/)
    await runtime.stopAll('emergency_stop', { notify: true, status: 'closed' })
    assert.equal(statuses.at(-1)?.status, 'closed')
    assert.equal(statuses.at(-1)?.message, 'emergency_stop')
    assert.equal(runtime.getStatus().activeSessionId, undefined)
  } finally {
    await runtime.dispose()
    await harness.close()
  }
})

test('host runtime resume open on the same session rotates the tunnel token and supersedes other sessions', async () => {
  const harness = await createTunnelServer()
  const fakeDriver = new FakeHostDriver()
  const config = makeConfig()
  const runtime = new HostRuntime({
    getConfig: () => config,
    getVersion: () => '0.3.132',
    driverFactory: () => fakeDriver,
    tunnelOverrides: { reconnectDelaysMs: [10, 20] },
  })
  const statuses: Array<{ sessionId: string; status: string; message?: string }> = []
  const makeSender = (sessionId: string) => (status: 'connecting' | 'open' | 'closed' | 'error', message?: string) => {
    statuses.push({ sessionId, status, ...(message ? { message } : {}) })
  }
  try {
    await runtime.openSession(sessionOpenMessage({ tunnelUrl: harness.url }), {
      sendStatus: makeSender(SESSION_ID),
    })
    const firstSocket = await waitFor(() => harness.sockets[0], 'first socket')
    await waitFor(() => findText(harness.events[0]!, 'desktop.host.hello'), 'first hello')
    firstSocket.send(JSON.stringify({
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-1',
      heartbeatIntervalMs: 15_000,
    }))
    await waitFor(() => statuses.some((item) => item.status === 'open'), 'first open')

    assert.equal(await runtime.openSession(sessionOpenMessage({
      tunnelUrl: harness.url,
      tunnelToken: 'rotated-token',
      resume: true,
    }), { sendStatus: makeSender(SESSION_ID) }), true)
    await waitFor(() => harness.sockets[1], 'resumed socket')
    await waitFor(() => findText(harness.events[1]!, 'desktop.host.hello'), 'resumed hello')
    assert.match(harness.requests[1] ?? '', /token=rotated-token/)
    assert.equal((findText(harness.events[1]!, 'desktop.host.hello')!.message).tunnelToken, 'rotated-token')

    // A different session id closes the old one as superseded and opens the new one.
    assert.equal(await runtime.openSession(sessionOpenMessage({
      sessionId: 'session-runtime-2',
      tunnelUrl: harness.url,
      tunnelToken: 'token-other',
    }), { sendStatus: makeSender('session-runtime-2') }), true)
    assert.equal(
      statuses.some((item) => item.sessionId === SESSION_ID && item.status === 'closed' && item.message === 'superseded'),
      true,
    )
    await waitFor(() => harness.sockets[2], 'third socket')
    assert.equal(runtime.getStatus().activeSessionId, 'session-runtime-2')
  } finally {
    await runtime.dispose()
    await harness.close()
  }
})
