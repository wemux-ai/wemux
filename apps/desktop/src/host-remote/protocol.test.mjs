import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HostRemoteLease,
  decodeFrameEnvelope,
  encodeFrameEnvelope,
  parseInputEvent,
} from './protocol.mjs'
import {
  buildNativeKeyFlags,
  mapInputEventToNative,
  mapNormalizedPointToGlobal,
  resolveMacKeyCode,
} from './input-keymap.mjs'

test('frame envelope round-trips header and jpeg payload', () => {
  const header = {
    type: 'video.frame',
    sessionId: 'session-1',
    seq: 7,
    codec: 'jpeg',
    width: 1280,
    height: 720,
    capturedAtMs: Date.now(),
    encodeMs: 4.5,
  }
  const payload = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0x03, 0xff, 0xd9])
  const frame = encodeFrameEnvelope(header, payload)
  assert.ok(frame instanceof Uint8Array)

  const decoded = decodeFrameEnvelope(frame)
  assert.deepEqual(decoded.header, header)
  assert.deepEqual([...decoded.payload], [...payload])

  const arrayBuffer = frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)
  assert.deepEqual([...decodeFrameEnvelope(arrayBuffer).payload], [...payload])
})

test('frame envelope rejects malformed headers and payloads', () => {
  const validHeader = {
    type: 'video.frame',
    sessionId: 'session-1',
    seq: 0,
    codec: 'jpeg',
    width: 640,
    height: 360,
    capturedAtMs: Date.now(),
    encodeMs: 1,
  }
  const payload = new Uint8Array([1, 2, 3])

  assert.throws(() => encodeFrameEnvelope({ ...validHeader, codec: 'h264' }, payload), TypeError)
  assert.throws(() => encodeFrameEnvelope({ ...validHeader, width: 0 }, payload), TypeError)
  assert.throws(() => encodeFrameEnvelope(validHeader, new Uint8Array()), RangeError)
  assert.throws(() => encodeFrameEnvelope(validHeader, 'not-bytes'), TypeError)

  assert.equal(decodeFrameEnvelope(new Uint8Array([0, 0, 0])), null)
  assert.equal(decodeFrameEnvelope(new Uint8Array([0, 0, 0, 20])), null)
  assert.equal(decodeFrameEnvelope(new Uint8Array([0, 0, 0, 1, 0x7b])), null)
  assert.equal(decodeFrameEnvelope(new Uint8Array([0, 0, 0, 2, 0x7b, 0x7d, 0x01])), null)
  assert.equal(decodeFrameEnvelope(new Uint8Array([0, 0, 0, 0, 0x01])), null)
})

test('input event parsing normalizes and rejects invalid events', () => {
  assert.deepEqual(parseInputEvent({ kind: 'pointer.move', x: 0.25, y: 1, extra: true }), {
    kind: 'pointer.move',
    x: 0.25,
    y: 1,
  })
  assert.deepEqual(parseInputEvent({
    kind: 'pointer.button',
    button: 'right',
    action: 'up',
    x: 0,
    y: 0.5,
  }), {
    kind: 'pointer.button',
    button: 'right',
    action: 'up',
    x: 0,
    y: 0.5,
  })
  assert.deepEqual(parseInputEvent({
    kind: 'wheel',
    deltaX: -12,
    deltaY: 120,
    x: 0.5,
    y: 0.5,
  }), {
    kind: 'wheel',
    deltaX: -12,
    deltaY: 120,
    x: 0.5,
    y: 0.5,
  })
  assert.deepEqual(parseInputEvent({
    kind: 'key',
    action: 'down',
    code: 'KeyA',
    key: 'a',
    repeat: true,
    modifiers: { meta: true },
  }), {
    kind: 'key',
    action: 'down',
    code: 'KeyA',
    key: 'a',
    repeat: true,
    modifiers: { alt: false, ctrl: false, meta: true, shift: false },
  })

  assert.equal(parseInputEvent({ kind: 'pointer.move', x: 1.1, y: 0 }), null)
  assert.equal(parseInputEvent({ kind: 'pointer.move', x: Number.NaN, y: 0 }), null)
  assert.equal(parseInputEvent({ kind: 'pointer.button', button: 'side', action: 'down', x: 0, y: 0 }), null)
  assert.equal(parseInputEvent({ kind: 'wheel', deltaX: 0, deltaY: 10_001, x: 0, y: 0 }), null)
  assert.equal(parseInputEvent({ kind: 'key', action: 'down', code: 'Key-A' }), null)
  assert.equal(parseInputEvent({ kind: 'key', action: 'down', code: 'KeyA', modifiers: { shift: 'yes' } }), null)
  assert.equal(parseInputEvent({ kind: 'clipboard.paste' }), null)
  assert.equal(parseInputEvent(null), null)
})

test('control lease grants one controller, renews, revokes, and expires', () => {
  let now = 1000
  const lease = new HostRemoteLease({ ttlMs: 100, now: () => now })
  assert.deepEqual(lease.snapshot().controllerId, null)
  assert.equal(lease.snapshot().reason, 'idle')

  const first = lease.request('viewer-1')
  assert.equal(first.granted, true)
  assert.equal(first.state.controllerId, 'viewer-1')
  assert.equal(first.state.expiresAtMs, 1100)
  assert.equal(lease.canAcceptInput('viewer-1'), true)
  assert.equal(lease.canAcceptInput('viewer-2'), false)

  now = 1010
  const denied = lease.request('viewer-2')
  assert.equal(denied.granted, false)
  assert.equal(denied.reason, 'held_by_other')
  assert.equal(denied.state.controllerId, 'viewer-1')

  now = 1090
  assert.equal(lease.touch('viewer-1'), true)
  assert.equal(lease.snapshot().expiresAtMs, 1190)
  assert.equal(lease.release('viewer-2').released, false)
  assert.equal(lease.release('viewer-1').released, true)
  assert.equal(lease.snapshot().controllerId, null)
  assert.equal(lease.snapshot().reason, 'released')

  const second = lease.request('viewer-2')
  assert.equal(second.granted, true)
  assert.equal(lease.revoke('host_revoked').revoked, true)
  assert.equal(lease.snapshot().controllerId, null)
  assert.equal(lease.snapshot().reason, 'host_revoked')

  now = 2000
  assert.equal(lease.request('viewer-1').granted, true)
  assert.equal(lease.snapshot().expiresAtMs, 2100)
  now = 2100
  assert.equal(lease.canAcceptInput('viewer-1'), false)
  assert.equal(lease.snapshot().controllerId, null)
  assert.equal(lease.snapshot().reason, 'expired')
  assert.equal(lease.request('viewer-2').granted, true)
})

test('native input mapping converts normalized coordinates and key codes', () => {
  const bounds = { x: 100, y: 50, width: 800, height: 400 }
  assert.equal(resolveMacKeyCode('KeyA'), 0)
  assert.equal(resolveMacKeyCode('ArrowLeft'), 123)
  assert.equal(resolveMacKeyCode('UnknownKey'), null)
  assert.equal(resolveMacKeyCode('toString'), null)
  assert.deepEqual(buildNativeKeyFlags({ meta: true, shift: true }), ['shift', 'cmd'])
  assert.deepEqual(mapNormalizedPointToGlobal(0.5, 0.25, bounds), { x: 500, y: 150 })
  assert.deepEqual(mapNormalizedPointToGlobal(-1, 2, bounds), { x: 100, y: 450 })
  assert.throws(() => mapNormalizedPointToGlobal(0.5, 0.5, { width: 0, height: 100 }), TypeError)

  assert.deepEqual(mapInputEventToNative({ kind: 'pointer.move', x: 0.5, y: 0.5 }, bounds), {
    type: 'mouse.move',
    x: 500,
    y: 250,
  })
  assert.deepEqual(mapInputEventToNative({
    kind: 'pointer.button',
    button: 'left',
    action: 'down',
    x: 0,
    y: 1,
  }, bounds), {
    type: 'mouse.button',
    button: 'left',
    down: true,
    x: 100,
    y: 450,
  })
  assert.deepEqual(mapInputEventToNative({
    kind: 'wheel',
    deltaX: -10,
    deltaY: 20,
    x: 1,
    y: 0,
  }, bounds), {
    type: 'scroll',
    deltaX: -10,
    deltaY: 20,
    x: 900,
    y: 50,
  })
  assert.deepEqual(mapInputEventToNative({
    kind: 'key',
    action: 'down',
    code: 'Enter',
    key: 'Enter',
    repeat: false,
    modifiers: { alt: false, ctrl: true, meta: false, shift: false },
  }, bounds), {
    type: 'key',
    down: true,
    keyCode: 36,
    flags: ['ctrl'],
  })
  assert.equal(mapInputEventToNative({
    kind: 'key',
    action: 'down',
    code: 'IntlUnknown',
    modifiers: { alt: false, ctrl: false, meta: false, shift: false },
  }, bounds), null)
})
