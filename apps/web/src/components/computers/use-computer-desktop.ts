// [INPUT]: Computer id, viewer capabilities, REST desktop session/token APIs, viewer WebSocket protocol messages, and media frames.
// [OUTPUT]: React hook state/actions for joining, viewing, reconnecting, token refresh, codec negotiation, lease control, and gated input sending.
// [POS]: Browser remote desktop connection controller used by ComputerConsole; protocol/pure decisions live in computer-desktop-protocol.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type ComputerDesktopClientKind,
  type ComputerDesktopSessionJoinResponse,
  type ComputerDesktopSessionSnapshot,
  type DesktopCodec,
  type DesktopControlLostReason,
  type DesktopInputEvent,
  type DesktopLeaseRejectionReason,
  type DesktopMediaFrameHeader,
  type DesktopViewerCapabilities,
  type LeaseHolderDto,
  type LeaseStateDto,
  type ViewerClientMessage,
  type ViewerServerMessage,
} from '@shared/types'
import { decodeDesktopMediaFrame } from '@shared/types'
import { api } from '../../lib/api'
import { isDesktopNativeClient } from '../../lib/native-client'
import {
  applyControlLostToLease,
  buildDesktopInputClientMessage,
  buildDisplaySelectMessage,
  buildLeaseHeartbeatMessage,
  buildLeaseRequestMessage,
  buildViewerCapabilities,
  buildViewerWebSocketUrl,
  canViewerSendInput,
  createViewerHelloMessage,
  detectWebCodecsH264Support,
  isLeaseHeldByViewer,
  isTerminalViewerErrorCode,
  parseViewerServerMessage,
  readErrorCode,
  readErrorMessage,
  readErrorStatus,
  resolveReconnectDelay,
  resolveViewerClientKind,
  sanitizeDesktopTextEvent,
  selectPreferredCodec,
  withActiveDisplayId,
} from './computer-desktop-protocol'

export type DesktopSessionStateMessage = Extract<ViewerServerMessage, { type: 'desktop.session.state' }>

export type ComputerDesktopPhase =
  | 'idle'
  | 'joining'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed'
  | 'error'

export interface ComputerDesktopStats {
  frames: number
  fps: number
  kbps: number
  width?: number
  height?: number
  codec?: DesktopCodec
  lastFrameAt?: number
}

export interface ComputerDesktopControlLostState {
  reason: DesktopControlLostReason
  newHolder?: LeaseHolderDto
}

export interface ComputerDesktopLeaseRejectionState {
  reason: DesktopLeaseRejectionReason
  holder?: LeaseHolderDto
}

export interface ComputerDesktopClientState {
  phase: ComputerDesktopPhase
  error: string | null
  errorCode: string | null
  session: ComputerDesktopSessionSnapshot | null
  viewerId: string | null
  sessionState: DesktopSessionStateMessage | null
  lease: LeaseStateDto
  holdingControl: boolean
  controlLost: ComputerDesktopControlLostState | null
  leaseRejection: ComputerDesktopLeaseRejectionState | null
  inputRejectionReason: string | null
  latencyMs: number | null
  stats: ComputerDesktopStats
  pendingControlAction: 'acquire' | 'takeover' | 'release' | null
  activeDisplayId: string | null
  displayError: 'invalid_display' | 'host_unavailable' | 'not_controller' | null
}

const EMPTY_LEASE: LeaseStateDto = { status: 'free', surface: 'pointer' }

const INITIAL_STATE: ComputerDesktopClientState = {
  phase: 'idle',
  error: null,
  errorCode: null,
  session: null,
  viewerId: null,
  sessionState: null,
  lease: EMPTY_LEASE,
  holdingControl: false,
  controlLost: null,
  leaseRejection: null,
  inputRejectionReason: null,
  latencyMs: null,
  stats: { frames: 0, fps: 0, kbps: 0 },
  pendingControlAction: null,
  activeDisplayId: null,
  displayError: null,
}

const TERMINAL_JOIN_STATUSES = new Set([400, 401, 403, 404, 501])
const TERMINAL_CLOSE_REASONS = new Set([
  'owner_closed',
  'computer_revoked',
  'access_policy_changed',
  'server_restart',
  'viewer_left',
])
const RECREATE_SESSION_STATUSES = new Set([404, 409, 410])

export interface UseComputerDesktopOptions {
  computerId: string
  enabled?: boolean
  preferredCodec?: DesktopCodec
  clientKind?: ComputerDesktopClientKind
  /** Change this value to force a fresh join even while enabled stays true. */
  connectionKey?: string | number
  onFrame?: (header: DesktopMediaFrameHeader, payload: Uint8Array) => void
}

export interface UseComputerDesktopResult extends ComputerDesktopClientState {
  acquireControl: () => boolean
  takeoverControl: () => boolean
  releaseControl: () => boolean
  selectDisplay: (displayId: string) => boolean
  sendInput: (event: DesktopInputEvent) => boolean
  disconnect: () => void
}

const readTouchDevice = () => {
  if (typeof window === 'undefined') {
    return false
  }
  return window.matchMedia?.('(pointer: coarse)').matches === true
}

const readClientDeviceId = () => {
  if (typeof window === 'undefined') {
    return undefined
  }
  try {
    const storageKey = 'wemux-computer-client-device-id'
    const existing = window.localStorage.getItem(storageKey)
    if (existing?.trim()) {
      return existing.trim()
    }
    const generated = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    window.localStorage.setItem(storageKey, generated)
    return generated
  } catch {
    return undefined
  }
}

const readClientLabel = () => {
  if (typeof navigator === 'undefined') {
    return undefined
  }
  const label = navigator.platform?.trim() || navigator.userAgent?.slice(0, 120).trim()
  return label || undefined
}

const shouldStopReconnectingForError = (error: unknown) => {
  const status = readErrorStatus(error)
  const code = readErrorCode(error)
  if (status && TERMINAL_JOIN_STATUSES.has(status)) {
    return status !== 409
  }
  if (isTerminalViewerErrorCode(code)) {
    return true
  }
  return code === 'computer_not_approved'
    || code === 'remote_desktop_disabled'
    || code === 'computer_gate_denied'
    || code === 'computer_not_found'
    || code === 'computer_executor_missing'
    || code === 'computer_desktop_not_implemented'
}

const shouldRecreateSessionAfterRefreshFailure = (error: unknown) => {
  const status = readErrorStatus(error)
  return Boolean(status && RECREATE_SESSION_STATUSES.has(status))
}

export const isTerminalJoinError = shouldStopReconnectingForError

export const useComputerDesktop = ({
  computerId,
  enabled = true,
  preferredCodec,
  clientKind,
  connectionKey,
  onFrame,
}: UseComputerDesktopOptions): UseComputerDesktopResult => {
  const [state, setState] = useState<ComputerDesktopClientState>(INITIAL_STATE)
  const onFrameRef = useRef(onFrame)
  onFrameRef.current = onFrame

  const wsRef = useRef<WebSocket | null>(null)
  const joinRef = useRef<ComputerDesktopSessionJoinResponse | null>(null)
  const viewerIdRef = useRef<string | null>(null)
  const tokenRef = useRef<string | null>(null)
  const capabilitiesRef = useRef<DesktopViewerCapabilities | null>(null)
  const leaseRef = useRef<LeaseStateDto>(EMPTY_LEASE)
  const holdingRef = useRef(false)
  const connectedRef = useRef(false)
  const activeDisplayIdRef = useRef<string | null>(null)
  const seqRef = useRef(0)
  const pendingMoveRef = useRef<DesktopInputEvent | null>(null)
  const moveFrameRef = useRef<number | null>(null)
  const pingSamplesRef = useRef(new Map<string, number>())
  const terminalRef = useRef(false)
  const manuallyClosedRef = useRef(false)
  const disconnectRef = useRef<(() => void) | null>(null)

  const clearPendingPointerMove = useCallback(() => {
    pendingMoveRef.current = null
    if (moveFrameRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(moveFrameRef.current)
      } else {
        clearTimeout(moveFrameRef.current)
      }
      moveFrameRef.current = null
    }
  }, [])

  const sendRawMessage = useCallback((message: ViewerClientMessage): boolean => {
    const socket = wsRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false
    }
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }, [])

  const sendDesktopInputNow = useCallback((event: DesktopInputEvent): boolean => {
    if (!canViewerSendInput({
      connected: connectedRef.current,
      lease: leaseRef.current,
      viewerId: viewerIdRef.current,
    })) {
      return false
    }
    const nextSeq = seqRef.current
    const message = buildDesktopInputClientMessage({
      lease: leaseRef.current,
      viewerId: viewerIdRef.current,
      seq: nextSeq,
      event,
    })
    if (!message) {
      return false
    }
    seqRef.current = nextSeq + 1
    const socket = wsRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false
    }
    // Interactive pointer motion may be coalesced by the browser; avoid letting a slow
    // socket accumulate stale move frames, while never dropping buttons/keys/text.
    if (event.kind === 'pointer.move' && socket.bufferedAmount > 256 * 1024) {
      return false
    }
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }, [])

  const flushPendingPointerMove = useCallback(() => {
    moveFrameRef.current = null
    const pending = pendingMoveRef.current
    pendingMoveRef.current = null
    if (!pending) {
      return
    }
    sendDesktopInputNow(pending)
  }, [sendDesktopInputNow])

  useEffect(() => () => clearPendingPointerMove(), [clearPendingPointerMove])

  const sendInput = useCallback((event: DesktopInputEvent): boolean => {
    if (!canViewerSendInput({
      connected: connectedRef.current,
      lease: leaseRef.current,
      viewerId: viewerIdRef.current,
    })) {
      clearPendingPointerMove()
      return false
    }
    const baseEvent = event.kind === 'text'
      ? { ...event, text: sanitizeDesktopTextEvent(event.text) }
      : event
    const safeEvent = withActiveDisplayId(baseEvent, activeDisplayIdRef.current)
    if (safeEvent.kind !== 'pointer.move') {
      if (pendingMoveRef.current) {
        if (moveFrameRef.current !== null) {
          if (typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(moveFrameRef.current)
          } else {
            clearTimeout(moveFrameRef.current)
          }
          moveFrameRef.current = null
        }
        const pending = pendingMoveRef.current
        pendingMoveRef.current = null
        sendDesktopInputNow(pending)
      }
      return sendDesktopInputNow(safeEvent)
    }
    pendingMoveRef.current = safeEvent
    if (moveFrameRef.current === null) {
      if (typeof requestAnimationFrame === 'function') {
        moveFrameRef.current = requestAnimationFrame(flushPendingPointerMove)
      } else {
        moveFrameRef.current = setTimeout(flushPendingPointerMove, 16) as unknown as number
      }
    }
    return true
  }, [clearPendingPointerMove, flushPendingPointerMove, sendDesktopInputNow])

  const requestLeaseAction = useCallback((action: 'acquire' | 'takeover' | 'release'): boolean => {
    if (!connectedRef.current) {
      return false
    }
    if (action === 'release' && !holdingRef.current && leaseRef.current.status === 'free') {
      return false
    }
    clearPendingPointerMove()
    const sent = sendRawMessage(buildLeaseRequestMessage(action))
    if (!sent) {
      return false
    }
    if (action === 'release') {
      const nextLease = EMPTY_LEASE
      leaseRef.current = nextLease
      holdingRef.current = false
      setState((prev) => ({
        ...prev,
        lease: nextLease,
        holdingControl: false,
        pendingControlAction: 'release',
      }))
    } else {
      setState((prev) => ({
        ...prev,
        pendingControlAction: action,
        leaseRejection: null,
        controlLost: null,
        inputRejectionReason: null,
      }))
    }
    return true
  }, [clearPendingPointerMove, sendRawMessage])

  const acquireControl = useCallback(() => requestLeaseAction('acquire'), [requestLeaseAction])
  const takeoverControl = useCallback(() => requestLeaseAction('takeover'), [requestLeaseAction])
  const releaseControl = useCallback(() => requestLeaseAction('release'), [requestLeaseAction])
  const selectDisplay = useCallback((displayId: string): boolean => {
    if (!connectedRef.current || !holdingRef.current) {
      return false
    }
    const message = buildDisplaySelectMessage(displayId)
    if (!message) {
      return false
    }
    setState((prev) => ({ ...prev, displayError: null }))
    return sendRawMessage(message)
  }, [sendRawMessage])
  const disconnect = useCallback(() => { disconnectRef.current?.() }, [])

  useEffect(() => {
    if (!enabled || !computerId) {
      setState((prev) => (prev.phase === 'idle' ? prev : INITIAL_STATE))
      return
    }

    let disposed = false
    let reconnectAttempt = 0
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let statsTimer: ReturnType<typeof setInterval> | null = null
    let localSocket: WebSocket | null = null
    let joinedSessionId: string | null = null
    let joinPayload: Parameters<typeof api.createComputerDesktopSession>[1] = {}
    let statsTickFrames = 0
    let statsTickBytes = 0
    let totalFrames = 0

    terminalRef.current = false
    manuallyClosedRef.current = false
    joinedSessionId = null
    leaseRef.current = EMPTY_LEASE
    holdingRef.current = false
    activeDisplayIdRef.current = null
    connectedRef.current = false
    seqRef.current = 0
    pingSamplesRef.current = new Map()

    const isCurrent = () => !disposed

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
    }

    const clearConnectionOnlyTimers = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer)
        heartbeatTimer = null
      }
      if (pingTimer !== null) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      if (statsTimer !== null) {
        clearInterval(statsTimer)
        statsTimer = null
      }
    }

    const clearConnectionTimers = () => {
      clearConnectionOnlyTimers()
      clearReconnectTimer()
    }

    const applyLease = (nextLease: LeaseStateDto) => {
      const wasHolding = holdingRef.current
      const nowHolding = isLeaseHeldByViewer(nextLease, viewerIdRef.current)
      leaseRef.current = nextLease
      holdingRef.current = nowHolding
      if (wasHolding && !nowHolding) {
        clearPendingPointerMove()
      }
      setState((prev) => ({
        ...prev,
        lease: nextLease,
        holdingControl: nowHolding,
        pendingControlAction: nowHolding && prev.pendingControlAction === 'release'
          ? null
          : (prev.pendingControlAction && (nowHolding || nextLease.status === 'free' ? null : prev.pendingControlAction)),
      }))
    }

    const markLocalDisconnected = () => {
      connectedRef.current = false
      holdingRef.current = false
      leaseRef.current = EMPTY_LEASE
      clearPendingPointerMove()
    }

    const leaveJoinedSession = () => {
      const join = joinRef.current
      if (!join) {
        return
      }
      joinRef.current = null
      if (joinedSessionId === `${join.session.id}:${join.viewerId}`) {
        joinedSessionId = null
        void api.leaveComputerDesktopViewer(computerId, join.session.id, join.viewerId).catch(() => undefined)
      }
    }

    const stopSocket = () => {
      const socket = localSocket ?? wsRef.current
      localSocket = null
      if (wsRef.current === socket) {
        wsRef.current = null
      }
      if (!socket) {
        return
      }
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        socket.close()
      } catch {
        // Socket may already be closing.
      }
    }

    const applyJoin = (join: ComputerDesktopSessionJoinResponse) => {
      const previousJoin = joinRef.current
      const sameViewerSession = Boolean(
        previousJoin
        && previousJoin.session.id === join.session.id
        && previousJoin.viewerId === join.viewerId,
      )
      joinRef.current = join
      viewerIdRef.current = join.viewerId
      tokenRef.current = join.token
      joinedSessionId = `${join.session.id}:${join.viewerId}`
      if (!sameViewerSession) {
        seqRef.current = 0
        pingSamplesRef.current = new Map()
        totalFrames = 0
        statsTickFrames = 0
        statsTickBytes = 0
      }
      leaseRef.current = EMPTY_LEASE
      holdingRef.current = false
      activeDisplayIdRef.current = null
      clearPendingPointerMove()
      setState((prev) => ({
        ...prev,
        session: join.session,
        viewerId: join.viewerId,
        error: null,
        errorCode: null,
        lease: EMPTY_LEASE,
        holdingControl: false,
        controlLost: null,
        leaseRejection: null,
        inputRejectionReason: null,
        pendingControlAction: null,
        sessionState: sameViewerSession ? prev.sessionState : null,
        stats: sameViewerSession ? prev.stats : { frames: 0, fps: 0, kbps: 0 },
      }))
    }

    const startConnectionTimers = (socket: WebSocket) => {
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer)
      if (pingTimer !== null) clearInterval(pingTimer)
      if (statsTimer !== null) clearInterval(statsTimer)

      heartbeatTimer = setInterval(() => {
        if (!isCurrent() || wsRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
          return
        }
        const heartbeat = buildLeaseHeartbeatMessage(leaseRef.current, viewerIdRef.current)
        if (heartbeat) {
          sendRawMessage(heartbeat)
        }
      }, 2_000)

      pingTimer = setInterval(() => {
        if (!isCurrent() || wsRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
          return
        }
        const pingId = `ping-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const samples = pingSamplesRef.current
        samples.set(pingId, Date.now())
        if (samples.size > 8) {
          const oldest = samples.keys().next().value
          if (oldest) samples.delete(oldest)
        }
        sendRawMessage({ type: 'desktop.ping', pingId })
      }, 3_000)

      statsTimer = setInterval(() => {
        if (!isCurrent()) return
        const fps = statsTickFrames
        const kbps = Math.round((statsTickBytes * 8) / 1000)
        const intervalSeconds = 1
        statsTickFrames = 0
        statsTickBytes = 0
        setState((prev) => ({
          ...prev,
          stats: {
            ...prev.stats,
            frames: totalFrames,
            fps: Math.round(fps / intervalSeconds),
            kbps,
          },
        }))
      }, 1_000)
    }

    const handleServerControlMessage = (socket: WebSocket, raw: string) => {
      const message = parseViewerServerMessage(raw)
      if (!message) {
        return
      }
      switch (message.type) {
        case 'desktop.session.state': {
          applyLease(message.lease)
          activeDisplayIdRef.current = message.activeDisplayId ?? null
          setState((prev) => ({
            ...prev,
            sessionState: message,
            activeDisplayId: message.activeDisplayId ?? null,
            error: message.error?.message ?? null,
            errorCode: message.error?.code ?? null,
          }))
          if (message.status === 'closed' || message.status === 'error') {
            const terminal = message.status === 'error'
              || Boolean(message.closeReason && TERMINAL_CLOSE_REASONS.has(message.closeReason))
              || isTerminalViewerErrorCode(message.error?.code)
            if (terminal) {
              terminalRef.current = true
            }
            setState((prev) => ({
              ...prev,
              phase: message.status === 'closed' ? 'closed' : 'error',
              error: message.error?.message ?? prev.error ?? message.closeReason ?? null,
            }))
            try {
              socket.close(1000, message.closeReason || 'session_closed')
            } catch {
              // Best effort.
            }
          }
          break
        }
        case 'desktop.lease.state': {
          applyLease(message.lease)
          break
        }
        case 'desktop.control.granted': {
          applyLease(message.lease)
          setState((prev) => ({
            ...prev,
            controlLost: null,
            leaseRejection: null,
            inputRejectionReason: null,
            pendingControlAction: null,
          }))
          break
        }
        case 'desktop.control.lost': {
          applyLease(applyControlLostToLease(message.surface, message.newHolder))
          setState((prev) => ({
            ...prev,
            controlLost: { reason: message.reason, newHolder: message.newHolder },
            leaseRejection: null,
            inputRejectionReason: null,
            pendingControlAction: null,
          }))
          break
        }
        case 'desktop.lease.rejected': {
          setState((prev) => ({
            ...prev,
            leaseRejection: { reason: message.reason, holder: message.holder },
            pendingControlAction: null,
          }))
          break
        }
        case 'desktop.input.rejected': {
          applyLease(EMPTY_LEASE)
          setState((prev) => ({
            ...prev,
            inputRejectionReason: message.reason,
            pendingControlAction: null,
          }))
          break
        }
        case 'desktop.display.rejected': {
          setState((prev) => ({
            ...prev,
            displayError: message.reason,
          }))
          break
        }
        case 'desktop.pong': {
          const startedAt = pingSamplesRef.current.get(message.pingId)
          if (startedAt !== undefined) {
            pingSamplesRef.current.delete(message.pingId)
            setState((prev) => ({ ...prev, latencyMs: Math.max(0, Date.now() - startedAt) }))
          }
          break
        }
        case 'desktop.error': {
          const terminal = isTerminalViewerErrorCode(message.code)
          if (terminal) {
            terminalRef.current = true
          }
          setState((prev) => ({
            ...prev,
            phase: 'error',
            error: message.message,
            errorCode: message.code,
          }))
          if (terminal) {
            try {
              socket.close(1000, message.code)
            } catch {
              // Best effort.
            }
          }
          break
        }
        default:
          break
      }
    }

    const handleBinaryFrame = (data: unknown) => {
      let bytes: Uint8Array | null = null
      if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data)
      } else if (data instanceof Uint8Array) {
        bytes = data
      } else {
        return
      }
      const decoded = decodeDesktopMediaFrame(bytes)
      if (!decoded) {
        return
      }
      const joined = joinRef.current
      if (joined && decoded.header.sessionId !== joined.session.id) {
        return
      }
      totalFrames += 1
      statsTickFrames += 1
      statsTickBytes += decoded.payload.byteLength
      setState((prev) => ({
        ...prev,
        stats: {
          ...prev.stats,
          width: decoded.header.width,
          height: decoded.header.height,
          codec: decoded.header.codec,
          lastFrameAt: Date.now(),
        },
      }))
      try {
        onFrameRef.current?.(decoded.header, decoded.payload)
      } catch {
        // Renderer errors are isolated from the connection loop.
      }
    }

    const scheduleReconnect = () => {
      if (!isCurrent() || manuallyClosedRef.current || terminalRef.current) {
        return
      }
      if (reconnectTimer !== null) {
        return
      }
      const delay = resolveReconnectDelay(reconnectAttempt)
      reconnectAttempt += 1
      setState((prev) => ({
        ...prev,
        phase: 'reconnecting',
        holdingControl: false,
        lease: EMPTY_LEASE,
        pendingControlAction: null,
      }))
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        void reconnectNow()
      }, delay)
    }

    const openViewerSocket = (join: ComputerDesktopSessionJoinResponse) => {
      if (!isCurrent()) {
        return
      }
      const wsUrl = buildViewerWebSocketUrl({
        wsUrl: join.wsUrl,
        sessionId: join.session.id,
        viewerId: join.viewerId,
        token: tokenRef.current ?? join.token,
      })
      if (!wsUrl) {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          error: '远程桌面 WebSocket 地址无效。',
          errorCode: 'invalid_ws_url',
        }))
        return
      }
      setState((prev) => ({ ...prev, phase: 'connecting' }))
      let socket: WebSocket
      try {
        socket = new WebSocket(wsUrl)
      } catch (error) {
        setState((prev) => ({
          ...prev,
          phase: 'error',
          error: readErrorMessage(error),
        }))
        return
      }
      socket.binaryType = 'arraybuffer'
      localSocket = socket
      wsRef.current = socket

      socket.onopen = () => {
        if (!isCurrent() || wsRef.current !== socket) {
          try { socket.close() } catch { /* ignore */ }
          return
        }
        connectedRef.current = true
        reconnectAttempt = 0
        const capabilities = capabilitiesRef.current ?? buildViewerCapabilities({
          webCodecsSupported: false,
          clientKind: clientKind ?? resolveViewerClientKind({ isDesktopNative: isDesktopNativeClient() }),
        })
        const currentToken = tokenRef.current ?? join.token
        sendRawMessage(createViewerHelloMessage({
          sessionId: join.session.id,
          viewerId: join.viewerId,
          token: currentToken,
          capabilities,
        }))
        setState((prev) => ({
          ...prev,
          phase: 'connected',
          error: null,
          errorCode: null,
        }))
        startConnectionTimers(socket)
      }

      socket.onmessage = (event) => {
        if (!isCurrent() || wsRef.current !== socket) {
          return
        }
        if (typeof event.data === 'string') {
          handleServerControlMessage(socket, event.data)
          return
        }
        handleBinaryFrame(event.data)
      }

      socket.onerror = () => {
        if (!isCurrent() || wsRef.current !== socket) {
          return
        }
        if (terminalRef.current) {
          return
        }
      }

      socket.onclose = () => {
        const wasActiveSocket = wsRef.current === socket
        if (wsRef.current === socket) {
          wsRef.current = null
        }
        if (localSocket === socket) {
          localSocket = null
        }
        if (!isCurrent() || !wasActiveSocket) {
          return
        }
        markLocalDisconnected()
        clearConnectionOnlyTimers()
        if (manuallyClosedRef.current) {
          return
        }
        if (terminalRef.current) {
          setState((prev) => ({
            ...prev,
            holdingControl: false,
            lease: EMPTY_LEASE,
            pendingControlAction: null,
          }))
          return
        }
        scheduleReconnect()
      }
    }

    const reconnectNow = async () => {
      if (!isCurrent() || manuallyClosedRef.current || terminalRef.current) {
        return
      }
      setState((prev) => ({ ...prev, phase: 'reconnecting' }))
      try {
        const join = joinRef.current
        let nextJoin: ComputerDesktopSessionJoinResponse
        if (join) {
          try {
            const tokenResponse = await api.rotateComputerDesktopViewerToken(
              computerId,
              join.session.id,
              join.viewerId,
            )
            if (!isCurrent()) return
            nextJoin = {
              ...join,
              token: tokenResponse.token,
              wsUrl: tokenResponse.wsUrl,
              expiresAt: tokenResponse.expiresAt,
            }
          } catch (refreshError) {
            if (!shouldRecreateSessionAfterRefreshFailure(refreshError)) {
              throw refreshError
            }
            const fresh = await api.createComputerDesktopSession(computerId, joinPayload)
            if (!isCurrent()) return
            nextJoin = fresh
          }
        } else {
          nextJoin = await api.createComputerDesktopSession(computerId, joinPayload)
          if (!isCurrent()) return
        }
        applyJoin(nextJoin)
        openViewerSocket(nextJoin)
      } catch (error) {
        if (!isCurrent()) {
          return
        }
        if (shouldStopReconnectingForError(error)) {
          terminalRef.current = true
          setState((prev) => ({
            ...prev,
            phase: 'error',
            error: readErrorMessage(error),
            errorCode: readErrorCode(error) ?? null,
            holdingControl: false,
            lease: EMPTY_LEASE,
            pendingControlAction: null,
          }))
          return
        }
        setState((prev) => ({
          ...prev,
          error: readErrorMessage(error),
          errorCode: readErrorCode(error) ?? null,
        }))
        scheduleReconnect()
      }
    }

    const start = async () => {
      setState({
        ...INITIAL_STATE,
        phase: 'joining',
      })
      try {
        const webCodecsSupported = await detectWebCodecsH264Support()
        if (!isCurrent()) {
          return
        }
        const resolvedClientKind = clientKind ?? resolveViewerClientKind({
          isDesktopNative: isDesktopNativeClient(),
          isTouchDevice: readTouchDevice(),
        })
        const capabilities = buildViewerCapabilities({
          webCodecsSupported,
          clientKind: resolvedClientKind,
        })
        capabilitiesRef.current = capabilities
        const selectedPreferredCodec = selectPreferredCodec({
          preferredCodec,
          webCodecsSupported,
        })
        joinPayload = {
          clientDeviceId: readClientDeviceId(),
          clientLabel: readClientLabel(),
          clientKind: resolvedClientKind,
          preferredCodec: selectedPreferredCodec,
        }
        const join = await api.createComputerDesktopSession(computerId, joinPayload)
        if (!isCurrent()) {
          void api.leaveComputerDesktopViewer(computerId, join.session.id, join.viewerId).catch(() => undefined)
          return
        }
        applyJoin(join)
        openViewerSocket(join)
      } catch (error) {
        if (!isCurrent()) {
          return
        }
        const status = readErrorStatus(error)
        const code = readErrorCode(error)
        const terminal = Boolean(
          (status && TERMINAL_JOIN_STATUSES.has(status))
          || isTerminalViewerErrorCode(code)
          || code === 'remote_desktop_disabled'
          || code === 'computer_gate_denied'
          || code === 'computer_not_found'
          || code === 'computer_desktop_not_implemented',
        )
        if (terminal) {
          terminalRef.current = true
        }
        setState((prev) => ({
          ...prev,
          phase: 'error',
          error: readErrorMessage(error),
          errorCode: code ?? null,
          holdingControl: false,
          lease: EMPTY_LEASE,
        }))
      }
    }

    disconnectRef.current = () => {
      manuallyClosedRef.current = true
      terminalRef.current = true
      clearConnectionTimers()
      clearPendingPointerMove()
      if (localSocket && localSocket.readyState === WebSocket.OPEN && holdingRef.current) {
        try {
          localSocket.send(JSON.stringify(buildLeaseRequestMessage('release')))
        } catch {
          // Best effort.
        }
      }
      stopSocket()
      markLocalDisconnected()
      leaveJoinedSession()
      activeDisplayIdRef.current = null
      setState((prev) => ({
        ...prev,
        phase: 'closed',
        holdingControl: false,
        lease: EMPTY_LEASE,
        activeDisplayId: null,
        pendingControlAction: null,
        controlLost: null,
      }))
    }

    void start()

    return () => {
      disposed = true
      clearConnectionTimers()
      clearPendingPointerMove()
      if (localSocket && localSocket.readyState === WebSocket.OPEN && holdingRef.current) {
        try {
          localSocket.send(JSON.stringify(buildLeaseRequestMessage('release')))
        } catch {
          // Best effort.
        }
      }
      stopSocket()
      connectedRef.current = false
      holdingRef.current = false
      leaseRef.current = EMPTY_LEASE
      disconnectRef.current = null
      const join = joinRef.current
      joinRef.current = null
      if (join && joinedSessionId === `${join.session.id}:${join.viewerId}`) {
        joinedSessionId = null
        void api.leaveComputerDesktopViewer(computerId, join.session.id, join.viewerId).catch(() => undefined)
      }
    }
  }, [
    computerId,
    enabled,
    preferredCodec,
    clientKind,
    connectionKey,
    clearPendingPointerMove,
    sendRawMessage,
  ])

  return {
    ...state,
    acquireControl,
    takeoverControl,
    releaseControl,
    selectDisplay,
    sendInput,
    disconnect,
  }
}
