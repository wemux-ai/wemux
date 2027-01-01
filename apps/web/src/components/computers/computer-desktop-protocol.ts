// [INPUT]: Shared Computer desktop protocol contracts, viewer identity, lease DTOs, and browser viewport geometry.
// [OUTPUT]: Pure viewer protocol helpers: URL resolution, codec capabilities, message parsing, lease gating, input mapping, reconnect backoff.
// [POS]: Testable browser-side protocol/lease logic consumed by use-computer-desktop and console UI; no React or DOM side effects.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  COMPUTER_DESKTOP_PROTOCOL_VERSION,
  type ComputerDesktopClientKind,
  type DesktopCodec,
  type DesktopControlLostReason,
  type DesktopInputEvent,
  type DesktopLeaseRejectionReason,
  type DesktopViewerCapabilities,
  type LeaseHolderDto,
  type LeaseStateDto,
  type ViewerClientMessage,
  type ViewerServerMessage,
} from '@shared/types'

export const DESKTOP_RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const
export const DESKTOP_H264_PREFERRED_CODEC = 'avc1.42E01E'
export const DESKTOP_DEFAULT_MAX_WIDTH = 3_840
export const DESKTOP_DEFAULT_MAX_HEIGHT = 2_160
export const DESKTOP_MAX_WHEEL_DELTA = 10_000
export const DESKTOP_MAX_TEXT_LENGTH = 4_096
export const DESKTOP_TRACKPAD_SENSITIVITY = 0.0025

const VIEWER_SERVER_MESSAGE_TYPES = new Set<ViewerServerMessage['type']>([
  'desktop.session.state',
  'desktop.lease.state',
  'desktop.control.granted',
  'desktop.control.lost',
  'desktop.lease.rejected',
  'desktop.input.rejected',
  'desktop.display.rejected',
  'desktop.pong',
  'desktop.error',
])

const TERMINAL_VIEWER_ERROR_CODES = new Set([
  'unauthorized',
  'computer_not_approved',
  'session_closed',
  'protocol_mismatch',
  'rate_limited',
])

export const resolveDesktopWsUrl = (wsUrl: string, origin?: string): string => {
  const trimmed = wsUrl.trim()
  if (!trimmed) {
    return ''
  }
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed
  }
  const fallbackOrigin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://127.0.0.1'
  const baseOrigin = (origin?.trim() || fallbackOrigin).replace(/\/+$/, '')
  try {
    const resolved = new URL(trimmed, `${baseOrigin}/`)
    resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:'
    return resolved.toString()
  } catch {
    return ''
  }
}

export const buildViewerWebSocketUrl = (params: {
  wsUrl: string
  sessionId: string
  viewerId: string
  token: string
  origin?: string
}): string => {
  const resolved = resolveDesktopWsUrl(params.wsUrl, params.origin)
  if (!resolved) {
    return ''
  }
  try {
    const url = new URL(resolved)
    url.searchParams.set('session_id', params.sessionId)
    url.searchParams.set('viewer_id', params.viewerId)
    url.searchParams.set('token', params.token)
    return url.toString()
  } catch {
    return resolved
  }
}

export const clampUnitInterval = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(1, Math.max(0, value))
}

export const buildViewerCapabilities = (params: {
  webCodecsSupported: boolean
  clientKind?: ComputerDesktopClientKind
  maxWidth?: number
  maxHeight?: number
}): DesktopViewerCapabilities => {
  const codecs: DesktopCodec[] = params.webCodecsSupported ? ['h264', 'jpeg'] : ['jpeg']
  return {
    codecs,
    decode: params.webCodecsSupported ? 'webcodecs' : 'jpeg',
    maxWidth: Math.max(1, Math.floor(params.maxWidth ?? DESKTOP_DEFAULT_MAX_WIDTH)),
    maxHeight: Math.max(1, Math.floor(params.maxHeight ?? DESKTOP_DEFAULT_MAX_HEIGHT)),
    clientKind: params.clientKind ?? 'web',
  }
}

export const selectPreferredCodec = (params: {
  preferredCodec?: DesktopCodec
  webCodecsSupported: boolean
}): DesktopCodec => {
  if (params.preferredCodec === 'jpeg') {
    return 'jpeg'
  }
  if (params.preferredCodec === 'h264') {
    return params.webCodecsSupported ? 'h264' : 'jpeg'
  }
  return params.webCodecsSupported ? 'h264' : 'jpeg'
}

export const resolveViewerClientKind = (params: {
  explicit?: ComputerDesktopClientKind
  isDesktopNative?: boolean
  isTouchDevice?: boolean
}): ComputerDesktopClientKind => {
  if (params.explicit) {
    return params.explicit
  }
  if (params.isDesktopNative) {
    return 'desktop'
  }
  if (params.isTouchDevice) {
    return 'mobile'
  }
  return 'web'
}

export const detectWebCodecsH264Support = async (): Promise<boolean> => {
  if (typeof VideoDecoder === 'undefined' || typeof VideoDecoder.isConfigSupported !== 'function') {
    return false
  }
  try {
    const result = await VideoDecoder.isConfigSupported({
      codec: DESKTOP_H264_PREFERRED_CODEC,
      optimizeForLatency: true,
    })
    return result.supported === true
  } catch {
    return false
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

export const isViewerServerMessage = (value: unknown): value is ViewerServerMessage => {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  return VIEWER_SERVER_MESSAGE_TYPES.has(value.type as ViewerServerMessage['type'])
}

export const parseViewerServerMessage = (raw: string): ViewerServerMessage | null => {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isViewerServerMessage(parsed) ? parsed : null
  } catch {
    return null
  }
}

export const createViewerHelloMessage = (params: {
  sessionId: string
  viewerId: string
  token: string
  capabilities: DesktopViewerCapabilities
}): ViewerClientMessage => ({
  type: 'desktop.viewer.hello',
  protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
  sessionId: params.sessionId,
  viewerId: params.viewerId,
  token: params.token,
  capabilities: params.capabilities,
})

export const isLeaseControlled = (lease?: LeaseStateDto | null): boolean => (
  Boolean(lease && lease.status === 'controlled')
)

export const isLeaseHeldByViewer = (
  lease: LeaseStateDto | null | undefined,
  viewerId: string | null | undefined,
): boolean => (
  Boolean(
    lease
    && lease.status === 'controlled'
    && lease.leaseId
    && typeof lease.epoch === 'number'
    && lease.holder?.kind === 'human'
    && viewerId
    && lease.holder.id === viewerId,
  )
)

export const canViewerSendInput = (params: {
  connected: boolean
  lease: LeaseStateDto | null | undefined
  viewerId: string | null | undefined
}): boolean => (
  params.connected && isLeaseHeldByViewer(params.lease, params.viewerId)
)

export type DesktopLeaseAction = 'acquire' | 'takeover' | 'release'

export const resolveLeaseAction = (
  lease: LeaseStateDto | null | undefined,
  viewerId: string | null | undefined,
): DesktopLeaseAction => {
  if (!lease || lease.status === 'free') {
    return 'acquire'
  }
  if (isLeaseHeldByViewer(lease, viewerId)) {
    return 'release'
  }
  return 'takeover'
}

export const buildLeaseRequestMessage = (
  action: DesktopLeaseAction,
  surface: 'pointer' = 'pointer',
): ViewerClientMessage => {
  if (action === 'acquire') {
    return { type: 'desktop.lease.acquire', surface }
  }
  if (action === 'takeover') {
    return { type: 'desktop.lease.takeover', surface }
  }
  return { type: 'desktop.lease.release', surface }
}

export const buildLeaseHeartbeatMessage = (
  lease: LeaseStateDto | null | undefined,
  viewerId?: string | null,
): ViewerClientMessage | null => {
  if (!lease || lease.status !== 'controlled' || !lease.leaseId || typeof lease.epoch !== 'number') {
    return null
  }
  if (viewerId !== undefined && !isLeaseHeldByViewer(lease, viewerId)) {
    return null
  }
  return {
    type: 'desktop.lease.heartbeat',
    leaseId: lease.leaseId,
    epoch: lease.epoch,
  }
}

export const buildDesktopInputClientMessage = (params: {
  lease: LeaseStateDto | null | undefined
  viewerId: string | null | undefined
  seq: number
  event: DesktopInputEvent
  surface?: 'pointer'
}): ViewerClientMessage | null => {
  if (!isLeaseHeldByViewer(params.lease, params.viewerId)) {
    return null
  }
  const leaseId = params.lease?.leaseId
  const epoch = params.lease?.epoch
  if (!leaseId || typeof epoch !== 'number' || !Number.isInteger(params.seq) || params.seq < 0) {
    return null
  }
  return {
    type: 'desktop.input.event',
    surface: params.surface ?? 'pointer',
    leaseId,
    epoch,
    seq: params.seq,
    event: params.event,
  }
}

export const buildDisplaySelectMessage = (displayId: string): ViewerClientMessage | null => {
  const trimmed = displayId.trim()
  if (!trimmed || trimmed.length > 128) {
    return null
  }
  return { type: 'desktop.display.select', displayId: trimmed }
}

export const withActiveDisplayId = (
  event: DesktopInputEvent,
  displayId: string | null | undefined,
): DesktopInputEvent => {
  if (!displayId) {
    return event
  }
  if (event.kind !== 'pointer.move' && event.kind !== 'pointer.button' && event.kind !== 'pointer.wheel') {
    return event
  }
  if (event.displayId) {
    return event
  }
  return { ...event, displayId }
}

export const resolveReconnectDelay = (attempt: number): number => {
  const index = Math.max(0, Math.min(DESKTOP_RECONNECT_DELAYS_MS.length - 1, Math.floor(attempt)))
  return DESKTOP_RECONNECT_DELAYS_MS[index]
}

export const isTerminalViewerErrorCode = (code: string | null | undefined): boolean => (
  Boolean(code && TERMINAL_VIEWER_ERROR_CODES.has(code))
)

export const isTerminalSessionStatus = (status: string | null | undefined): boolean => (
  status === 'closed' || status === 'error'
)

export const applyControlLostToLease = (
  surface: 'pointer',
  newHolder?: LeaseHolderDto | null,
): LeaseStateDto => {
  if (newHolder) {
    return {
      status: 'controlled',
      surface,
      holder: newHolder,
    }
  }
  return {
    status: 'free',
    surface,
  }
}

export const normalizeViewerPointer = (
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null => {
  if (
    !Number.isFinite(clientX)
    || !Number.isFinite(clientY)
    || !Number.isFinite(rect.left)
    || !Number.isFinite(rect.top)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || rect.width <= 0
    || rect.height <= 0
  ) {
    return null
  }
  return {
    x: clampUnitInterval((clientX - rect.left) / rect.width),
    y: clampUnitInterval((clientY - rect.top) / rect.height),
  }
}

export const mapTrackpadDelta = (
  current: { x: number; y: number },
  deltaX: number,
  deltaY: number,
  sensitivity = DESKTOP_TRACKPAD_SENSITIVITY,
): { x: number; y: number } => ({
  x: clampUnitInterval(current.x + (Number.isFinite(deltaX) ? deltaX : 0) * sensitivity),
  y: clampUnitInterval(current.y + (Number.isFinite(deltaY) ? deltaY : 0) * sensitivity),
})

export const clampWheelDelta = (value: number, scale = 1): number => {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.max(-DESKTOP_MAX_WHEEL_DELTA, Math.min(DESKTOP_MAX_WHEEL_DELTA, value * scale))
}

export const sanitizeDesktopTextEvent = (text: string): string => (
  text.slice(0, DESKTOP_MAX_TEXT_LENGTH)
)

export const readErrorStatus = (error: unknown): number | undefined => {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' ? status : undefined
  }
  return undefined
}

export const readErrorCode = (error: unknown): string | undefined => {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

export const readErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message.trim()) {
    return error.message
  }
  return typeof error === 'string' ? error : 'unknown error'
}
