import assert from 'node:assert/strict'
import test from 'node:test'
import type { LeaseStateDto } from '@shared/types'
import {
  applyControlLostToLease,
  buildDesktopInputClientMessage,
  buildDisplaySelectMessage,
  buildLeaseHeartbeatMessage,
  buildLeaseRequestMessage,
  buildViewerCapabilities,
  buildViewerWebSocketUrl,
  canViewerSendInput,
  clampUnitInterval,
  clampWheelDelta,
  createViewerHelloMessage,
  DESKTOP_RECONNECT_DELAYS_MS,
  isLeaseHeldByViewer,
  isTerminalViewerErrorCode,
  mapTrackpadDelta,
  normalizeViewerPointer,
  parseViewerServerMessage,
  resolveDesktopWsUrl,
  resolveLeaseAction,
  resolveReconnectDelay,
  resolveViewerClientKind,
  sanitizeDesktopTextEvent,
  selectPreferredCodec,
  withActiveDisplayId,
} from './computer-desktop-protocol'

const viewerId = 'viewer-1'
const heldLease: LeaseStateDto = {
  status: 'controlled',
  surface: 'pointer',
  leaseId: 'lease-1',
  epoch: 3,
  holder: { kind: 'human', id: viewerId, name: 'Me' },
}
const otherLease: LeaseStateDto = {
  status: 'controlled',
  surface: 'pointer',
  leaseId: 'lease-2',
  epoch: 4,
  holder: { kind: 'human', id: 'viewer-2', name: 'Other' },
}

test('resolves viewer websocket URLs against origin and upgrades http(s)', () => {
  assert.equal(
    resolveDesktopWsUrl('/api/computer-desktop/viewers/ws?session_id=s1', 'https://app.wemux.test'),
    'wss://app.wemux.test/api/computer-desktop/viewers/ws?session_id=s1',
  )
  assert.equal(
    resolveDesktopWsUrl('http://127.0.0.1:8989/ws', 'https://app.wemux.test'),
    'ws://127.0.0.1:8989/ws',
  )
  assert.equal(resolveDesktopWsUrl('wss://relay.example/ws'), 'wss://relay.example/ws')
  assert.equal(resolveDesktopWsUrl('   '), '')
})

test('viewer websocket URL carries session/viewer/token query parameters', () => {
  assert.equal(
    buildViewerWebSocketUrl({
      wsUrl: '/api/computer-desktop/viewers/ws',
      sessionId: 'session-1',
      viewerId: 'viewer-1',
      token: 'token-1',
      origin: 'https://app.wemux.test',
    }),
    'wss://app.wemux.test/api/computer-desktop/viewers/ws?session_id=session-1&viewer_id=viewer-1&token=token-1',
  )
  assert.equal(
    buildViewerWebSocketUrl({
      wsUrl: 'wss://relay.example/ws?token=old',
      sessionId: 's 1',
      viewerId: 'v 1',
      token: 'new token',
    }),
    'wss://relay.example/ws?token=new+token&session_id=s+1&viewer_id=v+1',
  )
  assert.equal(buildViewerWebSocketUrl({
    wsUrl: '',
    sessionId: 's',
    viewerId: 'v',
    token: 't',
  }), '')
})

test('negotiates codec capabilities with WebCodecs H.264 support and JPEG fallback', () => {
  const withWebCodecs = buildViewerCapabilities({ webCodecsSupported: true, clientKind: 'desktop' })
  assert.deepEqual(withWebCodecs, {
    codecs: ['h264', 'jpeg'],
    decode: 'webcodecs',
    maxWidth: 3840,
    maxHeight: 2160,
    clientKind: 'desktop',
  })
  const jpegOnly = buildViewerCapabilities({ webCodecsSupported: false, clientKind: 'mobile' })
  assert.deepEqual(jpegOnly.codecs, ['jpeg'])
  assert.equal(jpegOnly.decode, 'jpeg')
  assert.equal(jpegOnly.clientKind, 'mobile')

  assert.equal(selectPreferredCodec({ webCodecsSupported: true }), 'h264')
  assert.equal(selectPreferredCodec({ webCodecsSupported: false }), 'jpeg')
  assert.equal(selectPreferredCodec({ preferredCodec: 'h264', webCodecsSupported: false }), 'jpeg')
  assert.equal(selectPreferredCodec({ preferredCodec: 'jpeg', webCodecsSupported: true }), 'jpeg')
})

test('resolves viewer client kind from explicit overrides and runtime hints', () => {
  assert.equal(resolveViewerClientKind({ explicit: 'web', isDesktopNative: true, isTouchDevice: true }), 'web')
  assert.equal(resolveViewerClientKind({ isDesktopNative: true }), 'desktop')
  assert.equal(resolveViewerClientKind({ isTouchDevice: true }), 'mobile')
  assert.equal(resolveViewerClientKind({}), 'web')
})

test('parses viewer server control messages and rejects malformed payloads', () => {
  const sessionState = parseViewerServerMessage(JSON.stringify({
    type: 'desktop.session.state',
    sessionId: 'session-1',
    computer: { id: 'computer-1', name: 'Mac', platform: 'macos' },
    status: 'active',
    viewers: [{ viewerId, clientKind: 'web' }],
    lease: heldLease,
  }))
  assert.equal(sessionState?.type, 'desktop.session.state')
  assert.equal(parseViewerServerMessage('{"type":"unknown"}'), null)
  assert.equal(parseViewerServerMessage('not json'), null)
  assert.equal(parseViewerServerMessage('[]'), null)
})

test('builds viewer hello and lease messages from protocol contracts', () => {
  const hello = createViewerHelloMessage({
    sessionId: 'session-1',
    viewerId,
    token: 'viewer-token',
    capabilities: buildViewerCapabilities({ webCodecsSupported: true }),
  })
  assert.equal(hello.type, 'desktop.viewer.hello')
  assert.equal(hello.protocolVersion, 'computer-desktop.v1')

  assert.deepEqual(buildLeaseRequestMessage('acquire'), { type: 'desktop.lease.acquire', surface: 'pointer' })
  assert.deepEqual(buildLeaseRequestMessage('takeover'), { type: 'desktop.lease.takeover', surface: 'pointer' })
  assert.deepEqual(buildLeaseRequestMessage('release'), { type: 'desktop.lease.release', surface: 'pointer' })
  assert.deepEqual(buildLeaseHeartbeatMessage(heldLease, viewerId), {
    type: 'desktop.lease.heartbeat',
    leaseId: 'lease-1',
    epoch: 3,
  })
  assert.equal(buildLeaseHeartbeatMessage(otherLease, viewerId), null)
})

test('lease gating only allows input while the viewer holds the current lease', () => {
  assert.equal(isLeaseHeldByViewer(heldLease, viewerId), true)
  assert.equal(isLeaseHeldByViewer(otherLease, viewerId), false)
  assert.equal(isLeaseHeldByViewer({ status: 'free', surface: 'pointer' }, viewerId), false)
  assert.equal(canViewerSendInput({ connected: true, lease: heldLease, viewerId }), true)
  assert.equal(canViewerSendInput({ connected: false, lease: heldLease, viewerId }), false)
  assert.equal(canViewerSendInput({ connected: true, lease: otherLease, viewerId }), false)

  assert.equal(resolveLeaseAction({ status: 'free', surface: 'pointer' }, viewerId), 'acquire')
  assert.equal(resolveLeaseAction(heldLease, viewerId), 'release')
  assert.equal(resolveLeaseAction(otherLease, viewerId), 'takeover')

  const message = buildDesktopInputClientMessage({
    lease: heldLease,
    viewerId,
    seq: 7,
    event: { kind: 'pointer.move', x: 0.25, y: 0.75 },
  })
  assert.deepEqual(message, {
    type: 'desktop.input.event',
    surface: 'pointer',
    leaseId: 'lease-1',
    epoch: 3,
    seq: 7,
    event: { kind: 'pointer.move', x: 0.25, y: 0.75 },
  })
  assert.equal(buildDesktopInputClientMessage({
    lease: otherLease,
    viewerId,
    seq: 8,
    event: { kind: 'pointer.move', x: 0.25, y: 0.75 },
  }), null)
})

test('control lost transitions clear or replace the local lease holder', () => {
  assert.deepEqual(applyControlLostToLease('pointer'), { status: 'free', surface: 'pointer' })
  assert.deepEqual(applyControlLostToLease('pointer', { kind: 'human', id: 'viewer-2', name: 'Other' }), {
    status: 'controlled',
    surface: 'pointer',
    holder: { kind: 'human', id: 'viewer-2', name: 'Other' },
  })
})

test('reconnect backoff escalates 1s, 2s, 5s, 10s, then caps at 30s', () => {
  assert.deepEqual(DESKTOP_RECONNECT_DELAYS_MS, [1_000, 2_000, 5_000, 10_000, 30_000])
  assert.equal(resolveReconnectDelay(0), 1_000)
  assert.equal(resolveReconnectDelay(1), 2_000)
  assert.equal(resolveReconnectDelay(2), 5_000)
  assert.equal(resolveReconnectDelay(3), 10_000)
  assert.equal(resolveReconnectDelay(4), 30_000)
  assert.equal(resolveReconnectDelay(99), 30_000)
  assert.equal(resolveReconnectDelay(-1), 1_000)
})

test('normalizes pointer/trackpad/wheel input into safe ranges', () => {
  assert.deepEqual(normalizeViewerPointer(150, 50, { left: 100, top: 0, width: 100, height: 100 }), { x: 0.5, y: 0.5 })
  assert.deepEqual(normalizeViewerPointer(-50, 200, { left: 0, top: 0, width: 100, height: 100 }), { x: 0, y: 1 })
  assert.equal(normalizeViewerPointer(0, 0, { left: 0, top: 0, width: 0, height: 100 }), null)
  assert.equal(clampUnitInterval(Number.NaN), 0)
  assert.deepEqual(mapTrackpadDelta({ x: 0.5, y: 0.5 }, 100, -100, 0.0025), { x: 0.75, y: 0.25 })
  assert.equal(clampWheelDelta(20_000), 10_000)
  assert.equal(clampWheelDelta(-120), -120)
  assert.equal(sanitizeDesktopTextEvent('x'.repeat(5_000)).length, 4_096)
})

test('terminal viewer error codes stop reconnect loops', () => {
  assert.equal(isTerminalViewerErrorCode('unauthorized'), true)
  assert.equal(isTerminalViewerErrorCode('computer_not_approved'), true)
  assert.equal(isTerminalViewerErrorCode('session_closed'), true)
  assert.equal(isTerminalViewerErrorCode('rate_limited'), true)
  assert.equal(isTerminalViewerErrorCode('host_unavailable'), false)
  assert.equal(isTerminalViewerErrorCode(undefined), false)
})

test('builds display selection messages and attaches active display to pointer events', () => {
  assert.deepEqual(buildDisplaySelectMessage(' display-2 '), {
    type: 'desktop.display.select',
    displayId: 'display-2',
  })
  assert.equal(buildDisplaySelectMessage('   '), null)
  assert.equal(buildDisplaySelectMessage('x'.repeat(129)), null)
  assert.deepEqual(
    withActiveDisplayId({ kind: 'pointer.move', x: 0.25, y: 0.5 }, 'display-2'),
    { kind: 'pointer.move', x: 0.25, y: 0.5, displayId: 'display-2' },
  )
  assert.deepEqual(
    withActiveDisplayId({ kind: 'pointer.button', x: 0.25, y: 0.5, button: 'left', action: 'down' }, 'display-2'),
    { kind: 'pointer.button', x: 0.25, y: 0.5, button: 'left', action: 'down', displayId: 'display-2' },
  )
  assert.deepEqual(
    withActiveDisplayId({ kind: 'pointer.wheel', x: 0.25, y: 0.5, deltaX: 1, deltaY: 2, displayId: 'display-1' }, 'display-2'),
    { kind: 'pointer.wheel', x: 0.25, y: 0.5, deltaX: 1, deltaY: 2, displayId: 'display-1' },
  )
  assert.deepEqual(
    withActiveDisplayId({ kind: 'key.down', code: 'KeyA' }, 'display-2'),
    { kind: 'key.down', code: 'KeyA' },
  )
})
