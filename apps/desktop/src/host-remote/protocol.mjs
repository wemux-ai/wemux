// [INPUT]: Host remote spike control messages, lease actions, input events, and binary video frame envelopes.
// [OUTPUT]: Pure protocol validation, binary frame codec, and deterministic single-controller control lease state machine.
// [POS]: Isolated host-remote P0 protocol shared by desktop spike renderers, local relay, and tests.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

export const HOST_REMOTE_PROTOCOL_VERSION = 'host-remote.v1'
export const HOST_REMOTE_FRAME_HEADER_BYTES = 4
export const HOST_REMOTE_MAX_FRAME_HEADER_BYTES = 4096
export const HOST_REMOTE_MAX_FRAME_BYTES = 4 * 1024 * 1024
export const HOST_REMOTE_MAX_CONTROL_MESSAGE_CHARS = 64 * 1024
export const HOST_REMOTE_DEFAULT_LEASE_TTL_MS = 15_000
export const HOST_REMOTE_MAX_WHEEL_DELTA = 10_000

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const isNonEmptyString = (value, maxLength = 256) => (
  typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
)
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const isNormalizedCoordinate = (value) => isFiniteNumber(value) && value >= 0 && value <= 1
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0
const isNonNegativeNumber = (value) => isFiniteNumber(value) && value >= 0
const isKeyCodeName = (value) => typeof value === 'string' && /^[A-Za-z0-9]{1,64}$/.test(value)

export const isHostRemoteFrameHeader = (value) => {
  if (!isRecord(value)) {
    return false
  }

  return (
    value.type === 'video.frame'
    && isNonEmptyString(value.sessionId, 128)
    && Number.isInteger(value.seq)
    && value.seq >= 0
    && value.codec === 'jpeg'
    && isPositiveInteger(value.width)
    && value.width <= 16384
    && isPositiveInteger(value.height)
    && value.height <= 16384
    && isFiniteNumber(value.capturedAtMs)
    && value.capturedAtMs > 0
    && isNonNegativeNumber(value.encodeMs)
  )
}

export const encodeFrameEnvelope = (header, payload) => {
  if (!isHostRemoteFrameHeader(header)) {
    throw new TypeError('invalid host remote frame header')
  }

  if (!(payload instanceof Uint8Array)) {
    throw new TypeError('frame payload must be a Uint8Array')
  }

  if (payload.byteLength <= 0 || payload.byteLength > HOST_REMOTE_MAX_FRAME_BYTES) {
    throw new RangeError('frame payload is outside the supported size range')
  }

  const headerBytes = textEncoder.encode(JSON.stringify(header))
  if (headerBytes.byteLength <= 0 || headerBytes.byteLength > HOST_REMOTE_MAX_FRAME_HEADER_BYTES) {
    throw new RangeError('frame header is outside the supported size range')
  }

  const envelope = new Uint8Array(HOST_REMOTE_FRAME_HEADER_BYTES + headerBytes.byteLength + payload.byteLength)
  new DataView(envelope.buffer, envelope.byteOffset, HOST_REMOTE_FRAME_HEADER_BYTES)
    .setUint32(0, headerBytes.byteLength, false)
  envelope.set(headerBytes, HOST_REMOTE_FRAME_HEADER_BYTES)
  envelope.set(payload, HOST_REMOTE_FRAME_HEADER_BYTES + headerBytes.byteLength)
  return envelope
}

export const decodeFrameEnvelope = (data) => {
  let bytes
  if (data instanceof Uint8Array) {
    bytes = data
  } else if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data)
  } else if (ArrayBuffer.isView(data)) {
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  } else {
    return null
  }

  if (bytes.byteLength < HOST_REMOTE_FRAME_HEADER_BYTES) {
    return null
  }

  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, HOST_REMOTE_FRAME_HEADER_BYTES)
    .getUint32(0, false)
  if (headerLength <= 0 || headerLength > HOST_REMOTE_MAX_FRAME_HEADER_BYTES) {
    return null
  }

  const payloadStart = HOST_REMOTE_FRAME_HEADER_BYTES + headerLength
  if (payloadStart >= bytes.byteLength) {
    return null
  }

  const payloadLength = bytes.byteLength - payloadStart
  if (payloadLength > HOST_REMOTE_MAX_FRAME_BYTES) {
    return null
  }

  let header
  try {
    header = JSON.parse(textDecoder.decode(bytes.subarray(HOST_REMOTE_FRAME_HEADER_BYTES, payloadStart)))
  } catch {
    return null
  }

  if (!isHostRemoteFrameHeader(header)) {
    return null
  }

  return {
    header,
    payload: bytes.subarray(payloadStart),
  }
}

const parseModifiers = (value) => {
  if (value === undefined) {
    return { alt: false, ctrl: false, meta: false, shift: false }
  }
  if (!isRecord(value)) {
    return null
  }

  const modifiers = {
    alt: value.alt === true,
    ctrl: value.ctrl === true,
    meta: value.meta === true,
    shift: value.shift === true,
  }
  for (const key of ['alt', 'ctrl', 'meta', 'shift']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') {
      return null
    }
  }
  return modifiers
}

export const parseInputEvent = (value) => {
  if (!isRecord(value)) {
    return null
  }

  if (value.kind === 'pointer.move') {
    if (!isNormalizedCoordinate(value.x) || !isNormalizedCoordinate(value.y)) {
      return null
    }
    return { kind: 'pointer.move', x: value.x, y: value.y }
  }

  if (value.kind === 'pointer.button') {
    if (
      (value.button !== 'left' && value.button !== 'right' && value.button !== 'middle')
      || (value.action !== 'down' && value.action !== 'up')
      || !isNormalizedCoordinate(value.x)
      || !isNormalizedCoordinate(value.y)
    ) {
      return null
    }
    return {
      kind: 'pointer.button',
      button: value.button,
      action: value.action,
      x: value.x,
      y: value.y,
    }
  }

  if (value.kind === 'wheel') {
    if (
      !isFiniteNumber(value.deltaX)
      || !isFiniteNumber(value.deltaY)
      || Math.abs(value.deltaX) > HOST_REMOTE_MAX_WHEEL_DELTA
      || Math.abs(value.deltaY) > HOST_REMOTE_MAX_WHEEL_DELTA
      || !isNormalizedCoordinate(value.x)
      || !isNormalizedCoordinate(value.y)
    ) {
      return null
    }
    return {
      kind: 'wheel',
      deltaX: value.deltaX,
      deltaY: value.deltaY,
      x: value.x,
      y: value.y,
    }
  }

  if (value.kind === 'key') {
    const modifiers = parseModifiers(value.modifiers)
    if (
      (value.action !== 'down' && value.action !== 'up')
      || !isKeyCodeName(value.code)
      || (value.key !== undefined && typeof value.key !== 'string')
      || (value.repeat !== undefined && typeof value.repeat !== 'boolean')
      || !modifiers
    ) {
      return null
    }
    return {
      kind: 'key',
      action: value.action,
      code: value.code,
      key: typeof value.key === 'string' ? value.key.slice(0, 32) : '',
      repeat: value.repeat === true,
      modifiers,
    }
  }

  return null
}

export class HostRemoteLease {
  #ttlMs
  #now
  #controllerId = null
  #grantedAtMs = 0
  #expiresAtMs = 0
  #updatedAtMs = 0
  #reason = 'idle'

  constructor({ ttlMs = HOST_REMOTE_DEFAULT_LEASE_TTL_MS, now = () => Date.now() } = {}) {
    if (!isFiniteNumber(ttlMs) || ttlMs <= 0) {
      throw new RangeError('lease ttlMs must be a positive finite number')
    }
    if (typeof now !== 'function') {
      throw new TypeError('lease now must be a function')
    }
    this.#ttlMs = Math.floor(ttlMs)
    this.#now = now
  }

  get ttlMs() {
    return this.#ttlMs
  }

  #expireInternal(now) {
    if (this.#controllerId && this.#expiresAtMs <= now) {
      this.#controllerId = null
      this.#grantedAtMs = 0
      this.#expiresAtMs = 0
      this.#updatedAtMs = now
      this.#reason = 'expired'
      return true
    }
    return false
  }

  snapshot(now = this.#now()) {
    this.#expireInternal(now)
    return {
      controllerId: this.#controllerId,
      grantedAtMs: this.#grantedAtMs,
      expiresAtMs: this.#expiresAtMs,
      ttlMs: this.#ttlMs,
      updatedAtMs: this.#updatedAtMs,
      reason: this.#reason,
    }
  }

  request(viewerId, now = this.#now()) {
    if (!isNonEmptyString(viewerId, 128)) {
      throw new TypeError('viewerId is required')
    }
    this.#expireInternal(now)
    if (this.#controllerId && this.#controllerId !== viewerId) {
      return {
        granted: false,
        reason: 'held_by_other',
        state: this.snapshot(now),
      }
    }
    this.#controllerId = viewerId
    this.#grantedAtMs = now
    this.#expiresAtMs = now + this.#ttlMs
    this.#updatedAtMs = now
    this.#reason = 'granted'
    return {
      granted: true,
      reason: 'granted',
      state: this.snapshot(now),
    }
  }

  release(viewerId, now = this.#now()) {
    this.#expireInternal(now)
    if (!this.#controllerId || this.#controllerId !== viewerId) {
      return {
        released: false,
        reason: 'not_controller',
        state: this.snapshot(now),
      }
    }
    this.#controllerId = null
    this.#grantedAtMs = 0
    this.#expiresAtMs = 0
    this.#updatedAtMs = now
    this.#reason = 'released'
    return {
      released: true,
      state: this.snapshot(now),
    }
  }

  revoke(reason = 'revoked', now = this.#now()) {
    this.#expireInternal(now)
    if (!this.#controllerId) {
      return {
        revoked: false,
        state: this.snapshot(now),
      }
    }
    this.#controllerId = null
    this.#grantedAtMs = 0
    this.#expiresAtMs = 0
    this.#updatedAtMs = now
    this.#reason = isNonEmptyString(reason, 64) ? reason : 'revoked'
    return {
      revoked: true,
      state: this.snapshot(now),
    }
  }

  touch(viewerId, now = this.#now()) {
    this.#expireInternal(now)
    if (!this.#controllerId || this.#controllerId !== viewerId) {
      return false
    }
    this.#expiresAtMs = now + this.#ttlMs
    this.#updatedAtMs = now
    return true
  }

  canAcceptInput(viewerId, now = this.#now()) {
    this.#expireInternal(now)
    return Boolean(this.#controllerId && this.#controllerId === viewerId)
  }

  expire(now = this.#now()) {
    return this.#expireInternal(now)
  }
}
