import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'

import type { ControlPlaneToExecutorMessage, ExecutorDescriptor } from '@shared/types'
import { COMPUTER_DESKTOP_PROTOCOL_VERSION } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { ComputerExecutorAdapter } from '../services/computer-registry-service'
import { createComputerControlLeaseService } from '../services/computer-control-lease-service'
import { createComputerDesktopSessionService } from '../services/computer-desktop-session-service'
import {
  createComputerDesktopRelayService,
  type ComputerDesktopRelaySocket,
} from '../services/computer-desktop-relay-service'
import {
  registerComputerDesktopTunnelWsRoute,
  registerComputerDesktopViewerWsRoute,
} from './computer-desktop-ws-routes'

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

  messagesOfType(type: string) {
    return this.messages().filter((message) => message.type === type)
  }
}

type CapturedRouteConfig = {
  onOpen?: (event: Event, ws: any) => unknown
  onMessage?: (event: MessageEvent<unknown>, ws: any) => unknown
  onClose?: () => unknown
}

const createFakeUpgrade = () => {
  let capturedConfig: CapturedRouteConfig | null = null
  let upgradeCount = 0
  const upgradeWebSocket = (create: (c: any) => CapturedRouteConfig) => async (c: any) => {
    capturedConfig = create(c)
    upgradeCount += 1
    return new Response(null, { status: 200 })
  }
  return {
    upgradeWebSocket,
    getConfig() {
      return capturedConfig
    },
    getUpgradeCount() {
      return upgradeCount
    },
    reset() {
      capturedConfig = null
      upgradeCount = 0
    },
  }
}

let clockValue = '2026-12-18T00:00:00.000Z'

const sampleHostCapabilities = () => ({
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
})

const viewerCapabilities = () => ({
  codecs: ['h264', 'jpeg'] as Array<'h264' | 'jpeg'>,
  decode: 'webcodecs' as const,
  maxWidth: 1920,
  maxHeight: 1080,
  clientKind: 'web' as const,
})

const setup = async () => {
  clockValue = '2026-12-18T00:00:00.000Z'
  let sessionId = 0
  let tokenId = 0
  let leaseId = 0
  let connectionId = 0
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
      createdAt: clockValue,
      lastSeenAt: clockValue,
    },
  ]])
  const sentExecutors: Array<{ executorId: string; message: ControlPlaneToExecutorMessage }> = []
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
      sentExecutors.push({ executorId, message })
      return true
    },
  }
  const sessionService = createComputerDesktopSessionService({
    store,
    executors: adapter,
    now: () => clockValue,
    generateId: () => `session-id-${++sessionId}`,
    generateToken: () => `token-${++tokenId}`,
    defaultViewerWsBaseUrl: 'ws://server.example/api/computer-desktop/viewers/ws',
    defaultTunnelUrl: 'ws://server.example/api/computer-desktop/tunnels/ws',
  })
  const leaseService = createComputerControlLeaseService({
    store,
    now: () => clockValue,
    generateId: () => `lease-${++leaseId}`,
  })
  const relayService = createComputerDesktopRelayService({
    sessionService,
    leaseService,
    now: () => clockValue,
    generateId: () => `connection-${++connectionId}`,
  })
  const upgrade = createFakeUpgrade()
  const app = new Hono()
  registerComputerDesktopViewerWsRoute(app, upgrade.upgradeWebSocket as any, {
    sessionService,
    relayService,
    now: () => clockValue,
  })
  registerComputerDesktopTunnelWsRoute(app, upgrade.upgradeWebSocket as any, {
    sessionService,
    relayService,
    now: () => clockValue,
  })
  const join = await sessionService.createOrJoinSession({
    userId: 'user-a',
    computerId: 'computer-1',
    input: { clientKind: 'web', clientLabel: 'Browser' },
  })
  if (!join.ok) {
    throw new Error(join.message)
  }
  const openMessage = sentExecutors.find((entry) => entry.message.type === 'computer.desktop.session.open')?.message
  if (!openMessage || openMessage.type !== 'computer.desktop.session.open') {
    throw new Error('missing host open message')
  }
  return {
    app,
    upgrade,
    store,
    state,
    sessionService,
    relayService,
    sentExecutors,
    join: join.value,
    hostTunnelToken: openMessage.tunnelToken,
  }
}

test('viewer WebSocket route rejects missing/invalid/rotated/revoked tokens before upgrade', async () => {
  const harness = await setup()
  const { app, upgrade, join, sessionService } = harness

  const missing = await app.request('/api/computer-desktop/viewers/ws')
  assert.equal(missing.status, 401)
  assert.equal(upgrade.getConfig(), null)

  const badToken = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${join.session.id}&viewer_id=${join.viewerId}&token=bad`,
  )
  assert.equal(badToken.status, 401)
  assert.equal(upgrade.getConfig(), null)

  const valid = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${join.session.id}&viewer_id=${join.viewerId}&token=${join.token}`,
  )
  assert.equal(valid.status, 200)
  assert.ok(upgrade.getConfig())
  const viewerSocket = new FakeSocket()
  const config = upgrade.getConfig()!
  await config.onOpen?.({} as Event, viewerSocket)
  await config.onMessage?.({
    data: JSON.stringify({
      type: 'desktop.viewer.hello',
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      sessionId: join.session.id,
      viewerId: join.viewerId,
      token: join.token,
      capabilities: viewerCapabilities(),
    }),
  } as MessageEvent<unknown>, viewerSocket)
  assert.equal(viewerSocket.messagesOfType('desktop.session.state').at(-1)?.status, 'opening')
  await config.onMessage?.({
    data: JSON.stringify({ type: 'desktop.ping', pingId: 'p1' }),
  } as MessageEvent<unknown>, viewerSocket)
  assert.equal(viewerSocket.messagesOfType('desktop.pong').at(-1)?.pingId, 'p1')
  await config.onClose?.()
  assert.equal((await harness.store.getViewer(join.viewerId))?.status, 'disconnected')

  const renewed = await sessionService.renewViewerToken({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: join.session.id,
    viewerId: join.viewerId,
  })
  assert.equal(renewed.ok, true)
  if (!renewed.ok) {
    return
  }
  const oldTokenUpgrade = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${join.session.id}&viewer_id=${join.viewerId}&token=${join.token}`,
  )
  assert.equal(oldTokenUpgrade.status, 401)

  const secondJoinResult = await sessionService.createOrJoinSession({
    userId: 'user-a',
    computerId: 'computer-1',
    input: { clientKind: 'desktop' },
  })
  assert.equal(secondJoinResult.ok, true)
  if (!secondJoinResult.ok) {
    return
  }
  const secondJoin = secondJoinResult.value
  const secondUpgrade = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${secondJoin.session.id}&viewer_id=${secondJoin.viewerId}&token=${secondJoin.token}`,
  )
  assert.equal(secondUpgrade.status, 200)
  const secondConfig = upgrade.getConfig()!
  const secondSocket = new FakeSocket()
  await secondConfig.onOpen?.({} as Event, secondSocket)
  // Rotate the token after query auth but before hello; hello must re-validate and close 4401.
  await sessionService.renewViewerToken({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: secondJoin.session.id,
    viewerId: secondJoin.viewerId,
  })
  await secondConfig.onMessage?.({
    data: JSON.stringify({
      type: 'desktop.viewer.hello',
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      sessionId: secondJoin.session.id,
      viewerId: secondJoin.viewerId,
      token: secondJoin.token,
      capabilities: viewerCapabilities(),
    }),
  } as MessageEvent<unknown>, secondSocket)
  assert.equal(secondSocket.messagesOfType('desktop.error').at(-1)?.code, 'unauthorized')
  assert.equal(secondSocket.closed?.code, 4401)

  await sessionService.leaveViewer({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: secondJoin.session.id,
    viewerId: secondJoin.viewerId,
  })
  const leftUpgrade = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${secondJoin.session.id}&viewer_id=${secondJoin.viewerId}&token=${secondJoin.token}`,
  )
  assert.equal(leftUpgrade.status, 401)

  await sessionService.closeSession({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: join.session.id,
  })
  const closedUpgrade = await app.request(
    `/api/computer-desktop/viewers/ws?session_id=${join.session.id}&viewer_id=${join.viewerId}&token=${renewed.value.token}`,
  )
  assert.equal(closedUpgrade.status, 401)
})

test('host tunnel WebSocket route validates tunnel tokens, closes mismatched executors, and cleans up on close', async () => {
  const harness = await setup()
  const { app, upgrade, join, hostTunnelToken, sessionService } = harness

  const missing = await app.request('/api/computer-desktop/tunnels/ws')
  assert.equal(missing.status, 401)
  const badToken = await app.request(
    `/api/computer-desktop/tunnels/ws?session_id=${join.session.id}&token=wrong`,
  )
  assert.equal(badToken.status, 401)

  const valid = await app.request(
    `/api/computer-desktop/tunnels/ws?session_id=${join.session.id}&token=${hostTunnelToken}`,
  )
  assert.equal(valid.status, 200)
  const wrongExecutorSocket = new FakeSocket()
  const wrongExecutorConfig = upgrade.getConfig()!
  await wrongExecutorConfig.onOpen?.({} as Event, wrongExecutorSocket)
  await wrongExecutorConfig.onMessage?.({
    data: JSON.stringify({
      type: 'desktop.host.hello',
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      sessionId: join.session.id,
      tunnelToken: hostTunnelToken,
      executorId: 'computer-2',
      capabilities: sampleHostCapabilities(),
    }),
  } as MessageEvent<unknown>, wrongExecutorSocket)
  assert.equal(wrongExecutorSocket.messagesOfType('desktop.host.hello.ack').at(-1)?.accepted, false)
  assert.equal(wrongExecutorSocket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'executor_mismatch')
  assert.equal(wrongExecutorSocket.closed?.code, 4403)

  const secondUpgrade = await app.request(
    `/api/computer-desktop/tunnels/ws?session_id=${join.session.id}&token=${hostTunnelToken}`,
  )
  assert.equal(secondUpgrade.status, 200)
  const hostSocket = new FakeSocket()
  const hostConfig = upgrade.getConfig()!
  await hostConfig.onOpen?.({} as Event, hostSocket)
  await hostConfig.onMessage?.({
    data: JSON.stringify({
      type: 'desktop.host.hello',
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      sessionId: join.session.id,
      tunnelToken: hostTunnelToken,
      executorId: 'computer-1',
      capabilities: sampleHostCapabilities(),
    }),
  } as MessageEvent<unknown>, hostSocket)
  const ack = hostSocket.messagesOfType('desktop.host.hello.ack').at(-1)
  assert.equal(ack?.accepted, true)
  assert.equal(typeof ack?.connectionId, 'string')
  assert.equal(hostSocket.messagesOfType('desktop.host.configure').at(-1)?.reason, 'initial')
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'active')

  await hostConfig.onClose?.()
  assert.equal((await harness.store.getDesktopSession(join.session.id))?.status, 'waiting_host')
  const reopened = harness.sentExecutors
    .filter((entry) => entry.message.type === 'computer.desktop.session.open')
    .at(-1)?.message
  assert.ok(reopened && reopened.type === 'computer.desktop.session.open')
  if (reopened && reopened.type === 'computer.desktop.session.open') {
    assert.equal(reopened.resume, true)
    assert.notEqual(reopened.tunnelToken, hostTunnelToken)
  }

  // Query auth accepted the old token, then the service rotated it before hello.
  const rotating = await setup()
  const rotatingValid = await rotating.app.request(
    `/api/computer-desktop/tunnels/ws?session_id=${rotating.join.session.id}&token=${rotating.hostTunnelToken}`,
  )
  assert.equal(rotatingValid.status, 200)
  const rotatingConfig = rotating.upgrade.getConfig()!
  const rotatingSocket = new FakeSocket()
  await rotatingConfig.onOpen?.({} as Event, rotatingSocket)
  await rotating.sessionService.markHostConnected({
    sessionId: rotating.join.session.id,
    connectionId: 'manual-host',
    executorId: 'computer-1',
  })
  await rotating.sessionService.markHostDisconnected({
    sessionId: rotating.join.session.id,
    connectionId: 'manual-host',
  })
  await rotatingConfig.onMessage?.({
    data: JSON.stringify({
      type: 'desktop.host.hello',
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      sessionId: rotating.join.session.id,
      tunnelToken: rotating.hostTunnelToken,
      executorId: 'computer-1',
      capabilities: sampleHostCapabilities(),
    }),
  } as MessageEvent<unknown>, rotatingSocket)
  assert.equal(rotatingSocket.messagesOfType('desktop.host.hello.ack').at(-1)?.reason, 'invalid_token')
  assert.equal(rotatingSocket.closed?.code, 4401)
})
