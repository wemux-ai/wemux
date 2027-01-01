import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ControlPlaneToExecutorMessage,
  DesktopViewerCapabilities,
  ExecutorDescriptor,
} from '@shared/types'
import {
  COMPUTER_DESKTOP_PROTOCOL_VERSION,
  decodeDesktopMediaFrame,
  encodeDesktopMediaFrame,
} from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { ComputerExecutorAdapter } from './computer-registry-service'
import { createComputerControlLeaseService } from './computer-control-lease-service'
import { createComputerDesktopSessionService } from './computer-desktop-session-service'
import {
  COMPUTER_DESKTOP_CLOSE_CONFLICT,
  COMPUTER_DESKTOP_CLOSE_FORBIDDEN,
  COMPUTER_DESKTOP_CLOSE_NORMAL,
  COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR,
  COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED,
  createComputerDesktopRelayService,
  negotiateDesktopCodec,
  type ComputerDesktopRelaySocket,
} from './computer-desktop-relay-service'

class FakeSocket implements ComputerDesktopRelaySocket {
  readyState = 1
  OPEN = 1
  bufferedAmount = 0
  sent: Array<string | Uint8Array> = []
  closed: { code?: number; reason?: string } | null = null

  send(data: string | Uint8Array) {
    this.sent.push(data)
  }

  close(code?: number, reason?: string) {
    this.closed = { code, reason }
    this.readyState = 3
  }

  messages(): Array<Record<string, any>> {
    return this.sent
      .filter((item): item is string => typeof item === 'string')
      .map((item) => JSON.parse(item) as Record<string, any>)
  }

  binaryMessages(): Uint8Array[] {
    return this.sent.filter((item): item is Uint8Array => item instanceof Uint8Array)
  }

  messagesOfType(type: string): Array<Record<string, any>> {
    return this.messages().filter((message) => message.type === type)
  }

  clear() {
    this.sent.length = 0
  }
}

let clockValue = '2026-12-18T00:00:00.000Z'
let sessionIdSequence = 0
let sessionTokenSequence = 0
let leaseIdSequence = 0
let relayIdSequence = 0

const advanceClock = (ms: number) => {
  clockValue = new Date(Date.parse(clockValue) + ms).toISOString()
}

const sampleHostCapabilities = (overrides: Partial<ReturnType<typeof baseHostCapabilities>> = {}) => ({
  ...baseHostCapabilities(),
  ...overrides,
})

function baseHostCapabilities() {
  return {
    protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
    os: { family: 'macos', version: '15.1', arch: 'arm64' },
    screen: {
      available: true,
      permission: 'granted' as const,
      displays: [{ id: 'display-1', width: 2560, height: 1440, scale: 1, primary: true }],
      encoders: ['h264', 'jpeg'] as Array<'h264' | 'jpeg'>,
      maxFps: 30,
    },
    input: {
      available: true,
      permission: 'granted' as const,
      methods: ['pointer', 'keyboard', 'text'] as Array<'pointer' | 'keyboard' | 'text'>,
      secureDesktopUnsupported: false,
    },
    hostVersion: '0.3.131',
  }
}

const defaultViewerCapabilities = (): DesktopViewerCapabilities => ({
  codecs: ['h264', 'jpeg'],
  decode: 'webcodecs',
  maxWidth: 1920,
  maxHeight: 1080,
  clientKind: 'web',
})

const createFakeExecutors = () => {
  const executors = new Map<string, ExecutorDescriptor>([[
    'computer-1',
    {
      executorId: 'computer-1',
      machineId: 'machine-1',
      machineName: 'mac-mini',
      name: 'Studio Mac',
      ownerUserId: 'user-a',
      visibility: 'private',
      status: 'online',
      workspaceRoot: '/tmp/wemux',
      maxConcurrency: 5,
      capabilities: ['code-execution'],
      labels: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      lastSeenAt: '2026-12-18T00:00:00.000Z',
    },
  ]])
  const sent: Array<{ executorId: string; message: ControlPlaneToExecutorMessage }> = []
  const adapter: ComputerExecutorAdapter = {
    async provisionExecutor() {
      return { ok: false, message: 'not supported' }
    },
    getExecutor(executorId) {
      return executors.get(executorId) ?? null
    },
    deleteExecutor(executorId) {
      const existing = executors.get(executorId) ?? null
      executors.delete(executorId)
      return existing
    },
    sendMessage(executorId, message) {
      sent.push({ executorId, message })
      return true
    },
  }
  return { adapter, executors, sent }
}

const setupRelay = async (options: {
  maxBufferedBytes?: number
  maxViewers?: number
  preferredCodec?: 'h264' | 'jpeg'
  hostCapabilities?: ReturnType<typeof baseHostCapabilities>
} = {}) => {
  clockValue = '2026-12-18T00:00:00.000Z'
  sessionIdSequence = 0
  sessionTokenSequence = 0
  leaseIdSequence = 0
  relayIdSequence = 0
  const { store, state } = createInMemoryComputerStore()
  await store.createOrUpdateComputer({
    id: 'computer-1',
    ownerUserId: 'user-a',
    name: 'Studio Mac',
    platform: 'macos',
    approvalStatus: 'approved',
    approvalAttempts: 0,
    accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
    leaseEpoch: 0,
    createdAt: clockValue,
    updatedAt: clockValue,
  })
  const executors = createFakeExecutors()
  const events: Array<{ type: string; [key: string]: unknown }> = []
  const sessionService = createComputerDesktopSessionService({
    store,
    executors: executors.adapter,
    now: () => clockValue,
    generateId: () => `session-id-${++sessionIdSequence}`,
    generateToken: () => `session-token-${++sessionTokenSequence}`,
    viewerTokenTtlMs: 10 * 60_000,
    idleGraceMs: 30_000,
    hostReconnectGraceMs: 30_000,
    maxViewers: options.maxViewers ?? 3,
    defaultViewerWsBaseUrl: 'ws://server.example/api/computer-desktop/viewers/ws',
    defaultTunnelUrl: 'ws://server.example/api/computer-desktop/tunnels/ws',
  })
  const leaseService = createComputerControlLeaseService({
    store,
    now: () => clockValue,
    generateId: () => `lease-${++leaseIdSequence}`,
    leaseTtlMs: 5_000,
  })
  sessionService.subscribe((event) => {
    events.push({ type: `session:${event.type}` })
  })
  leaseService.subscribe((event) => {
    events.push({ type: `lease:${event.type}` })
  })
  const relayService = createComputerDesktopRelayService({
    sessionService,
    leaseService,
    now: () => clockValue,
    generateId: () => `relay-${++relayIdSequence}`,
    maxBufferedBytes: options.maxBufferedBytes ?? 512 * 1024,
    hostHeartbeatIntervalMs: 15_000,
  })
  return { store, state, executors, sessionService, leaseService, relayService, events }
}

const latestHostTunnelToken = (executors: ReturnType<typeof createFakeExecutors>) => {
  const openMessage = executors.sent
    .filter((entry) => entry.message.type === 'computer.desktop.session.open')
    .at(-1)?.message
  assert.ok(openMessage && openMessage.type === 'computer.desktop.session.open')
  return openMessage.type === 'computer.desktop.session.open' ? openMessage.tunnelToken : ''
}

const joinViewer = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  input: Parameters<ReturnType<typeof createComputerDesktopSessionService>['createOrJoinSession']>[0]['input'] = {},
) => {
  const result = await harness.sessionService.createOrJoinSession({
    userId: 'user-a',
    computerId: 'computer-1',
    input,
    context: { ip: '10.0.0.5', userAgent: 'TestBrowser' },
  })
  if (!result.ok) {
    throw new Error(`${result.status}:${result.code}:${result.message}`)
  }
  return result.value
}

const attachHost = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  sessionId: string,
): Promise<{ socket: FakeSocket; connectionId: string }> => {
  const socket = new FakeSocket()
  const attached = await harness.relayService.attachHostConnection({ sessionId, socket })
  if (!attached.ok) {
    throw new Error(attached.reason)
  }
  return { socket, connectionId: attached.connectionId }
}

const sendHost = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  connection: { socket: FakeSocket; connectionId: string },
  sessionId: string,
  payload: Record<string, unknown> | Uint8Array,
) => {
  await harness.relayService.handleHostMessage({
    sessionId,
    connectionId: connection.connectionId,
    data: typeof payload === 'string' || payload instanceof Uint8Array
      ? payload
      : JSON.stringify(payload),
  })
}

const connectHost = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  sessionId: string,
  options: {
    tunnelToken?: string
    executorId?: string
    protocolVersion?: string
    capabilities?: ReturnType<typeof baseHostCapabilities>
    socket?: FakeSocket
  } = {},
) => {
  const socket = options.socket ?? new FakeSocket()
  const attached = await harness.relayService.attachHostConnection({ sessionId, socket })
  if (!attached.ok) {
    throw new Error(attached.reason)
  }
  const connection = { socket, connectionId: attached.connectionId }
  await sendHost(harness, connection, sessionId, {
    type: 'desktop.host.hello',
    protocolVersion: options.protocolVersion ?? COMPUTER_DESKTOP_PROTOCOL_VERSION,
    sessionId,
    tunnelToken: options.tunnelToken ?? latestHostTunnelToken(harness.executors),
    executorId: options.executorId ?? 'computer-1',
    capabilities: options.capabilities ?? sampleHostCapabilities(),
  })
  return connection
}

const attachViewer = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  sessionId: string,
  viewerId: string,
): Promise<{ socket: FakeSocket; connectionId: string }> => {
  const socket = new FakeSocket()
  const attached = await harness.relayService.attachViewerConnection({ sessionId, viewerId, socket })
  if (!attached.ok) {
    throw new Error(attached.reason)
  }
  return { socket, connectionId: attached.connectionId }
}

const sendViewer = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  connection: { socket: FakeSocket; connectionId: string },
  sessionId: string,
  viewerId: string,
  payload: Record<string, unknown>,
) => {
  await harness.relayService.handleViewerMessage({
    sessionId,
    viewerId,
    connectionId: connection.connectionId,
    data: JSON.stringify(payload),
  })
}

const viewerHello = (params: {
  sessionId: string
  viewerId: string
  token: string
  capabilities?: ReturnType<typeof defaultViewerCapabilities>
  protocolVersion?: string
}) => ({
  type: 'desktop.viewer.hello',
  protocolVersion: params.protocolVersion ?? COMPUTER_DESKTOP_PROTOCOL_VERSION,
  sessionId: params.sessionId,
  viewerId: params.viewerId,
  token: params.token,
  capabilities: params.capabilities ?? defaultViewerCapabilities(),
})

const connectViewer = async (
  harness: Awaited<ReturnType<typeof setupRelay>>,
  join: Awaited<ReturnType<typeof joinViewer>>,
  options: {
    token?: string
    sessionId?: string
    viewerId?: string
    protocolVersion?: string
    capabilities?: ReturnType<typeof defaultViewerCapabilities>
    connection?: { socket: FakeSocket; connectionId: string }
  } = {},
) => {
  const connection = options.connection ?? await attachViewer(harness, join.session.id, join.viewerId)
  await sendViewer(harness, connection, join.session.id, join.viewerId, viewerHello({
    sessionId: options.sessionId ?? join.session.id,
    viewerId: options.viewerId ?? join.viewerId,
    token: options.token ?? join.token,
    protocolVersion: options.protocolVersion,
    capabilities: options.capabilities,
  }))
  return connection
}

test('negotiateDesktopCodec chooses session-wide h264 when all viewers support WebCodecs and falls back to jpeg otherwise', () => {
  const hostBoth = sampleHostCapabilities()
  const hostJpegOnly = sampleHostCapabilities({
    screen: {
      ...baseHostCapabilities().screen,
      encoders: ['jpeg'],
    },
  })
  assert.equal(negotiateDesktopCodec({
    viewerCapabilities: [defaultViewerCapabilities()],
    hostCapabilities: hostBoth,
  }), 'h264')
  assert.equal(negotiateDesktopCodec({
    preferredCodec: 'jpeg',
    viewerCapabilities: [defaultViewerCapabilities()],
    hostCapabilities: hostBoth,
  }), 'jpeg')
  assert.equal(negotiateDesktopCodec({
    viewerCapabilities: [
      defaultViewerCapabilities(),
      { codecs: ['jpeg'], decode: 'jpeg', maxWidth: 1280, maxHeight: 720, clientKind: 'mobile' },
    ],
    hostCapabilities: hostBoth,
  }), 'jpeg')
  assert.equal(negotiateDesktopCodec({
    viewerCapabilities: [defaultViewerCapabilities()],
    hostCapabilities: hostJpegOnly,
  }), 'jpeg')
  assert.equal(negotiateDesktopCodec({
    preferredCodec: 'jpeg',
    viewerCapabilities: [],
    hostCapabilities: hostBoth,
  }), 'jpeg')
})

test('host hello negotiates configuration, viewer hello broadcasts state, and ping/status/input-rejected controls work', async () => {
  const harness = await setupRelay()
  const join = await joinViewer(harness, { clientLabel: 'Chrome', clientKind: 'web', preferredCodec: 'h264' })
  const host = await connectHost(harness, join.session.id)

  const ack = host.socket.messagesOfType('desktop.host.hello.ack').at(-1)
  assert.ok(ack)
  assert.equal(ack?.accepted, true)
  assert.equal(typeof ack?.connectionId, 'string')
  assert.equal(ack?.heartbeatIntervalMs, 15_000)
  const initialConfigure = host.socket.messagesOfType('desktop.host.configure').at(-1)
  assert.equal(initialConfigure?.reason, 'initial')
  assert.equal(initialConfigure?.config?.codec, 'h264')
  assert.equal(host.socket.messagesOfType('desktop.host.lease').at(-1)?.lease?.status, 'free')
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'active')

  const viewer = await connectViewer(harness, join)
  const stateMessage = viewer.socket.messagesOfType('desktop.session.state').at(-1)
  assert.ok(stateMessage)
  assert.equal(stateMessage?.sessionId, join.session.id)
  assert.equal(stateMessage?.status, 'active')
  assert.equal(stateMessage?.codec, 'h264')
  assert.equal(stateMessage?.lease?.status, 'free')
  assert.equal(stateMessage?.computer?.name, 'Studio Mac')
  assert.equal(stateMessage?.viewers?.length, 1)
  assert.equal(stateMessage?.viewers?.[0]?.viewerId, join.viewerId)
  assert.equal(stateMessage?.hostCapabilities?.hostVersion, '0.3.131')
  const viewerJoinConfigure = host.socket.messagesOfType('desktop.host.configure').at(-1)
  assert.equal(viewerJoinConfigure?.reason, 'viewer_join')
  assert.equal(viewerJoinConfigure?.config?.codec, 'h264')

  viewer.socket.clear()
  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.ping',
    pingId: 'ping-1',
  })
  assert.equal(viewer.socket.messagesOfType('desktop.pong').at(-1)?.pingId, 'ping-1')

  await sendHost(harness, host, join.session.id, {
    type: 'desktop.host.status',
    sessionId: join.session.id,
    status: 'error',
    error: { code: 'permission_denied', message: 'Screen recording denied' },
  })
  const erroredState = viewer.socket.messagesOfType('desktop.session.state').at(-1)
  assert.deepEqual(erroredState?.error, {
    code: 'permission_denied',
    message: 'Screen recording denied',
  })

  const hostLeaseCountBefore = host.socket.messagesOfType('desktop.host.lease').length
  await sendHost(harness, host, join.session.id, {
    type: 'desktop.host.input.rejected',
    sessionId: join.session.id,
    seq: 7,
    reason: 'stale_lease',
  })
  assert.equal(host.socket.messagesOfType('desktop.host.lease').length, hostLeaseCountBefore + 1)
  assert.ok(harness.state.audits.some((event) => (
    event.eventType === 'input.rejected' && event.metadata?.reason === 'host:stale_lease'
  )))

  const pingId = await harness.relayService.pingHost(join.session.id, 'host-ping-1')
  assert.equal(pingId, 'host-ping-1')
  assert.equal(host.socket.messagesOfType('desktop.host.ping').at(-1)?.pingId, 'host-ping-1')
  await sendHost(harness, host, join.session.id, {
    type: 'desktop.host.pong',
    pingId: 'host-ping-1',
  })
  assert.equal(host.socket.closed, null)
})

test('codec negotiation updates the session and reconfigures the host when viewers join and leave', async () => {
  const harness = await setupRelay()
  const firstJoin = await joinViewer(harness)
  const host = await connectHost(harness, firstJoin.session.id)
  const firstViewer = await connectViewer(harness, firstJoin)
  assert.equal((await harness.store.getDesktopSession(firstJoin.session.id))?.codec, 'h264')
  assert.equal(firstViewer.socket.messagesOfType('desktop.session.state').at(-1)?.codec, 'h264')

  const secondJoin = await joinViewer(harness, { clientKind: 'mobile' })
  const secondViewer = await connectViewer(harness, secondJoin, {
    capabilities: {
      codecs: ['jpeg'],
      decode: 'jpeg',
      maxWidth: 1280,
      maxHeight: 720,
      clientKind: 'mobile',
    },
  })
  assert.equal((await harness.store.getDesktopSession(firstJoin.session.id))?.codec, 'jpeg')
  assert.equal(firstViewer.socket.messagesOfType('desktop.session.state').at(-1)?.codec, 'jpeg')
  assert.equal(secondViewer.socket.messagesOfType('desktop.session.state').at(-1)?.codec, 'jpeg')
  const changedToJpeg = host.socket.messagesOfType('desktop.host.configure').at(-1)
  assert.equal(changedToJpeg?.reason, 'codec_change')
  assert.equal(changedToJpeg?.config?.codec, 'jpeg')

  await harness.relayService.handleViewerDisconnected({
    sessionId: firstJoin.session.id,
    viewerId: secondJoin.viewerId,
    connectionId: secondViewer.connectionId,
  })
  assert.equal((await harness.store.getDesktopSession(firstJoin.session.id))?.codec, 'h264')
  assert.equal(firstViewer.socket.messagesOfType('desktop.session.state').at(-1)?.codec, 'h264')
  const changedBack = host.socket.messagesOfType('desktop.host.configure').at(-1)
  assert.equal(changedBack?.reason, 'codec_change')
  assert.equal(changedBack?.config?.codec, 'h264')
})

test('media frames fan out to viewers and slow viewers drop non-keyframes until the next keyframe', async () => {
  const harness = await setupRelay({ maxBufferedBytes: 1_000 })
  const firstJoin = await joinViewer(harness)
  const host = await connectHost(harness, firstJoin.session.id)
  const firstViewer = await connectViewer(harness, firstJoin)
  const secondJoin = await joinViewer(harness)
  const secondViewer = await connectViewer(harness, secondJoin)
  firstViewer.socket.clear()
  secondViewer.socket.clear()

  const sendFrame = async (seq: number, keyframe: boolean) => {
    const payload = new Uint8Array([1, 2, seq % 250])
    const frame = encodeDesktopMediaFrame({
      type: 'desktop.frame',
      sessionId: firstJoin.session.id,
      seq,
      codec: 'h264',
      keyframe,
      tsMs: seq,
      width: 1920,
      height: 1080,
    }, payload)
    await sendHost(harness, host, firstJoin.session.id, frame)
  }

  await sendFrame(0, false)
  assert.equal(firstViewer.socket.binaryMessages().length, 1)
  assert.equal(secondViewer.socket.binaryMessages().length, 1)
  const decoded = decodeDesktopMediaFrame(firstViewer.socket.binaryMessages()[0])
  assert.equal(decoded?.header.seq, 0)

  secondViewer.socket.bufferedAmount = 1_000
  await sendFrame(1, false)
  assert.equal(firstViewer.socket.binaryMessages().length, 2)
  assert.equal(secondViewer.socket.binaryMessages().length, 1)

  secondViewer.socket.bufferedAmount = 0
  await sendFrame(2, false)
  await sendFrame(3, true)
  assert.equal(secondViewer.socket.binaryMessages().length, 2)
  assert.equal(decodeDesktopMediaFrame(secondViewer.socket.binaryMessages()[1])?.header.seq, 3)

  await sendFrame(4, false)
  assert.equal(secondViewer.socket.binaryMessages().length, 3)

  secondViewer.socket.bufferedAmount = 1_000
  await sendFrame(5, true)
  assert.equal(secondViewer.socket.binaryMessages().length, 3)
  secondViewer.socket.bufferedAmount = 0
  await sendFrame(6, false)
  assert.equal(secondViewer.socket.binaryMessages().length, 3)
  await sendFrame(7, true)
  assert.equal(secondViewer.socket.binaryMessages().length, 4)
  assert.equal(firstViewer.socket.binaryMessages().length, 8)

  await sendHost(harness, host, firstJoin.session.id, new Uint8Array([0, 0, 0, 1]))
  assert.equal(host.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
})

test('relay lease flow grants, rejects busy, takes over with control_lost, fences input, and releases on disconnect', async () => {
  const harness = await setupRelay()
  const firstJoin = await joinViewer(harness)
  const host = await connectHost(harness, firstJoin.session.id)
  const firstViewer = await connectViewer(harness, firstJoin)
  const secondJoin = await joinViewer(harness)
  const secondViewer = await connectViewer(harness, secondJoin)
  host.socket.clear()
  firstViewer.socket.clear()
  secondViewer.socket.clear()

  await sendViewer(harness, firstViewer, firstJoin.session.id, firstJoin.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  const firstGranted = firstViewer.socket.messagesOfType('desktop.control.granted').at(-1)
  assert.equal(firstGranted?.lease?.status, 'controlled')
  assert.equal(firstGranted?.lease?.epoch, 1)
  const firstLeaseId = firstGranted?.lease?.leaseId as string
  assert.equal(firstViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.epoch, 1)
  assert.equal(secondViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.epoch, 1)
  assert.equal(host.socket.messagesOfType('desktop.host.lease').at(-1)?.lease?.epoch, 1)

  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  const busyRejection = secondViewer.socket.messagesOfType('desktop.lease.rejected').at(-1)
  assert.equal(busyRejection?.reason, 'control_busy')
  assert.equal(busyRejection?.holder?.kind, 'human')
  assert.equal((await harness.leaseService.getLeaseState({ computerId: 'computer-1' })).epoch, 1)

  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.lease.takeover',
    surface: 'pointer',
  })
  const lostMessage = firstViewer.socket.messagesOfType('desktop.control.lost').at(-1)
  assert.equal(lostMessage?.reason, 'takeover')
  assert.equal(lostMessage?.newHolder?.kind, 'human')
  const hostControlLost = host.socket.messagesOfType('desktop.host.control_lost').at(-1)
  assert.equal(hostControlLost?.leaseId, firstLeaseId)
  assert.equal(hostControlLost?.epoch, 1)
  assert.equal(hostControlLost?.reason, 'takeover')
  const hostLeaseAfterTakeover = host.socket.messagesOfType('desktop.host.lease').at(-1)
  assert.equal(hostLeaseAfterTakeover?.lease?.epoch, 2)
  const secondGranted = secondViewer.socket.messagesOfType('desktop.control.granted').at(-1)
  assert.equal(secondGranted?.lease?.epoch, 2)
  const secondLeaseId = secondGranted?.lease?.leaseId as string

  host.socket.clear()
  firstViewer.socket.clear()
  secondViewer.socket.clear()
  await sendViewer(harness, firstViewer, firstJoin.session.id, firstJoin.viewerId, {
    type: 'desktop.input.event',
    surface: 'pointer',
    leaseId: firstLeaseId,
    epoch: 1,
    seq: 0,
    event: { kind: 'pointer.move', x: 10, y: 20 },
  })
  assert.equal(firstViewer.socket.messagesOfType('desktop.input.rejected').at(-1)?.seq, 0)
  assert.equal(firstViewer.socket.messagesOfType('desktop.input.rejected').at(-1)?.reason, 'control_lost')
  assert.equal(host.socket.messagesOfType('desktop.host.input').length, 0)

  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.input.event',
    surface: 'pointer',
    leaseId: secondLeaseId,
    epoch: 2,
    seq: 0,
    event: { kind: 'pointer.move', x: 120, y: 240, displayId: 'display-1', extra: 'ignored' },
  })
  const forwardedInput = host.socket.messagesOfType('desktop.host.input').at(-1)
  assert.equal(forwardedInput?.leaseId, secondLeaseId)
  assert.equal(forwardedInput?.epoch, 2)
  assert.equal(forwardedInput?.seq, 0)
  assert.deepEqual(forwardedInput?.event, {
    kind: 'pointer.move',
    x: 120,
    y: 240,
    displayId: 'display-1',
  })

  secondViewer.socket.clear()
  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.lease.heartbeat',
    leaseId: secondLeaseId,
    epoch: 2,
  })
  assert.equal(secondViewer.socket.messagesOfType('desktop.lease.rejected').length, 0)

  await sendViewer(harness, firstViewer, firstJoin.session.id, firstJoin.viewerId, {
    type: 'desktop.lease.heartbeat',
    leaseId: firstLeaseId,
    epoch: 1,
  })
  assert.equal(firstViewer.socket.messagesOfType('desktop.lease.rejected').at(-1)?.reason, 'control_lost')

  host.socket.clear()
  secondViewer.socket.clear()
  firstViewer.socket.clear()
  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.lease.release',
    surface: 'pointer',
  })
  assert.equal(secondViewer.socket.messagesOfType('desktop.control.lost').at(-1)?.reason, 'released')
  assert.equal(secondViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.status, 'free')
  assert.equal(firstViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.status, 'free')
  assert.equal(host.socket.messagesOfType('desktop.host.lease').at(-1)?.lease?.status, 'free')

  await sendViewer(harness, firstViewer, firstJoin.session.id, firstJoin.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  assert.equal(firstViewer.socket.messagesOfType('desktop.control.granted').at(-1)?.lease?.epoch, 3)
  host.socket.clear()
  secondViewer.socket.clear()
  await harness.relayService.handleViewerDisconnected({
    sessionId: firstJoin.session.id,
    viewerId: firstJoin.viewerId,
    connectionId: firstViewer.connectionId,
  })
  assert.equal((await harness.store.getViewer(firstJoin.viewerId))?.status, 'disconnected')
  assert.equal(secondViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.status, 'free')
  assert.equal(host.socket.messagesOfType('desktop.host.lease').at(-1)?.lease?.status, 'free')
  assert.equal((await harness.leaseService.getLeaseState({ computerId: 'computer-1' })).status, 'free')
})

test('token checks, protocol errors, tunnel conflicts, host reconnect rotation, and viewer replacement clean up correctly', async () => {
  const harness = await setupRelay()
  const join = await joinViewer(harness)
  const host = await connectHost(harness, join.session.id)

  const badTokenHost = await connectHost(harness, join.session.id, { tunnelToken: 'invalid-token' })
  assert.equal(badTokenHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.accepted, false)
  assert.equal(badTokenHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'invalid_token')
  assert.equal(badTokenHost.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED)

  const wrongExecutorHost = await connectHost(harness, join.session.id, { executorId: 'computer-2' })
  assert.equal(wrongExecutorHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'executor_mismatch')
  assert.equal(wrongExecutorHost.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_FORBIDDEN)

  const wrongProtocolHost = await connectHost(harness, join.session.id, { protocolVersion: 'desktop.v0' })
  assert.equal(wrongProtocolHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'protocol_mismatch')
  assert.equal(wrongProtocolHost.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)

  const conflictHost = await connectHost(harness, join.session.id)
  assert.equal(conflictHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'tunnel_conflict')
  assert.equal(conflictHost.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_CONFLICT)
  assert.equal(host.socket.closed, null)

  const badTokenViewer = await connectViewer(harness, join, { token: 'wrong-viewer-token' })
  assert.equal(badTokenViewer.socket.messagesOfType('desktop.error').at(-1)?.code, 'unauthorized')
  assert.equal(badTokenViewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED)
  await harness.relayService.handleViewerDisconnected({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    connectionId: badTokenViewer.connectionId,
  })

  const wrongProtocolViewer = await connectViewer(harness, join, { protocolVersion: 'desktop.v0' })
  assert.equal(wrongProtocolViewer.socket.messagesOfType('desktop.error').at(-1)?.code, 'protocol_mismatch')
  assert.equal(wrongProtocolViewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
  await harness.relayService.handleViewerDisconnected({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    connectionId: wrongProtocolViewer.connectionId,
  })

  const binaryViewer = await connectViewer(harness, join)
  await harness.relayService.handleViewerMessage({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    connectionId: binaryViewer.connectionId,
    data: new Uint8Array([1, 2, 3]),
  })
  assert.equal(binaryViewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
  await harness.relayService.handleViewerDisconnected({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    connectionId: binaryViewer.connectionId,
  })

  // Host reconnect rotates token, releases lease, and resumes with the new token.
  const activeViewer = await connectViewer(harness, join)
  await sendViewer(harness, activeViewer, join.session.id, join.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  activeViewer.socket.clear()
  const oldTunnelToken = latestHostTunnelToken(harness.executors)
  await harness.relayService.handleHostDisconnected({
    sessionId: join.session.id,
    connectionId: host.connectionId,
  })
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'waiting_host')
  const resumedOpen = harness.executors.sent
    .filter((entry) => entry.message.type === 'computer.desktop.session.open')
    .at(-1)?.message
  assert.ok(resumedOpen && resumedOpen.type === 'computer.desktop.session.open')
  if (!resumedOpen || resumedOpen.type !== 'computer.desktop.session.open') {
    return
  }
  assert.equal(resumedOpen.resume, true)
  assert.notEqual(resumedOpen.tunnelToken, oldTunnelToken)
  assert.equal((await harness.sessionService.validateHostTunnelToken({
    sessionId: join.session.id,
    token: oldTunnelToken,
  })).ok, false)
  assert.equal((await harness.sessionService.validateHostTunnelToken({
    sessionId: join.session.id,
    token: resumedOpen.tunnelToken,
  })).ok, true)
  assert.equal(activeViewer.socket.messagesOfType('desktop.control.lost').at(-1)?.reason, 'host_disconnected')
  assert.equal(activeViewer.socket.messagesOfType('desktop.lease.state').at(-1)?.lease?.status, 'free')
  assert.equal(activeViewer.socket.messagesOfType('desktop.session.state').at(-1)?.status, 'waiting_host')

  const reconnectedHost = await connectHost(harness, join.session.id, { tunnelToken: resumedOpen.tunnelToken })
  assert.equal(reconnectedHost.socket.messagesOfType('desktop.host.hello.ack').at(-1)?.accepted, true)
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'active')
  assert.equal(activeViewer.socket.messagesOfType('desktop.session.state').at(-1)?.status, 'active')
  await harness.relayService.handleHostDisconnected({
    sessionId: join.session.id,
    connectionId: host.connectionId,
  })
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'active')

  // A newer viewer connection for the same viewer replaces the old socket and releases its lease.
  await sendViewer(harness, activeViewer, join.session.id, join.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  const replacement = await attachViewer(harness, join.session.id, join.viewerId)
  assert.equal(activeViewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_CONFLICT)
  assert.equal((await harness.leaseService.getLeaseState({ computerId: 'computer-1' })).status, 'free')
  await sendViewer(harness, replacement, join.session.id, join.viewerId, viewerHello({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    token: join.token,
  }))
  assert.equal((await harness.store.getViewer(join.viewerId))?.status, 'connected')
  await harness.relayService.handleViewerDisconnected({
    sessionId: join.session.id,
    viewerId: join.viewerId,
    connectionId: activeViewer.connectionId,
  })
  assert.equal((await harness.store.getViewer(join.viewerId))?.status, 'connected')
})

test('session close and computer revocation close active viewer/host sockets with matching reasons and codes', async () => {
  const harness = await setupRelay()
  const join = await joinViewer(harness)
  const host = await connectHost(harness, join.session.id)
  const viewer = await connectViewer(harness, join)
  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  viewer.socket.clear()
  host.socket.clear()
  await harness.sessionService.closeSession({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: join.session.id,
    reason: 'owner_closed',
  })
  assert.equal(viewer.socket.messagesOfType('desktop.control.lost').at(-1)?.reason, 'session_closed')
  assert.equal(viewer.socket.messagesOfType('desktop.session.state').at(-1)?.status, 'closed')
  assert.equal(viewer.socket.messagesOfType('desktop.session.state').at(-1)?.closeReason, 'owner_closed')
  assert.equal(viewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_NORMAL)
  assert.equal(host.socket.messagesOfType('desktop.host.control_lost').at(-1)?.reason, 'session_closed')
  assert.equal(host.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_NORMAL)
  assert.equal(viewer.socket.closed?.reason?.includes('owner_closed'), true)

  const revokeHarness = await setupRelay()
  const revokeJoin = await joinViewer(revokeHarness)
  const revokeHost = await connectHost(revokeHarness, revokeJoin.session.id)
  const revokeViewer = await connectViewer(revokeHarness, revokeJoin)
  await sendViewer(revokeHarness, revokeViewer, revokeJoin.session.id, revokeJoin.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  await revokeHarness.store.closeActiveDesktopSessions({
    computerId: 'computer-1',
    closedAt: clockValue,
    reason: 'computer_revoked',
  })
  revokeViewer.socket.clear()
  revokeHost.socket.clear()
  await revokeHarness.relayService.handleComputerSessionsClosed({
    computerId: 'computer-1',
    reason: 'computer_revoked',
    at: clockValue,
  })
  assert.equal(revokeViewer.socket.messagesOfType('desktop.control.lost').at(-1)?.reason, 'computer_revoked')
  assert.equal(revokeViewer.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED)
  assert.equal(revokeHost.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED)
})

test('viewer display selection requires the active controller and broadcasts active display', async () => {
  const harness = await setupRelay()
  const join = await joinViewer(harness)
  const secondJoin = await joinViewer(harness)
  const multiDisplayCapabilities = sampleHostCapabilities({
    screen: {
      ...baseHostCapabilities().screen,
      displays: [
        { id: 'display-1', width: 2560, height: 1440, scale: 1, primary: true },
        { id: 'display-2', width: 1920, height: 1080, scale: 1, primary: false },
      ],
    },
  })
  const host = await connectHost(harness, join.session.id, { capabilities: multiDisplayCapabilities })
  const viewer = await connectViewer(harness, join)
  const secondViewer = await connectViewer(harness, secondJoin)
  host.socket.clear()
  viewer.socket.clear()
  secondViewer.socket.clear()

  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.display.select',
    displayId: 'display-2',
  })
  const notControllerBefore = viewer.socket.messagesOfType('desktop.display.rejected').at(-1)
  assert.equal(notControllerBefore?.displayId, 'display-2')
  assert.equal(notControllerBefore?.reason, 'not_controller')
  assert.equal(host.socket.messagesOfType('desktop.host.display.select').length, 0)

  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.lease.acquire',
    surface: 'pointer',
  })
  assert.equal(viewer.socket.messagesOfType('desktop.control.granted').length, 1)
  host.socket.clear()
  viewer.socket.clear()
  secondViewer.socket.clear()

  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.display.select',
    displayId: 'display-2',
  })
  const selectMessage = host.socket.messagesOfType('desktop.host.display.select').at(-1)
  assert.equal(selectMessage?.displayId, 'display-2')
  assert.equal(selectMessage?.sessionId, join.session.id)

  await sendHost(harness, host, join.session.id, {
    type: 'desktop.host.status',
    sessionId: join.session.id,
    status: 'capturing',
    activeDisplayId: 'display-2',
  })
  const state = viewer.socket.messagesOfType('desktop.session.state').at(-1)
  assert.equal(state?.activeDisplayId, 'display-2')

  secondViewer.socket.clear()
  const hostMessageCount = host.socket.messagesOfType('desktop.host.display.select').length
  await sendViewer(harness, secondViewer, secondJoin.session.id, secondJoin.viewerId, {
    type: 'desktop.display.select',
    displayId: 'display-1',
  })
  const secondRejected = secondViewer.socket.messagesOfType('desktop.display.rejected').at(-1)
  assert.equal(secondRejected?.displayId, 'display-1')
  assert.equal(secondRejected?.reason, 'not_controller')
  assert.equal(host.socket.messagesOfType('desktop.host.display.select').length, hostMessageCount)

  viewer.socket.clear()
  await sendViewer(harness, viewer, join.session.id, join.viewerId, {
    type: 'desktop.display.select',
    displayId: 'missing-display',
  })
  const rejected = viewer.socket.messagesOfType('desktop.display.rejected').at(-1)
  assert.equal(rejected?.displayId, 'missing-display')
  assert.equal(rejected?.reason, 'invalid_display')
  assert.equal(host.socket.messagesOfType('desktop.host.display.select').length, hostMessageCount)

  await sendHost(harness, host, join.session.id, {
    type: 'desktop.host.status',
    sessionId: join.session.id,
    status: 'capturing',
    activeDisplayId: '',
  })
  assert.equal(host.socket.closed?.code, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
})
