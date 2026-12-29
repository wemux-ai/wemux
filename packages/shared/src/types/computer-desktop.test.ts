import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES,
  decodeDesktopMediaFrame,
  encodeDesktopMediaFrame,
  isDesktopMediaFrameHeader,
  type DesktopMediaFrameHeader,
} from './computer-desktop'

const createHeader = (overrides: Partial<DesktopMediaFrameHeader> = {}): DesktopMediaFrameHeader => ({
  type: 'desktop.frame',
  sessionId: 'session-1',
  seq: 0,
  codec: 'h264',
  keyframe: true,
  tsMs: 1700000000000,
  width: 1920,
  height: 1080,
  ...overrides,
})

test('encodes and decodes computer desktop media frames', () => {
  const header = createHeader({ displayId: 'display-1' })
  const payload = new Uint8Array([0, 0, 0, 1, 103, 66, 255])

  const frame = encodeDesktopMediaFrame(header, payload)
  const decoded = decodeDesktopMediaFrame(frame)

  assert.deepEqual(decoded?.header, header)
  assert.deepEqual(Array.from(decoded?.payload ?? []), Array.from(payload))
})

test('decodes desktop media frames passed as ArrayBuffer', () => {
  const header = createHeader({ codec: 'jpeg', keyframe: false, seq: 12 })
  const payload = new Uint8Array([255, 216, 255, 224])

  const frame = encodeDesktopMediaFrame(header, payload)
  const decoded = decodeDesktopMediaFrame(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength))

  assert.deepEqual(decoded?.header, header)
  assert.deepEqual(Array.from(decoded?.payload ?? []), Array.from(payload))
})

test('rejects truncated or malformed desktop media frames', () => {
  assert.equal(decodeDesktopMediaFrame(new Uint8Array([0, 0, 0])), null)
  assert.equal(decodeDesktopMediaFrame(new Uint8Array([0, 0, 0, 20])), null)

  const header = createHeader()
  const payload = new Uint8Array([1, 2, 3])
  const frame = encodeDesktopMediaFrame(header, payload)
  const truncated = frame.slice(0, frame.byteLength - 1)
  const decoded = decodeDesktopMediaFrame(truncated)
  assert.equal(decoded?.header.sessionId, 'session-1')
  assert.notDeepEqual(Array.from(decoded?.payload ?? []), Array.from(payload))
})

test('validates desktop media frame headers', () => {
  assert.equal(isDesktopMediaFrameHeader(createHeader()), true)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ sessionId: '' })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ seq: -1 })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ codec: 'vp8' as never })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ keyframe: 'yes' as never })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ width: 0 })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ height: 20000 })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ tsMs: Number.NaN })), false)
  assert.equal(isDesktopMediaFrameHeader(createHeader({ displayId: ' ' })), false)
})

test('encodeDesktopMediaFrame rejects invalid headers and empty payloads', () => {
  assert.throws(
    () => encodeDesktopMediaFrame(createHeader({ sessionId: '' }), new Uint8Array([1])),
    TypeError,
  )
  assert.throws(
    () => encodeDesktopMediaFrame(createHeader(), new Uint8Array([])),
    RangeError,
  )
  assert.throws(
    () => encodeDesktopMediaFrame(createHeader(), new ArrayBuffer(2) as unknown as Uint8Array),
    TypeError,
  )
})

test('decodeDesktopMediaFrame rejects oversized header lengths', () => {
  const bad = new Uint8Array(COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES + 5)
  new DataView(bad.buffer).setUint32(0, COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES + 1, false)
  assert.equal(decodeDesktopMediaFrame(bad), null)
})
