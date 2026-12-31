import assert from 'node:assert/strict'
import test from 'node:test'
import { WebSocketServer, type RawData, type WebSocket as WsSocket } from 'ws'
import type {
  ComputerHostCapabilities,
  DesktopSessionConfig,
  LeaseStateDto,
} from '@shared/types'
import {
  COMPUTER_DESKTOP_PROTOCOL_VERSION,
  decodeDesktopMediaFrame,
} from '@shared/types'
import { FakeHostDriver } from './drivers/fake-driver'
import { createHostInputGate } from './host-input-gate'
import {
  createHostTunnelClient,
  type HostTunnelSocket,
  type HostTunnelConnectionStatus,
} from './host-tunnel-client'

const SESSION_ID = 'session-1'
const EXECUTOR_ID = 'computer-1'
const CONFIG: DesktopSessionConfig = {
  codec: 'jpeg',
  maxFps: 15,
  maxBitrateKbps: 1_000,
  maxWidth: 1_280,
  maxHeight: 720,
}

const capabilities: ComputerHostCapabilities = {
  protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
  os: { family: 'macos', version: '15.0', arch: 'arm64' },
  screen: {
    available: true,
    permission: 'granted',
    displays: [{ id: 'display-1', width: 1280, height: 720, scale: 1, primary: true }],
    encoders: ['h264', 'jpeg'],
    maxFps: 30,
  },
  input: {
    available: true,
    permission: 'granted',
    methods: ['pointer', 'keyboard', 'text'],
    secureDesktopUnsupported: false,
  },
  hostVersion: '0.3.132',
}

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
    port,
    url: `ws://127.0.0.1:${port}/api/computer-desktop/tunnels/ws`,
    sockets,
    requests,
    events,
    close,
  }
}

const sendToHost = (socket: WsSocket, message: Record<string, unknown>) => {
  socket.send(JSON.stringify(message))
}

const findText = (list: ServerEvent[], type: string) => (
  list.find((event): event is { kind: 'text'; message: Record<string, unknown> } => (
    event.kind === 'text' && event.message.type === type
  ))
)

const controlledLease = (leaseId: string, epoch: number): LeaseStateDto => ({
  status: 'controlled',
  surface: 'pointer',
  leaseId,
  epoch,
  holder: { kind: 'human', id: 'user-1' },
  expiresAt: new Date(Date.now() + 5_000).toISOString(),
})

test('host tunnel handshake, config, frames, lease-gated input, control_lost, and ping flow', async () => {
  const harness = await createTunnelServer()
  const driver = new FakeHostDriver()
  const gate = createHostInputGate({ onReleaseInputs: () => driver.releaseAllInput() })
  const statuses: Array<{ status: HostTunnelConnectionStatus; message?: string }> = []
  const tunnel = createHostTunnelClient({
    sessionId: SESSION_ID,
    executorId: EXECUTOR_ID,
    tunnelUrl: harness.url,
    tunnelToken: 'tunnel-token-1',
    capabilities,
    config: CONFIG,
    driver,
    inputGate: gate,
    reconnectDelaysMs: [10, 20],
    onStatus: (status, message) => statuses.push({ status, ...(message ? { message } : {}) }),
  })
  try {
    tunnel.connect()
    const socket = await waitFor(() => harness.sockets[0], 'first socket')
    const events = harness.events[0]!
    await waitFor(() => findText(events, 'desktop.host.hello'), 'hello')
    assert.match(harness.requests[0] ?? '', new RegExp(`session_id=${SESSION_ID}`))
    assert.match(harness.requests[0] ?? '', /token=tunnel-token-1/)
    const hello = findText(events, 'desktop.host.hello')!.message
    assert.equal(hello.protocolVersion, COMPUTER_DESKTOP_PROTOCOL_VERSION)
    assert.equal(hello.sessionId, SESSION_ID)
    assert.equal(hello.executorId, EXECUTOR_ID)
    assert.equal(hello.tunnelToken, 'tunnel-token-1')

    sendToHost(socket, {
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-1',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(() => statuses.some((item) => item.status === 'open'), 'open status')
    await waitFor(() => driver.startConfigs.length === 1, 'capture start')

    sendToHost(socket, {
      type: 'desktop.host.configure',
      sessionId: SESSION_ID,
      config: { ...CONFIG, codec: 'jpeg', maxFps: 10 },
      reason: 'initial',
    })
    await waitFor(() => driver.configureCalls.length === 1, 'driver configure')
    assert.equal(driver.configureCalls[0]?.codec, 'jpeg')

    sendToHost(socket, {
      type: 'desktop.host.display.select',
      sessionId: SESSION_ID,
      displayId: 'display-2',
    })
    await waitFor(() => driver.configureCalls.length === 2, 'display switch configure')
    assert.equal(driver.configureDisplayIds[1], 'display-2')
    await waitFor(
      () => events.some((event) => event.kind === 'text'
        && event.message.type === 'desktop.host.status'
        && event.message.activeDisplayId === 'display-2'),
      'active display status',
    )

    assert.equal(driver.emitFrame({
      codec: 'jpeg',
      keyframe: true,
      tsMs: 1234,
      width: 640,
      height: 360,
      payload: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    }), true)
    const firstFrame = await waitFor(
      () => events.find((event): event is { kind: 'binary'; bytes: Uint8Array } => event.kind === 'binary'),
      'first binary frame',
    )
    const decodedFirst = decodeDesktopMediaFrame(firstFrame.bytes)
    assert.ok(decodedFirst)
    assert.equal(decodedFirst.header.sessionId, SESSION_ID)
    assert.equal(decodedFirst.header.seq, 0)
    assert.equal(decodedFirst.header.codec, 'jpeg')
    assert.equal(decodedFirst.header.keyframe, true)
    assert.equal(decodedFirst.header.width, 640)

    sendToHost(socket, {
      type: 'desktop.host.lease',
      sessionId: SESSION_ID,
      surface: 'pointer',
      lease: controlledLease('lease-1', 1),
    })
    sendToHost(socket, {
      type: 'desktop.host.input',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-1',
      epoch: 1,
      seq: 1,
      event: { kind: 'pointer.move', x: 0.25, y: 0.5, displayId: 'display-2' },
    })
    await waitFor(() => driver.injectedEvents.length === 1, 'input injection')
    assert.deepEqual(driver.injectedEvents[0], {
      kind: 'pointer.move',
      x: 0.25,
      y: 0.5,
      displayId: 'display-2',
    })

    sendToHost(socket, {
      type: 'desktop.host.input',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-1',
      epoch: 2,
      seq: 2,
      event: { kind: 'pointer.move', x: 0.1, y: 0.1 },
    })
    const mismatchRejection = await waitFor(
      () => events.find((event) => event.kind === 'text'
        && event.message.type === 'desktop.host.input.rejected'
        && event.message.seq === 2),
      'lease_mismatch rejection',
    ) as { kind: 'text'; message: Record<string, unknown> }
    assert.equal(mismatchRejection.message.reason, 'lease_mismatch')
    assert.equal(driver.injectedEvents.length, 1)

    sendToHost(socket, {
      type: 'desktop.host.control_lost',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-1',
      epoch: 1,
      reason: 'takeover',
    })
    await waitFor(() => driver.releaseAllInputCalls >= 1, 'release all input')
    sendToHost(socket, {
      type: 'desktop.host.input',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-1',
      epoch: 1,
      seq: 3,
      event: { kind: 'key.down', code: 'KeyA', key: 'a' },
    })
    const staleRejection = await waitFor(
      () => events.find((event) => event.kind === 'text'
        && event.message.type === 'desktop.host.input.rejected'
        && event.message.seq === 3),
      'stale_lease rejection',
    ) as { kind: 'text'; message: Record<string, unknown> }
    assert.equal(staleRejection.message.reason, 'stale_lease')
    assert.equal(driver.injectedEvents.length, 1)

    sendToHost(socket, {
      type: 'desktop.host.lease',
      sessionId: SESSION_ID,
      surface: 'pointer',
      lease: controlledLease('lease-2', 2),
    })
    sendToHost(socket, {
      type: 'desktop.host.input',
      sessionId: SESSION_ID,
      surface: 'pointer',
      leaseId: 'lease-2',
      epoch: 2,
      seq: 4,
      event: { kind: 'key.down', code: 'KeyB', key: 'b' },
    })
    await waitFor(() => driver.injectedEvents.length === 2, 'new lease injection')

    sendToHost(socket, {
      type: 'desktop.host.configure',
      sessionId: SESSION_ID,
      config: { ...CONFIG, codec: 'h264', maxWidth: 640, maxHeight: 360 },
      reason: 'codec_change',
    })
    await waitFor(() => driver.configureCalls.length === 2, 'h264 configure')
    driver.emitFrame({
      codec: 'h264',
      keyframe: true,
      tsMs: 2000,
      width: 640,
      height: 360,
      payload: new Uint8Array([0, 0, 0, 1, 0x65]),
    })
    const secondFrame = await waitFor(
      () => events.filter((event): event is { kind: 'binary'; bytes: Uint8Array } => event.kind === 'binary')[1],
      'second binary frame',
    )
    const decodedSecond = decodeDesktopMediaFrame(secondFrame.bytes)
    assert.equal(decodedSecond?.header.seq, 1)
    assert.equal(decodedSecond?.header.codec, 'h264')
    assert.equal(decodedSecond?.header.keyframe, true)

    sendToHost(socket, { type: 'desktop.host.ping', pingId: 'ping-1' })
    const pong = await waitFor(
      () => findText(events, 'desktop.host.pong'),
      'pong',
    )
    assert.equal(pong.message.pingId, 'ping-1')

    await tunnel.close()
    assert.equal(driver.stopCaptureCalls >= 1, true)
    assert.equal(driver.releaseAllInputCalls >= 2, true)
  } finally {
    await tunnel.close()
    await harness.close()
  }
})

test('host tunnel reconnects with backoff and rotates tokens on resume', async () => {
  const harness = await createTunnelServer()
  const driver = new FakeHostDriver()
  const gate = createHostInputGate({ onReleaseInputs: () => driver.releaseAllInput() })
  const statuses: Array<{ status: HostTunnelConnectionStatus; message?: string }> = []
  const tunnel = createHostTunnelClient({
    sessionId: SESSION_ID,
    executorId: EXECUTOR_ID,
    tunnelUrl: harness.url,
    tunnelToken: 'tunnel-token-1',
    capabilities,
    config: CONFIG,
    driver,
    inputGate: gate,
    reconnectDelaysMs: [10, 20],
    onStatus: (status, message) => statuses.push({ status, ...(message ? { message } : {}) }),
  })
  try {
    tunnel.connect()
    const firstSocket = await waitFor(() => harness.sockets[0], 'first socket')
    await waitFor(() => findText(harness.events[0]!, 'desktop.host.hello'), 'first hello')
    sendToHost(firstSocket, {
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-1',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(() => statuses.some((item) => item.status === 'open'), 'first open')

    // Simulate network loss; client must dial again outbound with the same token.
    firstSocket.close(1011, 'network lost')
    const secondSocket = await waitFor(() => harness.sockets[1], 'second socket')
    await waitFor(() => findText(harness.events[1]!, 'desktop.host.hello'), 'second hello')
    assert.match(harness.requests[1] ?? '', /token=tunnel-token-1/)
    assert.equal((findText(harness.events[1]!, 'desktop.host.hello')!.message).tunnelToken, 'tunnel-token-1')
    sendToHost(secondSocket, {
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-2',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(
      () => statuses.filter((item) => item.status === 'connecting').length >= 2
        && statuses.filter((item) => item.status === 'open').length >= 2,
      'second open',
    )

    // Resume open rotates the tunnel token; the client reconnects immediately with the new token.
    const openCountBeforeRotate = statuses.filter((item) => item.status === 'open').length
    tunnel.updateToken({ tunnelToken: 'tunnel-token-2', tunnelUrl: harness.url, config: CONFIG })
    const thirdSocket = await waitFor(() => harness.sockets[2], 'third socket')
    await waitFor(() => findText(harness.events[2]!, 'desktop.host.hello'), 'third hello')
    assert.match(harness.requests[2] ?? '', /token=tunnel-token-2/)
    assert.equal((findText(harness.events[2]!, 'desktop.host.hello')!.message).tunnelToken, 'tunnel-token-2')
    sendToHost(thirdSocket, {
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-3',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(
      () => statuses.filter((item) => item.status === 'open').length > openCountBeforeRotate,
      'third open',
    )
  } finally {
    await tunnel.close()
    await harness.close()
  }
})

test('host tunnel stops reconnecting on auth rejection until a rotated token arrives', async () => {
  const harness = await createTunnelServer()
  const driver = new FakeHostDriver()
  const gate = createHostInputGate({ onReleaseInputs: () => driver.releaseAllInput() })
  const statuses: Array<{ status: HostTunnelConnectionStatus; message?: string }> = []
  const tunnel = createHostTunnelClient({
    sessionId: SESSION_ID,
    executorId: EXECUTOR_ID,
    tunnelUrl: harness.url,
    tunnelToken: 'expired-token',
    capabilities,
    config: CONFIG,
    driver,
    inputGate: gate,
    reconnectDelaysMs: [10, 20],
    onStatus: (status, message) => statuses.push({ status, ...(message ? { message } : {}) }),
  })
  try {
    tunnel.connect()
    const firstSocket = await waitFor(() => harness.sockets[0], 'first socket')
    await waitFor(() => findText(harness.events[0]!, 'desktop.host.hello'), 'first hello')
    sendToHost(firstSocket, {
      type: 'desktop.host.hello.ack',
      accepted: false,
      reason: 'invalid_token',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(() => statuses.some((item) => item.status === 'error' && item.message === 'invalid_token'), 'auth error')
    firstSocket.close(4401, 'invalid_token')
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(harness.sockets.length, 1)

    tunnel.updateToken({ tunnelToken: 'fresh-token' })
    const secondSocket = await waitFor(() => harness.sockets[1], 'second socket after token update')
    await waitFor(() => findText(harness.events[1]!, 'desktop.host.hello'), 'second hello')
    assert.match(harness.requests[1] ?? '', /token=fresh-token/)
    sendToHost(secondSocket, {
      type: 'desktop.host.hello.ack',
      accepted: true,
      connectionId: 'connection-2',
      heartbeatIntervalMs: 15_000,
    })
    await waitFor(() => statuses.some((item) => item.status === 'open'), 'open after rotated token')
  } finally {
    await tunnel.close()
    await harness.close()
  }
})

class FakeTunnelSocket {
  readyState = 0
  bufferedAmount = 0
  readonly sent: Array<string | Uint8Array> = []
  private listeners = new Map<string, Array<(...args: unknown[]) => void>>()

  send(data: string | Uint8Array) {
    this.sent.push(data)
  }

  close() {
    this.readyState = 3
  }

  on(event: string, listener: (...args: unknown[]) => void) {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  emit(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args)
    }
  }
}

test('host tunnel drops non-keyframes when the socket is backpressured and accepts keyframes', async () => {
  const driver = new FakeHostDriver()
  const gate = createHostInputGate({ onReleaseInputs: () => driver.releaseAllInput() })
  const socket = new FakeTunnelSocket()
  const tunnel = createHostTunnelClient({
    sessionId: SESSION_ID,
    executorId: EXECUTOR_ID,
    tunnelUrl: 'ws://127.0.0.1:1/api/computer-desktop/tunnels/ws',
    tunnelToken: 'token',
    capabilities,
    config: CONFIG,
    driver,
    inputGate: gate,
    socketFactory: () => socket as unknown as HostTunnelSocket,
    maxBufferedBytes: 1024,
  })
  tunnel.connect()
  socket.readyState = 1
  socket.emit('open')
  assert.equal(socket.sent.length, 1)
  const hello = JSON.parse(String(socket.sent[0])) as { type: string }
  assert.equal(hello.type, 'desktop.host.hello')
  socket.emit('message', Buffer.from(JSON.stringify({
    type: 'desktop.host.hello.ack',
    accepted: true,
    connectionId: 'connection-1',
    heartbeatIntervalMs: 15_000,
  })), false)
  await tunnel.flush()
  assert.equal(tunnel.getState().helloAccepted, true)
  assert.equal(tunnel.getState().capturing, true)

  socket.bufferedAmount = 2_048
  driver.emitFrame({ codec: 'h264', keyframe: false, width: 640, height: 360 })
  assert.equal(tunnel.getState().framesDropped, 1)
  assert.equal(tunnel.getState().framesSent, 0)
  driver.emitFrame({ codec: 'h264', keyframe: true, width: 640, height: 360 })

  const binaryFrames = socket.sent.filter((payload): payload is Uint8Array => payload instanceof Uint8Array)
  assert.equal(binaryFrames.length, 1)
  const decoded = decodeDesktopMediaFrame(binaryFrames[0]!)
  assert.equal(decoded?.header.keyframe, true)
  assert.equal(tunnel.getState().framesSent, 1)
  await tunnel.close()
})
