import assert from 'node:assert/strict'
import test from 'node:test'

import type { ControlPlaneToExecutorMessage, ExecutorDescriptor } from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import type { ComputerExecutorAdapter } from './computer-registry-service'
import type { ComputerGate } from './gate/computer-gate'
import {
  createComputerDesktopSessionService,
  type ComputerDesktopSessionEvent,
  type ComputerDesktopSessionServiceDependencies,
} from './computer-desktop-session-service'

let clockValue = '2026-12-18T00:00:00.000Z'
let idSequence = 0

const advanceClock = (ms: number) => {
  clockValue = new Date(Date.parse(clockValue) + ms).toISOString()
}

const sampleHostCapabilities = () => ({
  protocolVersion: 'computer-desktop.v1',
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

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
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
  ...overrides,
})

const createFakeExecutors = () => {
  const executors = new Map<string, ExecutorDescriptor>([['computer-1', createExecutor()]])
  const sent: Array<{ executorId: string; message: ControlPlaneToExecutorMessage }> = []
  const adapter: ComputerExecutorAdapter = {
    async provisionExecutor() {
      return { ok: false, message: 'not supported in session tests' }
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

const createSessionHarness = async (options: {
  overrides?: Partial<ComputerDesktopSessionServiceDependencies>
  approvalStatus?: 'pending_approval' | 'approved' | 'rejected' | 'revoked'
  allowRemoteDesktop?: boolean
  executorStatus?: ExecutorDescriptor['status']
  gate?: ComputerGate
} = {}) => {
  clockValue = '2026-12-18T00:00:00.000Z'
  idSequence = 0
  const { store, state } = createInMemoryComputerStore()
  await store.createOrUpdateComputer({
    id: 'computer-1',
    ownerUserId: 'user-a',
    name: 'Studio Mac',
    platform: 'macos',
    approvalStatus: options.approvalStatus ?? 'approved',
    approvalAttempts: 0,
    accessPolicy: {
      allowRemoteDesktop: options.allowRemoteDesktop !== false,
      allowAgentControl: false,
    },
    leaseEpoch: 0,
    createdAt: clockValue,
    updatedAt: clockValue,
  })
  const fakeExecutors = createFakeExecutors()
  const executor = fakeExecutors.executors.get('computer-1')
  if (executor) {
    fakeExecutors.executors.set('computer-1', {
      ...executor,
      status: options.executorStatus ?? 'online',
    })
  }
  const events: ComputerDesktopSessionEvent[] = []
  const service = createComputerDesktopSessionService({
    store,
    executors: fakeExecutors.adapter,
    gate: options.gate,
    now: () => clockValue,
    generateId: () => `id-${++idSequence}`,
    generateToken: () => `token-${++idSequence}`,
    viewerTokenTtlMs: 10 * 60_000,
    idleGraceMs: 30_000,
    hostReconnectGraceMs: 30_000,
    defaultViewerWsBaseUrl: 'ws://server.example/api/computer-desktop/viewers/ws',
    defaultTunnelUrl: 'ws://server.example/api/computer-desktop/tunnels/ws',
    ...options.overrides,
  })
  service.subscribe((event) => {
    events.push(event)
  })
  return {
    store,
    state,
    executors: fakeExecutors,
    service,
    events,
  }
}

const joinSession = async (
  service: ReturnType<typeof createComputerDesktopSessionService>,
  userId = 'user-a',
  input: Parameters<ReturnType<typeof createComputerDesktopSessionService>['createOrJoinSession']>[0]['input'] = {},
) => {
  const result = await service.createOrJoinSession({
    userId,
    computerId: 'computer-1',
    input,
    context: { ip: '10.0.0.5', userAgent: 'TestBrowser' },
  })
  if (!result.ok) {
    throw new Error(`${result.status}:${result.code}:${result.message}`)
  }
  return result.value
}

test('session creation checks owner, approval, access policy, online executor, and gate', async () => {
  const otherOwner = await createSessionHarness()
  const ownerDenied = await otherOwner.service.createOrJoinSession({
    userId: 'user-b',
    computerId: 'computer-1',
  })
  assert.equal(ownerDenied.ok, false)
  if (!ownerDenied.ok) {
    assert.equal(ownerDenied.status, 404)
  }

  const pending = await createSessionHarness({ approvalStatus: 'pending_approval' })
  const pendingResult = await pending.service.createOrJoinSession({ userId: 'user-a', computerId: 'computer-1' })
  assert.equal(pendingResult.ok, false)
  if (!pendingResult.ok) {
    assert.equal(pendingResult.status, 403)
    assert.equal(pendingResult.code, 'computer_not_approved')
  }

  const disabled = await createSessionHarness({ allowRemoteDesktop: false })
  const disabledResult = await disabled.service.createOrJoinSession({ userId: 'user-a', computerId: 'computer-1' })
  assert.equal(disabledResult.ok, false)
  if (!disabledResult.ok) {
    assert.equal(disabledResult.status, 403)
    assert.equal(disabledResult.code, 'remote_desktop_disabled')
  }

  const offline = await createSessionHarness({ executorStatus: 'offline' })
  const offlineResult = await offline.service.createOrJoinSession({ userId: 'user-a', computerId: 'computer-1' })
  assert.equal(offlineResult.ok, false)
  if (!offlineResult.ok) {
    assert.equal(offlineResult.status, 409)
    assert.equal(offlineResult.code, 'computer_offline')
  }

  const denyingGate: ComputerGate = {
    async ensureEnrollmentAccess() {
      return { allowed: true, message: 'ok' }
    },
    async ensureDesktopAccess() {
      return { allowed: false, message: 'hosted limit reached' }
    },
    recordUsageEvent() {},
  }
  const gated = await createSessionHarness({ gate: denyingGate })
  const gatedResult = await gated.service.createOrJoinSession({ userId: 'user-a', computerId: 'computer-1' })
  assert.equal(gatedResult.ok, false)
  if (!gatedResult.ok) {
    assert.equal(gatedResult.status, 403)
    assert.equal(gatedResult.code, 'computer_gate_denied')
  }
})

test('create/join reuses one active session, issues distinct viewer tokens, enforces maxViewers, and opens the host tunnel once', async () => {
  const { service, executors, state } = await createSessionHarness({ overrides: { maxViewers: 2 } })
  const first = await joinSession(service, 'user-a', {
    clientDeviceId: 'device-1',
    clientLabel: 'Chrome on Mac',
    clientKind: 'web',
    preferredCodec: 'h264',
  })
  assert.equal(first.session.computerId, 'computer-1')
  assert.equal(first.session.status, 'opening')
  assert.equal(first.session.codec, 'negotiating')
  assert.equal(first.session.config.codec, 'h264')
  assert.equal(first.session.config.maxFps, 30)
  assert.equal(first.expiresAt, '2026-12-18T00:10:00.000Z')
  assert.match(first.wsUrl, /^ws:\/\/server\.example\/api\/computer-desktop\/viewers\/ws\?/)
  assert.equal(first.wsUrl.includes(`session_id=${first.session.id}`), true)
  assert.equal(first.wsUrl.includes(`viewer_id=${first.viewerId}`), true)
  assert.equal(first.wsUrl.includes(`token=${first.token}`), true)

  assert.equal(state.sessions.size, 1)
  const sessionRecord = state.sessions.get(first.session.id)!
  assert.notEqual(sessionRecord.hostTunnelTokenHash, first.token)
  assert.equal(JSON.stringify(sessionRecord).includes(first.token), false)
  const viewerRecord = state.viewers.get(first.viewerId)!
  assert.notEqual(viewerRecord.viewerTokenHash, first.token)
  assert.equal(viewerRecord.status, 'connecting')
  assert.equal(viewerRecord.clientLabel, 'Chrome on Mac')

  const openMessages = executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.open')
  assert.equal(openMessages.length, 1)
  const openMessage = openMessages[0].message
  if (openMessage.type === 'computer.desktop.session.open') {
    assert.equal(openMessage.sessionId, first.session.id)
    assert.equal(openMessage.computerId, 'computer-1')
    assert.equal(openMessage.tunnelUrl, 'ws://server.example/api/computer-desktop/tunnels/ws')
    assert.equal(openMessage.resume, false)
    assert.equal(openMessage.config.codec, 'h264')
    assert.ok(openMessage.tunnelToken.length > 0)
    assert.equal(JSON.stringify(state.audits).includes(openMessage.tunnelToken), false)
  }

  const second = await joinSession(service, 'user-a', {
    clientDeviceId: 'device-2',
    clientLabel: 'iPhone',
    clientKind: 'mobile',
  })
  assert.equal(second.session.id, first.session.id)
  assert.notEqual(second.viewerId, first.viewerId)
  assert.notEqual(second.token, first.token)
  assert.equal(executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.open').length, 1)
  assert.equal(state.sessions.size, 1)
  assert.equal(state.viewers.size, 2)

  const third = await service.createOrJoinSession({
    userId: 'user-a',
    computerId: 'computer-1',
    input: { clientKind: 'desktop' },
  })
  assert.equal(third.ok, false)
  if (!third.ok) {
    assert.equal(third.status, 409)
    assert.equal(third.code, 'too_many_viewers')
  }

  const validViewer = await service.validateViewerConnection({
    sessionId: first.session.id,
    viewerId: first.viewerId,
    token: first.token,
  })
  assert.equal(validViewer.ok, true)
  const crossViewer = await service.validateViewerConnection({
    sessionId: first.session.id,
    viewerId: first.viewerId,
    token: second.token,
  })
  assert.equal(crossViewer.ok, false)
  if (!crossViewer.ok) {
    assert.equal(crossViewer.reason, 'invalid_token')
  }

  const audits = state.audits.map((event) => event.eventType)
  assert.equal(audits.filter((type) => type === 'desktop.session.opened').length, 1)
  assert.equal(audits.filter((type) => type === 'desktop.viewer.joined').length, 2)
  assert.equal(JSON.stringify(state.audits).includes(first.token), false)
})

test('viewer tokens rotate, expire, and are rejected after revoke or leave, with owner isolation', async () => {
  const { service, state } = await createSessionHarness()
  const joined = await joinSession(service)

  const initial = await service.validateViewerConnection({
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    token: joined.token,
  })
  assert.equal(initial.ok, true)

  advanceClock(1_000)
  const renewed = await service.renewViewerToken({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    viewerWsBaseUrl: 'ws://other.example/api/computer-desktop/viewers/ws',
  })
  assert.equal(renewed.ok, true)
  if (!renewed.ok) {
    return
  }
  assert.notEqual(renewed.value.token, joined.token)
  assert.equal(renewed.value.expiresAt, '2026-12-18T00:10:01.000Z')
  assert.equal(renewed.value.wsUrl.startsWith('ws://other.example/api/computer-desktop/viewers/ws?'), true)
  assert.equal((await service.validateViewerConnection({
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    token: joined.token,
  })).ok, false)
  assert.equal((await service.validateViewerConnection({
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    token: renewed.value.token,
  })).ok, true)

  const otherOwnerRenew = await service.renewViewerToken({
    userId: 'user-b',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
  })
  assert.equal(otherOwnerRenew.ok, false)
  if (!otherOwnerRenew.ok) {
    assert.equal(otherOwnerRenew.status, 404)
  }

  advanceClock(11 * 60_000)
  const expired = await service.validateViewerConnection({
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    token: renewed.value.token,
  })
  assert.equal(expired.ok, false)
  if (!expired.ok) {
    assert.equal(expired.reason, 'token_expired')
  }

  const reissued = await service.renewViewerToken({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
  })
  assert.equal(reissued.ok, true)
  if (!reissued.ok) {
    return
  }

  const revoked = await service.revokeViewer({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
  })
  assert.equal(revoked.ok, true)
  assert.equal(state.viewers.get(joined.viewerId)?.status, 'revoked')
  const validateRevoked = await service.validateViewerConnection({
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
    token: reissued.value.token,
  })
  assert.equal(validateRevoked.ok, false)
  if (!validateRevoked.ok) {
    assert.equal(validateRevoked.reason, 'viewer_revoked')
  }
  const renewRevoked = await service.renewViewerToken({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    viewerId: joined.viewerId,
  })
  assert.equal(renewRevoked.ok, false)
  if (!renewRevoked.ok) {
    assert.equal(renewRevoked.status, 403)
  }

  const secondViewer = await joinSession(service)
  const otherLeave = await service.leaveViewer({
    userId: 'user-b',
    computerId: 'computer-1',
    sessionId: secondViewer.session.id,
    viewerId: secondViewer.viewerId,
  })
  assert.equal(otherLeave.ok, false)
  const left = await service.leaveViewer({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: secondViewer.session.id,
    viewerId: secondViewer.viewerId,
  })
  assert.equal(left.ok, true)
  assert.equal(state.viewers.get(secondViewer.viewerId)?.status, 'left')
  assert.equal((await service.validateViewerConnection({
    sessionId: secondViewer.session.id,
    viewerId: secondViewer.viewerId,
    token: secondViewer.token,
  })).ok, false)

  const auditEvents = state.audits.map((event) => event.eventType)
  assert.ok(auditEvents.includes('desktop.viewer.token_rotated'))
  assert.ok(auditEvents.includes('desktop.viewer.revoked'))
  assert.ok(auditEvents.includes('desktop.viewer.left'))
})

test('host tunnel token validation, reconnect rotation, active transition, and grace timeout work together', async () => {
  const { service, executors, state } = await createSessionHarness()
  const joined = await joinSession(service)
  const openMessage = executors.sent.find((entry) => entry.message.type === 'computer.desktop.session.open')?.message
  assert.ok(openMessage && openMessage.type === 'computer.desktop.session.open')
  if (!openMessage || openMessage.type !== 'computer.desktop.session.open') {
    return
  }
  const initialTunnelToken = openMessage.tunnelToken

  const valid = await service.validateHostTunnelToken({
    sessionId: joined.session.id,
    token: initialTunnelToken,
    executorId: 'computer-1',
  })
  assert.equal(valid.ok, true)
  const invalid = await service.validateHostTunnelToken({
    sessionId: joined.session.id,
    token: 'wrong-token',
  })
  assert.equal(invalid.ok, false)
  if (!invalid.ok) {
    assert.equal(invalid.reason, 'invalid_token')
  }
  const mismatchedExecutor = await service.validateHostTunnelToken({
    sessionId: joined.session.id,
    token: initialTunnelToken,
    executorId: 'computer-2',
  })
  assert.equal(mismatchedExecutor.ok, false)
  if (!mismatchedExecutor.ok) {
    assert.equal(mismatchedExecutor.reason, 'executor_mismatch')
  }
  const missingSession = await service.validateHostTunnelToken({
    sessionId: 'missing-session',
    token: initialTunnelToken,
  })
  assert.equal(missingSession.ok, false)
  if (!missingSession.ok) {
    assert.equal(missingSession.reason, 'session_not_found')
  }

  const connected = await service.markHostConnected({
    sessionId: joined.session.id,
    connectionId: 'host-conn-1',
    executorId: 'computer-1',
    hostCapabilities: sampleHostCapabilities(),
  })
  assert.equal(connected?.status, 'active')
  assert.equal(connected?.hostConnectedAt, clockValue)
  assert.equal((await state.computers.get('computer-1'))?.hostCapabilities?.os.family, 'macos')
  assert.equal(state.audits.some((event) => event.eventType === 'desktop.session.host_connected'), true)

  advanceClock(1_000)
  const disconnected = await service.markHostDisconnected({
    sessionId: joined.session.id,
    connectionId: 'host-conn-1',
  })
  assert.equal(disconnected?.status, 'waiting_host')
  assert.equal(disconnected?.hostDisconnectedAt, clockValue)
  const resend = executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.open').at(-1)?.message
  assert.ok(resend && resend.type === 'computer.desktop.session.open')
  if (!resend || resend.type !== 'computer.desktop.session.open') {
    return
  }
  assert.equal(resend.resume, true)
  assert.notEqual(resend.tunnelToken, initialTunnelToken)
  assert.equal((await service.validateHostTunnelToken({
    sessionId: joined.session.id,
    token: initialTunnelToken,
  })).ok, false)
  assert.equal((await service.validateHostTunnelToken({
    sessionId: joined.session.id,
    token: resend.tunnelToken,
  })).ok, true)

  const reconnected = await service.markHostConnected({
    sessionId: joined.session.id,
    connectionId: 'host-conn-2',
    executorId: 'computer-1',
  })
  assert.equal(reconnected?.status, 'active')
  const staleDisconnect = await service.markHostDisconnected({
    sessionId: joined.session.id,
    connectionId: 'host-conn-1',
  })
  assert.equal(staleDisconnect, null)

  await service.markHostDisconnected({
    sessionId: joined.session.id,
    connectionId: 'host-conn-2',
  })
  advanceClock(30_001)
  const closed = await service.sweepHostGraceSessions()
  assert.equal(closed.length, 1)
  assert.equal(closed[0].status, 'closed')
  assert.equal(closed[0].closeReason, 'host_timeout')
  const closeMessage = executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.close').at(-1)?.message
  assert.ok(closeMessage && closeMessage.type === 'computer.desktop.session.close')
  if (closeMessage && closeMessage.type === 'computer.desktop.session.close') {
    assert.equal(closeMessage.reason, 'error')
  }
})

test('idle close waits for the grace period, can be cancelled by a new viewer, and closes the host session after last viewer leaves', async () => {
  const { service, executors, state, events } = await createSessionHarness()
  const first = await joinSession(service)
  const second = await joinSession(service)
  await service.markViewerConnected({
    sessionId: first.session.id,
    viewerId: first.viewerId,
    connectionId: 'viewer-conn-1',
    at: clockValue,
  })
  await service.markViewerConnected({
    sessionId: first.session.id,
    viewerId: second.viewerId,
    connectionId: 'viewer-conn-2',
    at: clockValue,
  })

  await service.leaveViewer({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: first.session.id,
    viewerId: first.viewerId,
  })
  assert.equal(events.some((event) => event.type === 'viewer_removed' && event.mode === 'leave'), true)
  advanceClock(31_000)
  assert.equal((await service.sweepIdleSessions()).length, 0)

  await service.markViewerDisconnected({
    sessionId: first.session.id,
    viewerId: second.viewerId,
    connectionId: 'viewer-conn-2',
    at: clockValue,
  })
  assert.equal(state.viewers.get(second.viewerId)?.status, 'disconnected')
  advanceClock(10_000)
  assert.equal((await service.sweepIdleSessions()).length, 0)

  const third = await joinSession(service)
  assert.equal(third.session.id, first.session.id)
  advanceClock(31_000)
  assert.equal((await service.sweepIdleSessions()).length, 0)
  assert.equal(state.sessions.get(first.session.id)?.status, 'opening')

  await service.markViewerDisconnected({
    sessionId: first.session.id,
    viewerId: second.viewerId,
    connectionId: 'viewer-conn-2',
    at: clockValue,
  })
  await service.markViewerDisconnected({
    sessionId: first.session.id,
    viewerId: third.viewerId,
    connectionId: 'not-bound-yet',
    at: clockValue,
  })
  // A disconnected viewer that was never bound is still marked disconnected and starts the idle timer.
  await service.markViewerDisconnected({
    sessionId: first.session.id,
    viewerId: third.viewerId,
    at: clockValue,
  })
  advanceClock(29_000)
  assert.equal((await service.sweepIdleSessions()).length, 0)
  advanceClock(2_000)
  const closed = await service.sweepIdleSessions()
  assert.equal(closed.length, 1)
  assert.equal(closed[0].status, 'closed')
  assert.equal(closed[0].closeReason, 'viewer_left')
  const closeMessage = executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.close').at(-1)?.message
  assert.ok(closeMessage && closeMessage.type === 'computer.desktop.session.close')
  if (closeMessage && closeMessage.type === 'computer.desktop.session.close') {
    assert.equal(closeMessage.reason, 'viewer_left')
  }
  assert.equal(events.some((event) => event.type === 'session_closed' && event.reason === 'viewer_left'), true)
  assert.equal(state.audits.some((event) => event.eventType === 'desktop.session.closed'), true)
})

test('owner close is idempotent and startup cleanup closes active sessions', async () => {
  const { service, executors, state, events } = await createSessionHarness()
  const joined = await joinSession(service)
  const closedByOther = await service.closeSession({
    userId: 'user-b',
    computerId: 'computer-1',
    sessionId: joined.session.id,
  })
  assert.equal(closedByOther.ok, false)
  if (!closedByOther.ok) {
    assert.equal(closedByOther.status, 404)
  }
  const closed = await service.closeSession({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
    reason: 'owner_closed',
  })
  assert.equal(closed.ok, true)
  assert.equal(state.sessions.get(joined.session.id)?.status, 'closed')
  assert.equal(state.sessions.get(joined.session.id)?.closeReason, 'owner_closed')
  assert.equal(state.viewers.get(joined.viewerId)?.status, 'revoked')
  assert.equal(events.some((event) => event.type === 'session_closed' && event.reason === 'owner_closed'), true)
  const closeMessage = executors.sent.filter((entry) => entry.message.type === 'computer.desktop.session.close').at(-1)?.message
  assert.ok(closeMessage && closeMessage.type === 'computer.desktop.session.close')
  if (closeMessage && closeMessage.type === 'computer.desktop.session.close') {
    assert.equal(closeMessage.reason, 'owner_closed')
  }
  const again = await service.closeSession({
    userId: 'user-a',
    computerId: 'computer-1',
    sessionId: joined.session.id,
  })
  assert.equal(again.ok, true)

  const active = await joinSession(service)
  const startupClosed = await service.closeActiveSessionsOnStartup()
  assert.equal(startupClosed.length, 1)
  assert.equal(startupClosed[0].id, active.session.id)
  assert.equal(state.sessions.get(active.session.id)?.closeReason, 'server_restart')
  assert.equal(state.viewers.get(active.viewerId)?.status, 'revoked')
  assert.ok(state.audits.some((event) => event.eventType === 'desktop.session.closed' && event.metadata?.reason === 'server_restart'))
})
