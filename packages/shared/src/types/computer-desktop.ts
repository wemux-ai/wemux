// [INPUT]: Computer desktop viewer/host control messages, control lease DTOs, and media frame bytes.
// [OUTPUT]: Desktop protocol unions plus validated binary frame codec and session snapshot contracts.
// [POS]: Shared protocol layer for Computer remote desktop sessions (P1.0 contracts; WS routes are P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerDisplayInfo,
  ComputerEncoder,
  ComputerHostCapabilities,
  ComputerPermissionState,
} from './computer'

export const COMPUTER_DESKTOP_PROTOCOL_VERSION = 'computer-desktop.v1' as const

export const COMPUTER_DESKTOP_FRAME_HEADER_BYTES = 4
export const COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES = 4096
export const COMPUTER_DESKTOP_MAX_FRAME_BYTES = 8 * 1024 * 1024

export type ComputerDesktopProtocolVersion = typeof COMPUTER_DESKTOP_PROTOCOL_VERSION
export type DesktopCodec = ComputerEncoder
export type DesktopSurface = 'pointer'
export type DesktopTransport = 'ws-relay' | 'webrtc'
export type ComputerDesktopSessionStatus = 'opening' | 'waiting_host' | 'active' | 'closed' | 'error'
export type ComputerDesktopCodecState = 'negotiating' | DesktopCodec
export type ComputerDesktopViewerStatus = 'connecting' | 'connected' | 'disconnected' | 'left' | 'revoked'
export type ComputerDesktopClientKind = 'web' | 'desktop' | 'mobile'

export type DesktopLeaseRejectionReason =
  | 'control_busy'
  | 'control_lost'
  | 'not_controller'
  | 'lease_expired'
  | 'human_has_priority'

export type DesktopControlLostReason =
  | 'takeover'
  | 'released'
  | 'heartbeat_timeout'
  | 'host_disconnected'
  | 'session_closed'
  | 'computer_revoked'

export interface DesktopInputPointerMoveEvent {
  kind: 'pointer.move'
  x: number
  y: number
  displayId?: string
}

export interface DesktopInputPointerButtonEvent {
  kind: 'pointer.button'
  x: number
  y: number
  button: 'left' | 'right' | 'middle'
  action: 'down' | 'up'
  displayId?: string
}

export interface DesktopInputPointerWheelEvent {
  kind: 'pointer.wheel'
  x: number
  y: number
  deltaX: number
  deltaY: number
  displayId?: string
}

export interface DesktopInputKeyEvent {
  kind: 'key.down' | 'key.up'
  code: string
  key?: string
  modifiers?: string[]
}

export interface DesktopInputTextEvent {
  kind: 'text'
  text: string
}

export type DesktopInputEvent =
  | DesktopInputPointerMoveEvent
  | DesktopInputPointerButtonEvent
  | DesktopInputPointerWheelEvent
  | DesktopInputKeyEvent
  | DesktopInputTextEvent

export interface LeaseHolderDto {
  kind: 'human' | 'agent'
  id: string
  name?: string
}

export interface LeaseStateDto {
  status: 'free' | 'controlled'
  surface: DesktopSurface
  leaseId?: string
  epoch?: number
  holder?: LeaseHolderDto
  acquiredAt?: string
  expiresAt?: string
}

export interface DesktopSessionConfig {
  codec: DesktopCodec
  maxFps: number
  maxBitrateKbps: number
  maxWidth: number
  maxHeight: number
}

export interface DesktopViewerCapabilities {
  codecs: DesktopCodec[]
  decode: 'webcodecs' | 'jpeg'
  maxWidth: number
  maxHeight: number
  clientKind: ComputerDesktopClientKind
}

export interface ComputerDesktopSessionSnapshot {
  id: string
  computerId: string
  ownerUserId: string
  status: ComputerDesktopSessionStatus
  transport: DesktopTransport
  codec: ComputerDesktopCodecState
  config: DesktopSessionConfig
  hostConnectedAt?: string
  hostDisconnectedAt?: string
  closeReason?: string
  createdAt: string
  updatedAt: string
  closedAt?: string
}

export interface ComputerDesktopViewerDto {
  viewerId: string
  sessionId: string
  clientDeviceId?: string
  clientLabel?: string
  clientKind?: ComputerDesktopClientKind
  status: ComputerDesktopViewerStatus
  joinedAt: string
  lastHeartbeatAt?: string
  leftAt?: string
}

export interface ComputerDesktopSessionJoinResponse {
  session: ComputerDesktopSessionSnapshot
  viewerId: string
  token: string
  wsUrl: string
  expiresAt: string
}

export interface ComputerDesktopSessionTokenResponse {
  token: string
  wsUrl: string
  expiresAt: string
}

// Viewer -> Control Plane
export type ViewerClientMessage =
  | {
      type: 'desktop.viewer.hello'
      protocolVersion: ComputerDesktopProtocolVersion
      sessionId: string
      viewerId: string
      token: string
      capabilities: DesktopViewerCapabilities
    }
  | { type: 'desktop.lease.acquire'; surface: DesktopSurface }
  | { type: 'desktop.lease.takeover'; surface: DesktopSurface }
  | { type: 'desktop.lease.release'; surface: DesktopSurface }
  | { type: 'desktop.lease.heartbeat'; leaseId: string; epoch: number }
  | {
      type: 'desktop.input.event'
      surface: DesktopSurface
      leaseId: string
      epoch: number
      seq: number
      event: DesktopInputEvent
    }
  | { type: 'desktop.display.select'; displayId: string }
  | { type: 'desktop.ping'; pingId: string }

// Control Plane -> Viewer
export type ViewerServerMessage =
  | {
      type: 'desktop.session.state'
      sessionId: string
      computer: { id: string; name: string; platform: string }
      status: ComputerDesktopSessionStatus
      codec?: DesktopCodec
      viewers: Array<{ viewerId: string; clientKind: string; label?: string }>
      lease: LeaseStateDto
      hostCapabilities?: ComputerHostCapabilities
      activeDisplayId?: string
      closeReason?: string
      error?: { code: string; message: string }
    }
  | { type: 'desktop.lease.state'; surface: DesktopSurface; lease: LeaseStateDto }
  | { type: 'desktop.control.granted'; surface: DesktopSurface; lease: LeaseStateDto }
  | {
      type: 'desktop.control.lost'
      surface: DesktopSurface
      reason: DesktopControlLostReason
      newHolder?: LeaseHolderDto
    }
  | {
      type: 'desktop.lease.rejected'
      requestId?: string
      reason: DesktopLeaseRejectionReason
      holder?: LeaseHolderDto
    }
  | {
      type: 'desktop.input.rejected'
      seq: number
      reason: 'not_controller' | 'control_lost' | 'lease_expired'
    }
  | {
      type: 'desktop.display.rejected'
      displayId: string
      reason: 'invalid_display' | 'host_unavailable' | 'not_controller'
    }
  | { type: 'desktop.pong'; pingId: string }
  | {
      type: 'desktop.error'
      code:
        | 'unauthorized'
        | 'computer_offline'
        | 'computer_not_approved'
        | 'session_closed'
        | 'host_unavailable'
        | 'protocol_mismatch'
        | 'rate_limited'
      message: string
    }

// Host -> Control Plane (host tunnel)
export type HostToControlPlaneMessage =
  | {
      type: 'desktop.host.hello'
      protocolVersion: ComputerDesktopProtocolVersion
      sessionId: string
      tunnelToken: string
      executorId: string
      capabilities: ComputerHostCapabilities
    }
  | {
      type: 'desktop.host.status'
      sessionId: string
      status: 'capturing' | 'stopped' | 'error'
      permissions?: { screenRecording: ComputerPermissionState; accessibility: ComputerPermissionState }
      displays?: ComputerDisplayInfo[]
      activeDisplayId?: string
      error?: { code: string; message: string }
    }
  | {
      type: 'desktop.host.input.rejected'
      sessionId: string
      seq: number
      reason: 'stale_lease' | 'lease_mismatch' | 'input_unavailable'
    }
  | { type: 'desktop.host.pong'; pingId: string }

// Control Plane -> Host (host tunnel)
export type ControlPlaneToHostMessage =
  | {
      type: 'desktop.host.hello.ack'
      accepted: boolean
      reason?:
        | 'invalid_token'
        | 'session_not_found'
        | 'session_closed'
        | 'executor_mismatch'
        | 'protocol_mismatch'
        | 'tunnel_conflict'
      connectionId?: string
      heartbeatIntervalMs: number
    }
  | {
      type: 'desktop.host.configure'
      sessionId: string
      config: DesktopSessionConfig
      reason: 'initial' | 'viewer_join' | 'viewer_leave' | 'codec_change' | 'network'
    }
  | {
      type: 'desktop.host.lease'
      sessionId: string
      surface: DesktopSurface
      lease: LeaseStateDto
    }
  | {
      type: 'desktop.host.control_lost'
      sessionId: string
      surface: DesktopSurface
      leaseId: string
      epoch: number
      reason: string
    }
  | {
      type: 'desktop.host.input'
      sessionId: string
      surface: DesktopSurface
      leaseId: string
      epoch: number
      seq: number
      event: DesktopInputEvent
    }
  | {
      type: 'desktop.host.displays.request'
      sessionId: string
      requestId: string
    }
  | {
      type: 'desktop.host.display.select'
      sessionId: string
      displayId: string
    }
  | { type: 'desktop.host.ping'; pingId: string }

export interface DesktopMediaFrameHeader {
  type: 'desktop.frame'
  sessionId: string
  seq: number
  codec: DesktopCodec
  keyframe: boolean
  tsMs: number
  width: number
  height: number
  displayId?: string
}

const desktopTextEncoder = new TextEncoder()
const desktopTextDecoder = new TextDecoder()

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

const isNonEmptyString = (value: unknown, maxLength = 256): value is string => (
  typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
)

const isPositiveInteger = (value: unknown): value is number => (
  typeof value === 'number' && Number.isInteger(value) && value > 0
)

const isNonNegativeInteger = (value: unknown): value is number => (
  typeof value === 'number' && Number.isInteger(value) && value >= 0
)

export const isDesktopMediaFrameHeader = (value: unknown): value is DesktopMediaFrameHeader => {
  if (!isRecord(value)) {
    return false
  }

  if (
    value.type !== 'desktop.frame'
    || !isNonEmptyString(value.sessionId)
    || !isNonNegativeInteger(value.seq)
    || (value.codec !== 'h264' && value.codec !== 'jpeg')
    || typeof value.keyframe !== 'boolean'
    || typeof value.tsMs !== 'number'
    || !Number.isFinite(value.tsMs)
    || value.tsMs < 0
    || !isPositiveInteger(value.width)
    || value.width > 16384
    || !isPositiveInteger(value.height)
    || value.height > 16384
  ) {
    return false
  }

  return value.displayId === undefined || isNonEmptyString(value.displayId)
}

export const encodeDesktopMediaFrame = (
  header: DesktopMediaFrameHeader,
  payload: Uint8Array,
) => {
  if (!isDesktopMediaFrameHeader(header)) {
    throw new TypeError('invalid computer desktop media frame header')
  }

  if (!(payload instanceof Uint8Array)) {
    throw new TypeError('computer desktop media frame payload must be a Uint8Array')
  }

  if (payload.byteLength <= 0 || payload.byteLength > COMPUTER_DESKTOP_MAX_FRAME_BYTES) {
    throw new RangeError('computer desktop media frame payload is outside the supported size range')
  }

  const headerBytes = desktopTextEncoder.encode(JSON.stringify(header))
  if (headerBytes.byteLength <= 0 || headerBytes.byteLength > COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES) {
    throw new RangeError('computer desktop media frame header is outside the supported size range')
  }

  const frame = new Uint8Array(COMPUTER_DESKTOP_FRAME_HEADER_BYTES + headerBytes.byteLength + payload.byteLength)
  new DataView(frame.buffer, frame.byteOffset, COMPUTER_DESKTOP_FRAME_HEADER_BYTES)
    .setUint32(0, headerBytes.byteLength, false)
  frame.set(headerBytes, COMPUTER_DESKTOP_FRAME_HEADER_BYTES)
  frame.set(payload, COMPUTER_DESKTOP_FRAME_HEADER_BYTES + headerBytes.byteLength)
  return frame
}

export const decodeDesktopMediaFrame = (data: Uint8Array | ArrayBuffer | ArrayBufferView) => {
  const frame = data instanceof Uint8Array
    ? data
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)

  if (frame.byteLength < COMPUTER_DESKTOP_FRAME_HEADER_BYTES) {
    return null
  }

  const headerLength = new DataView(frame.buffer, frame.byteOffset, COMPUTER_DESKTOP_FRAME_HEADER_BYTES)
    .getUint32(0, false)
  if (
    headerLength <= 0
    || headerLength > COMPUTER_DESKTOP_MAX_FRAME_HEADER_BYTES
    || COMPUTER_DESKTOP_FRAME_HEADER_BYTES + headerLength > frame.byteLength
  ) {
    return null
  }

  const headerStart = COMPUTER_DESKTOP_FRAME_HEADER_BYTES
  const payloadStart = headerStart + headerLength
  if (payloadStart >= frame.byteLength) {
    return null
  }

  let header: unknown
  try {
    header = JSON.parse(desktopTextDecoder.decode(frame.subarray(headerStart, payloadStart)))
  } catch {
    return null
  }

  if (!isDesktopMediaFrameHeader(header)) {
    return null
  }

  return {
    header,
    payload: frame.subarray(payloadStart),
  }
}
