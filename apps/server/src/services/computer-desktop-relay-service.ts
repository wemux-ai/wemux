// [INPUT]: Viewer/host desktop WebSocket frames plus session, lease, and executor events.
// [OUTPUT]: Viewer <-> host tunnel binding, codec negotiation/configuration, backpressured media fanout, control messages, and disconnect cleanup.
// [POS]: In-memory relay orchestration for Computer remote desktop WebSockets (P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerHostCapabilities,
  ControlPlaneToHostMessage,
  DesktopCodec,
  DesktopSessionConfig,
  DesktopViewerCapabilities,
  LeaseStateDto,
  ViewerServerMessage,
} from '@shared/types'
import {
  COMPUTER_DESKTOP_PROTOCOL_VERSION,
  decodeDesktopMediaFrame,
} from '@shared/types'
import type {
  ComputerControlLeaseEvent,
  ComputerControlLeaseService,
} from './computer-control-lease-service'
import {
  computerDesktopSessionService,
  type ComputerDesktopSessionEvent,
  type ComputerDesktopSessionService,
  type DesktopSessionDetails,
} from './computer-desktop-session-service'
import { computerControlLeaseService } from './computer-control-lease-service'
import { computerRegistryService } from './computer-registry-service'
import type { ComputerActorContext } from './computer-registry-support'

export const COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED = 4401
export const COMPUTER_DESKTOP_CLOSE_FORBIDDEN = 4403
export const COMPUTER_DESKTOP_CLOSE_NOT_FOUND = 4404
export const COMPUTER_DESKTOP_CLOSE_CONFLICT = 4409
export const COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR = 4410
export const COMPUTER_DESKTOP_CLOSE_NORMAL = 1000
export const DEFAULT_DESKTOP_RELAY_MAX_BUFFERED_BYTES = 512 * 1024
export const DEFAULT_DESKTOP_HOST_HEARTBEAT_INTERVAL_MS = 15_000

export type ComputerDesktopRelaySocket = {
  readyState?: number
  OPEN?: number
  bufferedAmount?: number
  send: (data: string | Uint8Array) => void
  close: (code?: number, reason?: string) => void
}

export type ComputerDesktopRelayServiceDependencies = {
  sessionService: ComputerDesktopSessionService
  leaseService: ComputerControlLeaseService
  now?: () => string
  generateId?: () => string
  maxBufferedBytes?: number
  hostHeartbeatIntervalMs?: number
}

type ViewerConnection = {
  connectionId: string
  sessionId: string
  viewerId: string
  computerId: string
  ownerUserId: string
  clientLabel?: string
  socket: ComputerDesktopRelaySocket
  helloReceived: boolean
  capabilities?: DesktopViewerCapabilities
  awaitingKeyframe: boolean
  droppedFrames: number
  lastPongAt?: string
  context?: ComputerActorContext
}

type HostConnection = {
  connectionId: string
  sessionId: string
  computerId: string
  socket: ComputerDesktopRelaySocket
  state: 'pending' | 'active'
  helloReceived: boolean
  capabilities?: ComputerHostCapabilities
  helloConfigured: boolean
  configuredCodec?: DesktopCodec
  lastStatus?: {
    status: 'capturing' | 'stopped' | 'error'
    permissions?: unknown
    displays?: unknown
    activeDisplayId?: string
    error?: { code: string; message: string }
  }
  lastPongAt?: string
  pingTimer?: ReturnType<typeof setInterval>
  context?: ComputerActorContext
}

type IncomingData =
  | { kind: 'text'; text: string }
  | { kind: 'binary'; bytes: Uint8Array }
  | { kind: 'invalid' }

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

const isNonEmptyString = (value: unknown, maxLength = 256): value is string => (
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength
)

const isSocketOpen = (socket: ComputerDesktopRelaySocket | undefined) => {
  if (!socket) {
    return false
  }
  if (socket.readyState === undefined) {
    return true
  }
  if (socket.OPEN !== undefined && socket.readyState === socket.OPEN) {
    return true
  }
  return socket.readyState === 1
}

const closeSocket = (socket: ComputerDesktopRelaySocket | undefined, code: number, reason: string) => {
  if (!socket) {
    return
  }
  try {
    socket.close(code, reason)
  } catch {
    try {
      socket.close()
    } catch {
      // Ignore already closed sockets.
    }
  }
}

const sendJson = (socket: ComputerDesktopRelaySocket | undefined, message: ViewerServerMessage | ControlPlaneToHostMessage | Record<string, unknown>) => {
  if (!isSocketOpen(socket)) {
    return false
  }
  try {
    socket!.send(JSON.stringify(message))
    return true
  } catch (error) {
    console.warn('[computer-desktop-relay] failed to send message', {
      type: isRecord(message) ? message.type : undefined,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

const normalizeIncomingData = async (data: unknown): Promise<IncomingData> => {
  if (typeof data === 'string') {
    return { kind: 'text', text: data }
  }
  if (data instanceof Uint8Array) {
    return { kind: 'binary', bytes: data }
  }
  if (data instanceof ArrayBuffer) {
    return { kind: 'binary', bytes: new Uint8Array(data) }
  }
  if (ArrayBuffer.isView(data)) {
    return {
      kind: 'binary',
      bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    }
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return { kind: 'binary', bytes: new Uint8Array(await data.arrayBuffer()) }
  }
  return { kind: 'invalid' }
}

const parseJsonRecord = (text: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(text) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

const isValidViewerCapabilities = (value: unknown): value is DesktopViewerCapabilities => {
  if (!isRecord(value)) {
    return false
  }
  if (
    !Array.isArray(value.codecs)
    || value.codecs.length === 0
    || value.codecs.some((codec) => codec !== 'h264' && codec !== 'jpeg')
    || (value.decode !== 'webcodecs' && value.decode !== 'jpeg')
    || typeof value.maxWidth !== 'number'
    || !Number.isFinite(value.maxWidth)
    || value.maxWidth <= 0
    || value.maxWidth > 16_384
    || typeof value.maxHeight !== 'number'
    || !Number.isFinite(value.maxHeight)
    || value.maxHeight <= 0
    || value.maxHeight > 16_384
    || (value.clientKind !== 'web' && value.clientKind !== 'desktop' && value.clientKind !== 'mobile')
  ) {
    return false
  }
  return true
}

const isValidHostCapabilities = (value: unknown): value is ComputerHostCapabilities => {
  if (!isRecord(value)) {
    return false
  }
  if (
    typeof value.protocolVersion !== 'string'
    || !isRecord(value.os)
    || typeof value.os.family !== 'string'
    || !isRecord(value.screen)
    || typeof value.screen.available !== 'boolean'
    || !Array.isArray(value.screen.encoders)
    || !Array.isArray(value.screen.displays)
    || !isRecord(value.input)
    || !Array.isArray(value.input.methods)
    || typeof value.hostVersion !== 'string'
  ) {
    return false
  }
  return true
}

export const negotiateDesktopCodec = (params: {
  preferredCodec?: DesktopCodec
  viewerCapabilities: DesktopViewerCapabilities[]
  hostCapabilities?: ComputerHostCapabilities
}): DesktopCodec => {
  const hostEncoders = params.hostCapabilities?.screen.encoders
  const hostSupports = (codec: DesktopCodec) => (
    !hostEncoders || hostEncoders.length === 0 || hostEncoders.includes(codec)
  )
  const viewers = params.viewerCapabilities
  const preferred = params.preferredCodec ?? 'h264'
  if (viewers.length === 0) {
    if (hostSupports(preferred)) {
      return preferred
    }
    return hostSupports('h264') ? 'h264' : 'jpeg'
  }

  const allSupportH264 = viewers.every((viewer) => (
    viewer.decode === 'webcodecs' && viewer.codecs.includes('h264')
  ))
  const allSupportJpeg = viewers.every((viewer) => (
    viewer.codecs.includes('jpeg') || viewer.decode === 'jpeg'
  ))
  if (preferred === 'jpeg') {
    if (hostSupports('jpeg') && allSupportJpeg) {
      return 'jpeg'
    }
    if (hostSupports('h264') && allSupportH264) {
      return 'h264'
    }
    return 'jpeg'
  }
  if (allSupportH264 && hostSupports('h264')) {
    return 'h264'
  }
  if (allSupportJpeg && hostSupports('jpeg')) {
    return 'jpeg'
  }
  if (hostSupports('jpeg')) {
    return 'jpeg'
  }
  if (hostSupports('h264') && allSupportH264) {
    return 'h264'
  }
  return 'jpeg'
}

const toLeaseRejectionReason = (reason: string) => {
  if (
    reason === 'control_busy'
    || reason === 'control_lost'
    || reason === 'not_controller'
    || reason === 'lease_expired'
    || reason === 'human_has_priority'
  ) {
    return reason
  }
  return 'not_controller' as const
}

const hostHelloFailureReasonToCloseCode = (reason: string) => {
  if (reason === 'invalid_token') return COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
  if (reason === 'session_not_found') return COMPUTER_DESKTOP_CLOSE_NOT_FOUND
  if (reason === 'executor_mismatch') return COMPUTER_DESKTOP_CLOSE_FORBIDDEN
  if (reason === 'protocol_mismatch') return COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR
  if (reason === 'tunnel_conflict') return COMPUTER_DESKTOP_CLOSE_CONFLICT
  if (reason === 'session_closed') return COMPUTER_DESKTOP_CLOSE_NORMAL
  return COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR
}

const viewerAuthFailureToCloseCode = (reason: string) => {
  if (reason === 'session_closed') return COMPUTER_DESKTOP_CLOSE_NORMAL
  if (reason === 'session_not_found' || reason === 'viewer_not_found') return COMPUTER_DESKTOP_CLOSE_NOT_FOUND
  return COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
}

export const createComputerDesktopRelayService = (
  deps: ComputerDesktopRelayServiceDependencies,
) => {
  const { sessionService, leaseService } = deps
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => crypto.randomUUID())
  const maxBufferedBytes = deps.maxBufferedBytes ?? DEFAULT_DESKTOP_RELAY_MAX_BUFFERED_BYTES
  const hostHeartbeatIntervalMs = deps.hostHeartbeatIntervalMs ?? DEFAULT_DESKTOP_HOST_HEARTBEAT_INTERVAL_MS

  const viewerConnections = new Map<string, ViewerConnection>()
  const viewerConnectionIdBySessionViewer = new Map<string, Map<string, string>>()
  const hostConnectionsById = new Map<string, HostConnection>()
  const activeHostConnectionBySession = new Map<string, HostConnection>()
  let unsubscribeLease: (() => void) | null = null
  let unsubscribeSession: (() => void) | null = null

  const getViewerConnectionIds = (sessionId: string) => {
    const map = viewerConnectionIdBySessionViewer.get(sessionId)
    return map ? [...map.values()] : []
  }

  const getViewerConnectionsForSession = (sessionId: string) => {
    const connections: ViewerConnection[] = []
    for (const connectionId of getViewerConnectionIds(sessionId)) {
      const connection = viewerConnections.get(connectionId)
      if (connection) {
        connections.push(connection)
      }
    }
    return connections
  }

  const findViewerConnection = (
    sessionId: string,
    viewerId: string,
    connectionId?: string,
  ): ViewerConnection | null => {
    if (connectionId) {
      const connection = viewerConnections.get(connectionId)
      if (connection && connection.sessionId === sessionId && connection.viewerId === viewerId) {
        return connection
      }
      return null
    }
    const currentId = viewerConnectionIdBySessionViewer.get(sessionId)?.get(viewerId)
    if (!currentId) {
      return null
    }
    const connection = viewerConnections.get(currentId)
    return connection && connection.sessionId === sessionId && connection.viewerId === viewerId
      ? connection
      : null
  }

  const removeViewerConnectionFromMaps = (connection: ViewerConnection) => {
    viewerConnections.delete(connection.connectionId)
    const sessionMap = viewerConnectionIdBySessionViewer.get(connection.sessionId)
    if (sessionMap?.get(connection.viewerId) === connection.connectionId) {
      sessionMap.delete(connection.viewerId)
      if (sessionMap.size === 0) {
        viewerConnectionIdBySessionViewer.delete(connection.sessionId)
      }
    }
  }

  const clearHostPingTimer = (connection: HostConnection) => {
    if (connection.pingTimer) {
      clearInterval(connection.pingTimer)
      connection.pingTimer = undefined
    }
  }

  const removeHostConnectionFromMaps = (connection: HostConnection) => {
    clearHostPingTimer(connection)
    if (hostConnectionsById.get(connection.connectionId) === connection) {
      hostConnectionsById.delete(connection.connectionId)
    }
    if (activeHostConnectionBySession.get(connection.sessionId) === connection) {
      activeHostConnectionBySession.delete(connection.sessionId)
    }
  }

  const resolveSessionIdForComputer = (computerId: string) => {
    for (const [sessionId, connection] of activeHostConnectionBySession.entries()) {
      if (connection.computerId === computerId) {
        return sessionId
      }
    }
    for (const connection of viewerConnections.values()) {
      if (connection.computerId === computerId) {
        return connection.sessionId
      }
    }
    return undefined
  }

  const buildSessionStateMessage = async (
    sessionId: string,
    options: { error?: { code: string; message: string } } = {},
  ): Promise<ViewerServerMessage | null> => {
    const details = await sessionService.getSessionDetails(sessionId)
    if (!details) {
      return null
    }
    const { session, computer, viewers } = details
    const hostConnection = activeHostConnectionBySession.get(sessionId)
    const lease = await leaseService.getLeaseState({
      computerId: session.computerId,
      at: now(),
    })
    const activeViewers = viewers.filter((viewer) => (
      viewer.status === 'connecting' || viewer.status === 'connected'
    ))
    const hostCapabilities = hostConnection?.capabilities ?? computer?.hostCapabilities
    const activeDisplayId = hostConnection?.lastStatus?.activeDisplayId
    return {
      type: 'desktop.session.state',
      sessionId: session.id,
      computer: {
        id: computer?.id ?? session.computerId,
        name: computer?.name ?? session.computerId,
        platform: computer?.platform ?? 'unknown',
      },
      status: session.status,
      ...(session.codec !== 'negotiating' ? { codec: session.codec } : {}),
      viewers: activeViewers.map((viewer) => ({
        viewerId: viewer.id,
        clientKind: viewer.clientKind ?? 'web',
        ...(viewer.clientLabel ? { label: viewer.clientLabel } : {}),
      })),
      lease,
      ...(hostCapabilities ? { hostCapabilities } : {}),
      ...(activeDisplayId ? { activeDisplayId } : {}),
      ...(session.closeReason ? { closeReason: session.closeReason } : {}),
      ...(options.error ? { error: options.error } : {}),
    }
  }

  const broadcastSessionState = async (
    sessionId: string,
    options: { error?: { code: string; message: string } } = {},
  ) => {
    const message = await buildSessionStateMessage(sessionId, options)
    if (!message) {
      return
    }
    for (const connection of getViewerConnectionsForSession(sessionId)) {
      if (!connection.helloReceived) {
        continue
      }
      sendJson(connection.socket, message)
    }
  }

  const collectConnectedViewerCapabilities = (sessionId: string) => {
    const capabilities: DesktopViewerCapabilities[] = []
    for (const connection of getViewerConnectionsForSession(sessionId)) {
      if (connection.helloReceived && connection.capabilities) {
        capabilities.push(connection.capabilities)
      }
    }
    return capabilities
  }

  const resolveCodecForSession = async (
    sessionId: string,
    details: DesktopSessionDetails,
    hostCapabilities?: ComputerHostCapabilities,
  ) => {
    const preferredCodec = sessionService.getSessionPreferredCodec(sessionId)
      ?? (details.session.config.codec === 'jpeg' ? 'jpeg' : 'h264')
    return negotiateDesktopCodec({
      preferredCodec,
      viewerCapabilities: collectConnectedViewerCapabilities(sessionId),
      hostCapabilities: hostCapabilities ?? activeHostConnectionBySession.get(sessionId)?.capabilities ?? details.computer?.hostCapabilities,
    })
  }

  const sendHostConfigure = (
    connection: HostConnection,
    sessionId: string,
    config: DesktopSessionConfig,
    reason: 'initial' | 'viewer_join' | 'viewer_leave' | 'codec_change' | 'network',
  ) => {
    sendJson(connection.socket, {
      type: 'desktop.host.configure',
      sessionId,
      config,
      reason,
    } satisfies ControlPlaneToHostMessage)
  }

  const renegotiateSessionCodec = async (
    sessionId: string,
    reasonWhenUnchanged: 'viewer_join' | 'viewer_leave',
    hostCapabilities?: ComputerHostCapabilities,
  ) => {
    const details = await sessionService.getSessionDetails(sessionId)
    if (!details || details.session.closedAt) {
      return null
    }
    const hostConnection = activeHostConnectionBySession.get(sessionId)
    const previousCodec = details.session.codec
    const negotiatedCodec = await resolveCodecForSession(
      sessionId,
      details,
      hostCapabilities ?? hostConnection?.capabilities ?? details.computer?.hostCapabilities,
    )
    let nextSession = details.session
    if (nextSession.codec !== negotiatedCodec || nextSession.config.codec !== negotiatedCodec) {
      nextSession = await sessionService.updateSessionConfig({
        sessionId,
        codec: negotiatedCodec,
        config: { ...nextSession.config, codec: negotiatedCodec },
        at: now(),
      }) ?? nextSession
    }
    if (hostConnection && hostConnection.helloReceived && isSocketOpen(hostConnection.socket)) {
      sendHostConfigure(
        hostConnection,
        sessionId,
        { ...nextSession.config, codec: negotiatedCodec },
        previousCodec !== 'negotiating' && previousCodec !== negotiatedCodec
          ? 'codec_change'
          : reasonWhenUnchanged,
      )
      hostConnection.helloConfigured = true
      hostConnection.configuredCodec = negotiatedCodec
    }
    return nextSession
  }

  const sendHostLeaseState = async (connection: HostConnection, sessionId: string, computerId: string) => {
    const lease = await leaseService.getLeaseState({ computerId, at: now() })
    sendJson(connection.socket, {
      type: 'desktop.host.lease',
      sessionId,
      surface: 'pointer',
      lease,
    } satisfies ControlPlaneToHostMessage)
  }

  const startHostPingTimer = (connection: HostConnection) => {
    clearHostPingTimer(connection)
    if (hostHeartbeatIntervalMs <= 0) {
      return
    }
    connection.pingTimer = setInterval(() => {
      if (connection.state !== 'active' || !connection.helloReceived || !isSocketOpen(connection.socket)) {
        return
      }
      const pingId = generateId()
      sendJson(connection.socket, {
        type: 'desktop.host.ping',
        pingId,
      } satisfies ControlPlaneToHostMessage)
    }, hostHeartbeatIntervalMs)
    connection.pingTimer.unref?.()
  }

  const sendHostMessage = (sessionId: string, message: ControlPlaneToHostMessage) => {
    const connection = activeHostConnectionBySession.get(sessionId)
    if (!connection || !connection.helloReceived) {
      return false
    }
    return sendJson(connection.socket, message)
  }

  const sendHostInputRejection = async (
    connection: HostConnection,
    reason: string,
  ) => {
    await leaseService.recordHostInputRejected({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      reason,
      context: connection.context,
      at: now(),
    })
    await sendHostLeaseState(connection, connection.sessionId, connection.computerId)
  }

  const handleLeaseEvent = async (event: ComputerControlLeaseEvent) => {
    if (event.type === 'lease_state') {
      const sessionId = event.sessionId ?? resolveSessionIdForComputer(event.computerId)
      if (!sessionId) {
        return
      }
      const viewerMessage = {
        type: 'desktop.lease.state',
        surface: event.surface,
        lease: event.lease,
      } satisfies ViewerServerMessage
      for (const connection of getViewerConnectionsForSession(sessionId)) {
        if (connection.helloReceived) {
          sendJson(connection.socket, viewerMessage)
        }
      }
      const hostConnection = activeHostConnectionBySession.get(sessionId)
      if (hostConnection?.helloReceived) {
        sendJson(hostConnection.socket, {
          type: 'desktop.host.lease',
          sessionId,
          surface: event.surface,
          lease: event.lease,
        } satisfies ControlPlaneToHostMessage)
      }
      return
    }

    const sessionId = event.sessionId ?? resolveSessionIdForComputer(event.computerId)
    if (sessionId && event.holderConnectionId) {
      const viewerConnection = findViewerConnection(sessionId, event.holderConnectionId)
      if (viewerConnection?.helloReceived) {
        sendJson(viewerConnection.socket, {
          type: 'desktop.control.lost',
          surface: event.surface,
          reason: event.reason,
          ...(event.newHolder ? { newHolder: event.newHolder } : {}),
        } satisfies ViewerServerMessage)
      }
    }
    const hostConnection = sessionId ? activeHostConnectionBySession.get(sessionId) : undefined
    if (hostConnection?.helloReceived) {
      sendJson(hostConnection.socket, {
        type: 'desktop.host.control_lost',
        sessionId: hostConnection.sessionId,
        surface: event.surface,
        leaseId: event.leaseId,
        epoch: event.epoch,
        reason: event.reason,
      } satisfies ControlPlaneToHostMessage)
    }
  }

  const cleanupSessionConnections = (
    sessionId: string,
    options: { closeCode: number; closeReason: string },
  ) => {
    for (const connection of getViewerConnectionsForSession(sessionId)) {
      removeViewerConnectionFromMaps(connection)
      closeSocket(connection.socket, options.closeCode, options.closeReason)
    }
    const hostConnection = activeHostConnectionBySession.get(sessionId)
    if (hostConnection) {
      removeHostConnectionFromMaps(hostConnection)
      closeSocket(hostConnection.socket, options.closeCode, options.closeReason)
    }
    for (const [connectionId, connection] of [...hostConnectionsById.entries()]) {
      if (connection.sessionId === sessionId) {
        hostConnectionsById.delete(connectionId)
        closeSocket(connection.socket, options.closeCode, options.closeReason)
      }
    }
  }

  const handleSessionEvent = async (event: ComputerDesktopSessionEvent) => {
    if (event.type === 'session_closed') {
      const sessionId = event.session.id
      await leaseService.handleSessionClosed({
        computerId: event.computerId,
        sessionId,
        reason: event.reason,
        at: event.at,
      })
      await broadcastSessionState(sessionId)
      const closeCode = event.reason === 'computer_revoked' || event.reason === 'computer_rejected'
        ? COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
        : COMPUTER_DESKTOP_CLOSE_NORMAL
      cleanupSessionConnections(sessionId, {
        closeCode,
        closeReason: `session closed: ${event.reason}`,
      })
      return
    }

    if (event.type === 'viewer_removed') {
      const sessionId = event.session.id
      const connection = findViewerConnection(sessionId, event.viewer.id)
      if (connection) {
        removeViewerConnectionFromMaps(connection)
        closeSocket(
          connection.socket,
          event.mode === 'revoke' ? COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED : COMPUTER_DESKTOP_CLOSE_NORMAL,
          event.mode === 'revoke' ? 'viewer revoked' : 'viewer left',
        )
      }
      await leaseService.handleViewerDisconnected({
        computerId: event.session.computerId,
        sessionId,
        viewerId: event.viewer.id,
        reason: event.mode === 'revoke' ? 'viewer_revoked' : 'viewer_left',
        at: event.at,
      })
      await renegotiateSessionCodec(sessionId, 'viewer_leave')
      await broadcastSessionState(sessionId)
    }
  }

  const detachViewerConnection = async (
    connection: ViewerConnection,
    options: {
      closeCode?: number
      closeReason?: string
      closeSocket?: boolean
      releaseLease: boolean
      markSessionDisconnected: boolean
    },
  ) => {
    removeViewerConnectionFromMaps(connection)
    if (options.closeSocket) {
      closeSocket(connection.socket, options.closeCode ?? COMPUTER_DESKTOP_CLOSE_NORMAL, options.closeReason ?? 'viewer disconnected')
    }
    if (options.releaseLease) {
      await leaseService.handleViewerDisconnected({
        computerId: connection.computerId,
        sessionId: connection.sessionId,
        viewerId: connection.viewerId,
        reason: 'disconnected',
        context: connection.context,
        at: now(),
      })
    }
    if (options.markSessionDisconnected) {
      await sessionService.markViewerDisconnected({
        sessionId: connection.sessionId,
        viewerId: connection.viewerId,
        connectionId: connection.connectionId,
        at: now(),
      })
    }
  }

  const handleViewerHello = async (connection: ViewerConnection, frame: Record<string, unknown>) => {
    const fail = (
      code: Extract<ViewerServerMessage, { type: 'desktop.error' }>['code'],
      message: string,
      closeCode: number,
    ) => {
      sendJson(connection.socket, {
        type: 'desktop.error',
        code,
        message,
      } satisfies ViewerServerMessage)
      closeSocket(connection.socket, closeCode, message)
    }

    if (
      frame.sessionId !== connection.sessionId
      || frame.viewerId !== connection.viewerId
      || !isNonEmptyString(frame.token, 4096)
    ) {
      fail('protocol_mismatch', 'Viewer hello does not match connection.', COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
      return
    }
    if (frame.protocolVersion !== COMPUTER_DESKTOP_PROTOCOL_VERSION) {
      fail('protocol_mismatch', 'Unsupported desktop protocol version.', COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
      return
    }
    if (!isValidViewerCapabilities(frame.capabilities)) {
      fail('protocol_mismatch', 'Invalid viewer capabilities.', COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR)
      return
    }
    const auth = await sessionService.validateViewerConnection({
      sessionId: connection.sessionId,
      viewerId: connection.viewerId,
      token: frame.token,
      at: now(),
    })
    if (!auth.ok) {
      fail(
        auth.reason === 'session_closed' ? 'session_closed' : 'unauthorized',
        auth.message,
        viewerAuthFailureToCloseCode(auth.reason),
      )
      return
    }

    connection.capabilities = frame.capabilities
    connection.helloReceived = true
    const at = now()
    await sessionService.markViewerConnected({
      sessionId: connection.sessionId,
      viewerId: connection.viewerId,
      connectionId: connection.connectionId,
      capabilities: frame.capabilities,
      at,
    })

    const details = await sessionService.getSessionDetails(connection.sessionId)
    if (!details) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_NOT_FOUND, 'session not found')
      return
    }
    const previousCodecState = details.session.codec
    const hostConnection = activeHostConnectionBySession.get(connection.sessionId)
    const negotiatedCodec = await resolveCodecForSession(
      connection.sessionId,
      details,
      hostConnection?.capabilities ?? details.computer?.hostCapabilities,
    )
    let nextSession = details.session
    if (nextSession.codec !== negotiatedCodec || nextSession.config.codec !== negotiatedCodec) {
      nextSession = await sessionService.updateSessionConfig({
        sessionId: connection.sessionId,
        codec: negotiatedCodec,
        config: { ...nextSession.config, codec: negotiatedCodec },
        at,
      }) ?? nextSession
    }
    if (hostConnection && hostConnection.helloReceived && isSocketOpen(hostConnection.socket)) {
      const reason = previousCodecState !== 'negotiating' && previousCodecState !== negotiatedCodec
        ? 'codec_change'
        : 'viewer_join'
      sendHostConfigure(
        hostConnection,
        connection.sessionId,
        { ...nextSession.config, codec: negotiatedCodec },
        reason,
      )
      hostConnection.helloConfigured = true
      hostConnection.configuredCodec = negotiatedCodec
    }
    await broadcastSessionState(connection.sessionId)
  }

  const handleViewerLeaseAcquire = async (connection: ViewerConnection) => {
    const result = await leaseService.acquire({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      surface: 'pointer',
      requester: {
        kind: 'human',
        userId: connection.ownerUserId,
        connectionId: connection.viewerId,
        label: connection.clientLabel,
      },
      context: connection.context,
      at: now(),
    })
    if (result.ok) {
      sendJson(connection.socket, {
        type: 'desktop.control.granted',
        surface: 'pointer',
        lease: result.state,
      } satisfies ViewerServerMessage)
      return
    }
    if (
      result.reason === 'control_busy'
      || result.reason === 'control_lost'
      || result.reason === 'not_controller'
      || result.reason === 'lease_expired'
      || result.reason === 'human_has_priority'
    ) {
      sendJson(connection.socket, {
        type: 'desktop.lease.rejected',
        reason: result.reason,
        ...(result.holder ? { holder: result.holder } : {}),
      } satisfies ViewerServerMessage)
      return
    }
    sendJson(connection.socket, {
      type: 'desktop.error',
      code: result.reason === 'computer_not_found' ? 'computer_offline' : 'protocol_mismatch',
      message: result.reason,
    } satisfies ViewerServerMessage)
  }

  const handleViewerLeaseTakeover = async (connection: ViewerConnection) => {
    const result = await leaseService.takeover({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      surface: 'pointer',
      requester: {
        kind: 'human',
        userId: connection.ownerUserId,
        connectionId: connection.viewerId,
        label: connection.clientLabel,
      },
      context: connection.context,
      at: now(),
    })
    if (result.ok) {
      sendJson(connection.socket, {
        type: 'desktop.control.granted',
        surface: 'pointer',
        lease: result.state,
      } satisfies ViewerServerMessage)
      return
    }
    if (
      result.reason === 'control_busy'
      || result.reason === 'control_lost'
      || result.reason === 'not_controller'
      || result.reason === 'lease_expired'
      || result.reason === 'human_has_priority'
    ) {
      sendJson(connection.socket, {
        type: 'desktop.lease.rejected',
        reason: result.reason,
        ...(result.holder ? { holder: result.holder } : {}),
      } satisfies ViewerServerMessage)
      return
    }
    sendJson(connection.socket, {
      type: 'desktop.error',
      code: result.reason === 'computer_not_found' ? 'computer_offline' : 'protocol_mismatch',
      message: result.reason,
    } satisfies ViewerServerMessage)
  }

  const handleViewerLeaseRelease = async (connection: ViewerConnection) => {
    const result = await leaseService.release({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      surface: 'pointer',
      leaseId: undefined,
      holderKind: 'human',
      holderUserId: connection.ownerUserId,
      holderConnectionId: connection.viewerId,
      context: connection.context,
      at: now(),
    })
    if (result.ok) {
      return
    }
    sendJson(connection.socket, {
      type: 'desktop.lease.rejected',
      reason: toLeaseRejectionReason(result.reason),
    } satisfies ViewerServerMessage)
  }

  const handleViewerLeaseHeartbeat = async (
    connection: ViewerConnection,
    frame: Record<string, unknown>,
  ) => {
    if (!isNonEmptyString(frame.leaseId, 256) || typeof frame.epoch !== 'number' || !Number.isInteger(frame.epoch)) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid lease heartbeat')
      return
    }
    const result = await leaseService.heartbeat({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      surface: 'pointer',
      leaseId: frame.leaseId,
      epoch: frame.epoch,
      holderKind: 'human',
      holderUserId: connection.ownerUserId,
      holderConnectionId: connection.viewerId,
      at: now(),
    })
    if (!result.ok) {
      sendJson(connection.socket, {
        type: 'desktop.lease.rejected',
        reason: toLeaseRejectionReason(result.reason),
      } satisfies ViewerServerMessage)
      return
    }
    await sessionService.markViewerHeartbeat({
      sessionId: connection.sessionId,
      viewerId: connection.viewerId,
      at: now(),
    })
  }

  const handleViewerInput = async (
    connection: ViewerConnection,
    frame: Record<string, unknown>,
  ) => {
    if (
      frame.surface !== 'pointer'
      || !isNonEmptyString(frame.leaseId, 256)
      || typeof frame.epoch !== 'number'
      || !Number.isInteger(frame.epoch)
      || typeof frame.seq !== 'number'
      || !Number.isInteger(frame.seq)
      || !isRecord(frame.event)
    ) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid desktop input message')
      return
    }
    const seq = frame.seq
    const result = await leaseService.validateAndTranslateInput({
      computerId: connection.computerId,
      sessionId: connection.sessionId,
      viewerId: connection.viewerId,
      surface: frame.surface,
      leaseId: frame.leaseId,
      epoch: frame.epoch,
      seq,
      event: frame.event,
      context: connection.context,
      at: now(),
    })
    if (!result.ok) {
      sendJson(connection.socket, {
        type: 'desktop.input.rejected',
        seq,
        reason: result.protocolReason,
      } satisfies ViewerServerMessage)
      return
    }
    const hostConnection = activeHostConnectionBySession.get(connection.sessionId)
    if (!hostConnection || !hostConnection.helloReceived || !isSocketOpen(hostConnection.socket)) {
      sendJson(connection.socket, {
        type: 'desktop.error',
        code: 'host_unavailable',
        message: 'Host tunnel is not connected.',
      } satisfies ViewerServerMessage)
      return
    }
    sendJson(hostConnection.socket, {
      type: 'desktop.host.input',
      sessionId: connection.sessionId,
      surface: 'pointer',
      leaseId: frame.leaseId,
      epoch: frame.epoch,
      seq,
      event: result.event,
    } satisfies ControlPlaneToHostMessage)
  }

  const handleViewerDisplaySelect = async (
    connection: ViewerConnection,
    frame: Record<string, unknown>,
  ) => {
    if (!isNonEmptyString(frame.displayId, 128)) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid display selection')
      return
    }
    const displayId = frame.displayId.trim()
    const holdsControl = await leaseService.isViewerHoldingControl({
      computerId: connection.computerId,
      viewerId: connection.viewerId,
      at: now(),
    })
    if (!holdsControl) {
      sendJson(connection.socket, {
        type: 'desktop.display.rejected',
        displayId,
        reason: 'not_controller',
      } satisfies ViewerServerMessage)
      return
    }
    const hostConnection = activeHostConnectionBySession.get(connection.sessionId)
    if (!hostConnection || !hostConnection.helloReceived || !isSocketOpen(hostConnection.socket)) {
      sendJson(connection.socket, {
        type: 'desktop.display.rejected',
        displayId,
        reason: 'host_unavailable',
      } satisfies ViewerServerMessage)
      return
    }
    const displays = hostConnection.capabilities?.screen.displays ?? []
    if (displays.length > 0 && !displays.some((display) => display.id === displayId)) {
      sendJson(connection.socket, {
        type: 'desktop.display.rejected',
        displayId,
        reason: 'invalid_display',
      } satisfies ViewerServerMessage)
      return
    }
    sendJson(hostConnection.socket, {
      type: 'desktop.host.display.select',
      sessionId: connection.sessionId,
      displayId,
    } satisfies ControlPlaneToHostMessage)
  }

  const handleHostHello = async (connection: HostConnection, frame: Record<string, unknown>) => {
    type HostHelloAckReason = NonNullable<
      Extract<ControlPlaneToHostMessage, { type: 'desktop.host.hello.ack' }>['reason']
    >
    const ackBase = {
      type: 'desktop.host.hello.ack' as const,
      heartbeatIntervalMs: hostHeartbeatIntervalMs,
    }
    const sendAck = (
      accepted: boolean,
      reason?: HostHelloAckReason,
    ) => sendJson(connection.socket, {
      ...ackBase,
      accepted,
      ...(reason ? { reason } : {}),
      ...(accepted ? { connectionId: connection.connectionId } : {}),
    } satisfies ControlPlaneToHostMessage)
    const reject = async (reason: HostHelloAckReason) => {
      sendAck(false, reason)
      if (connection.state === 'pending') {
        removeHostConnectionFromMaps(connection)
      } else {
        removeHostConnectionFromMaps(connection)
      }
      closeSocket(connection.socket, hostHelloFailureReasonToCloseCode(reason), reason)
    }

    if (connection.state === 'active' && connection.helloReceived) {
      sendAck(true)
      return
    }

    const sessionIdMatch = frame.sessionId === connection.sessionId
    if (!sessionIdMatch) {
      await reject('session_not_found')
      return
    }
    const details = await sessionService.getSessionDetails(connection.sessionId)
    if (!details) {
      await reject('session_not_found')
      return
    }
    if (details.session.closedAt) {
      await reject('session_closed')
      return
    }
    if (!isNonEmptyString(frame.tunnelToken, 4096)) {
      await reject('invalid_token')
      return
    }
    if (!isNonEmptyString(frame.executorId, 256) || frame.executorId !== connection.computerId) {
      await reject('executor_mismatch')
      return
    }
    const auth = await sessionService.validateHostTunnelToken({
      sessionId: connection.sessionId,
      token: frame.tunnelToken,
      executorId: frame.executorId,
      at: now(),
    })
    if (!auth.ok) {
      await reject(auth.reason)
      return
    }
    if (frame.protocolVersion !== COMPUTER_DESKTOP_PROTOCOL_VERSION || !isValidHostCapabilities(frame.capabilities)) {
      await reject('protocol_mismatch')
      return
    }

    const existingActive = activeHostConnectionBySession.get(connection.sessionId)
    if (
      existingActive
      && existingActive.connectionId !== connection.connectionId
      && isSocketOpen(existingActive.socket)
    ) {
      await reject('tunnel_conflict')
      return
    }
    if (existingActive && existingActive.connectionId !== connection.connectionId) {
      removeHostConnectionFromMaps(existingActive)
    }

    connection.state = 'active'
    connection.helloReceived = true
    connection.capabilities = frame.capabilities
    connection.helloConfigured = false
    activeHostConnectionBySession.set(connection.sessionId, connection)
    hostConnectionsById.set(connection.connectionId, connection)
    sendAck(true)

    const at = now()
    const connectedSession = await sessionService.markHostConnected({
      sessionId: connection.sessionId,
      connectionId: connection.connectionId,
      executorId: frame.executorId,
      hostCapabilities: frame.capabilities,
      at,
    })
    if (!connectedSession) {
      cleanupSessionConnections(connection.sessionId, {
        closeCode: COMPUTER_DESKTOP_CLOSE_NORMAL,
        closeReason: 'session closed',
      })
      return
    }

    const negotiatedCodec = await resolveCodecForSession(connection.sessionId, {
      ...details,
      session: connectedSession,
    }, frame.capabilities)
    let nextSession = connectedSession
    if (nextSession.codec !== negotiatedCodec || nextSession.config.codec !== negotiatedCodec) {
      nextSession = await sessionService.updateSessionConfig({
        sessionId: connection.sessionId,
        codec: negotiatedCodec,
        config: { ...nextSession.config, codec: negotiatedCodec },
        at,
      }) ?? nextSession
    }
    const config = { ...nextSession.config, codec: negotiatedCodec }
    sendHostConfigure(connection, connection.sessionId, config, 'initial')
    connection.helloConfigured = true
    connection.configuredCodec = negotiatedCodec
    startHostPingTimer(connection)

    await broadcastSessionState(connection.sessionId)
    await sendHostLeaseState(connection, connection.sessionId, connection.computerId)
  }

  const handleHostBinaryFrame = async (connection: HostConnection, bytes: Uint8Array) => {
    if (connection.state !== 'active' || !connection.helloReceived) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'host hello required')
      return
    }
    const decoded = decodeDesktopMediaFrame(bytes)
    if (!decoded || decoded.header.sessionId !== connection.sessionId) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid desktop media frame')
      return
    }
    for (const viewer of getViewerConnectionsForSession(connection.sessionId)) {
      if (!viewer.helloReceived || !isSocketOpen(viewer.socket)) {
        continue
      }
      const bufferedAmount = Math.max(0, Math.floor(viewer.socket.bufferedAmount ?? 0))
      if (bufferedAmount >= maxBufferedBytes) {
        viewer.awaitingKeyframe = true
        viewer.droppedFrames += 1
        continue
      }
      if (viewer.awaitingKeyframe) {
        if (!decoded.header.keyframe) {
          viewer.droppedFrames += 1
          continue
        }
        viewer.awaitingKeyframe = false
      }
      try {
        viewer.socket.send(bytes)
      } catch (error) {
        viewer.droppedFrames += 1
        console.warn('[computer-desktop-relay] media fanout send failed', {
          viewerId: viewer.viewerId,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const handleHostMessageInternal = async (
    connection: HostConnection,
    incoming: IncomingData,
  ) => {
    if (incoming.kind === 'binary') {
      await handleHostBinaryFrame(connection, incoming.bytes)
      return
    }
    if (incoming.kind !== 'text') {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid host message')
      return
    }
    const frame = parseJsonRecord(incoming.text)
    if (!frame || typeof frame.type !== 'string') {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid host message')
      return
    }
    if (frame.type === 'desktop.host.hello') {
      await handleHostHello(connection, frame)
      return
    }
    if (connection.state !== 'active' || !connection.helloReceived) {
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'host hello required')
      return
    }
    if (frame.type === 'desktop.host.status') {
      if (
        frame.sessionId !== connection.sessionId
        || (frame.status !== 'capturing' && frame.status !== 'stopped' && frame.status !== 'error')
        || (frame.activeDisplayId !== undefined && !isNonEmptyString(frame.activeDisplayId, 128))
      ) {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid host status')
        return
      }
      const error = isRecord(frame.error)
        ? {
            code: isNonEmptyString(frame.error.code, 128) ? frame.error.code.trim() : 'host_error',
            message: isNonEmptyString(frame.error.message, 512) ? frame.error.message.trim() : 'Host reported an error.',
          }
        : undefined
      connection.lastStatus = {
        status: frame.status,
        permissions: frame.permissions,
        displays: frame.displays,
        ...(typeof frame.activeDisplayId === 'string' ? { activeDisplayId: frame.activeDisplayId.trim() } : {}),
        error,
      }
      await broadcastSessionState(
        connection.sessionId,
        frame.status === 'error' && error ? { error } : {},
      )
      return
    }
    if (frame.type === 'desktop.host.input.rejected') {
      if (
        frame.sessionId !== connection.sessionId
        || typeof frame.seq !== 'number'
        || (frame.reason !== 'stale_lease' && frame.reason !== 'lease_mismatch' && frame.reason !== 'input_unavailable')
      ) {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid host input rejection')
        return
      }
      await sendHostInputRejection(connection, frame.reason)
      return
    }
    if (frame.type === 'desktop.host.pong') {
      connection.lastPongAt = now()
      return
    }
    closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'unknown host message')
  }

  const handleLeaseEventSafe = async (event: ComputerControlLeaseEvent) => {
    try {
      await handleLeaseEvent(event)
    } catch (error) {
      console.error('[computer-desktop-relay] lease event failed', error instanceof Error ? error.message : String(error))
    }
  }

  const handleSessionEventSafe = async (event: ComputerDesktopSessionEvent) => {
    try {
      await handleSessionEvent(event)
    } catch (error) {
      console.error('[computer-desktop-relay] session event failed', error instanceof Error ? error.message : String(error))
    }
  }

  const service = {
    async attachViewerConnection(input: {
      sessionId: string
      viewerId: string
      socket: ComputerDesktopRelaySocket
      connectionId?: string
      context?: ComputerActorContext
    }): Promise<
      | { ok: true; connectionId: string }
      | { ok: false; reason: string; message: string }
    > {
      const details = await sessionService.getSessionDetails(input.sessionId)
      if (!details) {
        return { ok: false, reason: 'session_not_found', message: '远程桌面会话不存在。' }
      }
      if (details.session.closedAt) {
        return { ok: false, reason: 'session_closed', message: '远程桌面会话已关闭。' }
      }
      const viewer = details.viewers.find((item) => item.id === input.viewerId)
      if (!viewer) {
        return { ok: false, reason: 'viewer_not_found', message: '观看端不存在。' }
      }
      if (viewer.status === 'revoked' || viewer.status === 'left') {
        return { ok: false, reason: 'viewer_revoked', message: '观看端已失效。' }
      }
      const existingId = viewerConnectionIdBySessionViewer.get(input.sessionId)?.get(input.viewerId)
      if (existingId) {
        const existing = viewerConnections.get(existingId)
        if (existing) {
          await detachViewerConnection(existing, {
            closeSocket: true,
            closeCode: COMPUTER_DESKTOP_CLOSE_CONFLICT,
            closeReason: 'replaced by newer viewer connection',
            releaseLease: true,
            markSessionDisconnected: false,
          })
        }
      }
      const connectionId = input.connectionId?.trim() || generateId()
      const connection: ViewerConnection = {
        connectionId,
        sessionId: input.sessionId,
        viewerId: input.viewerId,
        computerId: details.session.computerId,
        ownerUserId: details.session.ownerUserId,
        clientLabel: viewer.clientLabel,
        socket: input.socket,
        helloReceived: false,
        awaitingKeyframe: false,
        droppedFrames: 0,
        context: input.context,
      }
      viewerConnections.set(connectionId, connection)
      let sessionMap = viewerConnectionIdBySessionViewer.get(input.sessionId)
      if (!sessionMap) {
        sessionMap = new Map()
        viewerConnectionIdBySessionViewer.set(input.sessionId, sessionMap)
      }
      sessionMap.set(input.viewerId, connectionId)
      return { ok: true, connectionId }
    },

    async handleViewerMessage(input: {
      sessionId: string
      viewerId: string
      connectionId?: string
      data: unknown
    }) {
      const connection = findViewerConnection(input.sessionId, input.viewerId, input.connectionId)
      if (!connection) {
        return
      }
      const incoming = await normalizeIncomingData(input.data)
      if (incoming.kind === 'binary') {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'viewer binary frames are not supported')
        return
      }
      if (incoming.kind !== 'text') {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid viewer message')
        return
      }
      const frame = parseJsonRecord(incoming.text)
      if (!frame || typeof frame.type !== 'string') {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid viewer message')
        return
      }
      if (frame.type === 'desktop.viewer.hello') {
        await handleViewerHello(connection, frame)
        return
      }
      if (frame.type === 'desktop.ping') {
        if (!isNonEmptyString(frame.pingId, 128)) {
          closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid viewer ping')
          return
        }
        sendJson(connection.socket, {
          type: 'desktop.pong',
          pingId: frame.pingId,
        } satisfies ViewerServerMessage)
        return
      }
      if (!connection.helloReceived) {
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'viewer hello required')
        return
      }
      if (frame.type === 'desktop.lease.acquire') {
        if (frame.surface !== 'pointer') {
          closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid lease surface')
          return
        }
        await handleViewerLeaseAcquire(connection)
        return
      }
      if (frame.type === 'desktop.lease.takeover') {
        if (frame.surface !== 'pointer') {
          closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid lease surface')
          return
        }
        await handleViewerLeaseTakeover(connection)
        return
      }
      if (frame.type === 'desktop.lease.release') {
        if (frame.surface !== 'pointer') {
          closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'invalid lease surface')
          return
        }
        await handleViewerLeaseRelease(connection)
        return
      }
      if (frame.type === 'desktop.lease.heartbeat') {
        await handleViewerLeaseHeartbeat(connection, frame)
        return
      }
      if (frame.type === 'desktop.input.event') {
        await handleViewerInput(connection, frame)
        return
      }
      if (frame.type === 'desktop.display.select') {
        await handleViewerDisplaySelect(connection, frame)
        return
      }
      closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_PROTOCOL_ERROR, 'unknown viewer message')
    },

    async handleViewerDisconnected(input: {
      sessionId: string
      viewerId: string
      connectionId?: string
    }) {
      const connection = findViewerConnection(input.sessionId, input.viewerId, input.connectionId)
      if (!connection) {
        return
      }
      await detachViewerConnection(connection, {
        closeSocket: false,
        releaseLease: true,
        markSessionDisconnected: true,
      })
      await renegotiateSessionCodec(input.sessionId, 'viewer_leave')
      await broadcastSessionState(input.sessionId)
    },

    async attachHostConnection(input: {
      sessionId: string
      socket: ComputerDesktopRelaySocket
      connectionId?: string
      context?: ComputerActorContext
    }): Promise<
      | { ok: true; connectionId: string }
      | { ok: false; reason: string; message: string }
    > {
      const details = await sessionService.getSessionDetails(input.sessionId)
      if (!details) {
        return { ok: false, reason: 'session_not_found', message: '远程桌面会话不存在。' }
      }
      if (details.session.closedAt) {
        return { ok: false, reason: 'session_closed', message: '远程桌面会话已关闭。' }
      }
      const connectionId = input.connectionId?.trim() || generateId()
      const connection: HostConnection = {
        connectionId,
        sessionId: input.sessionId,
        computerId: details.session.computerId,
        socket: input.socket,
        state: 'pending',
        helloReceived: false,
        helloConfigured: false,
        context: input.context,
      }
      hostConnectionsById.set(connectionId, connection)
      return { ok: true, connectionId }
    },

    async handleHostMessage(input: {
      sessionId: string
      connectionId?: string
      data: unknown
    }) {
      let connection: HostConnection | undefined
      if (input.connectionId) {
        const candidate = hostConnectionsById.get(input.connectionId)
        if (candidate && candidate.sessionId === input.sessionId) {
          connection = candidate
        }
      } else {
        connection = activeHostConnectionBySession.get(input.sessionId)
      }
      if (!connection) {
        return
      }
      const incoming = await normalizeIncomingData(input.data)
      await handleHostMessageInternal(connection, incoming)
    },

    async handleHostDisconnected(input: {
      sessionId: string
      connectionId?: string
    }) {
      let connection: HostConnection | undefined
      if (input.connectionId) {
        const candidate = hostConnectionsById.get(input.connectionId)
        if (candidate && candidate.sessionId === input.sessionId) {
          connection = candidate
        }
      } else {
        connection = activeHostConnectionBySession.get(input.sessionId)
      }
      if (!connection) {
        return
      }
      const wasActive = connection.state === 'active'
      removeHostConnectionFromMaps(connection)
      if (!wasActive) {
        return
      }
      await leaseService.handleHostDisconnected({
        computerId: connection.computerId,
        sessionId: connection.sessionId,
        at: now(),
        context: connection.context,
      })
      const updated = await sessionService.markHostDisconnected({
        sessionId: connection.sessionId,
        connectionId: connection.connectionId,
        reason: 'host_disconnected',
        at: now(),
      })
      if (updated) {
        await broadcastSessionState(connection.sessionId)
      }
    },

    async handleComputerSessionsClosed(input: {
      computerId: string
      reason: string
      at?: string
    }) {
      const sessionIds = new Set<string>()
      for (const connection of viewerConnections.values()) {
        if (connection.computerId === input.computerId) {
          sessionIds.add(connection.sessionId)
        }
      }
      for (const [sessionId, connection] of activeHostConnectionBySession.entries()) {
        if (connection.computerId === input.computerId) {
          sessionIds.add(sessionId)
        }
      }
      for (const connection of hostConnectionsById.values()) {
        if (connection.computerId === input.computerId) {
          sessionIds.add(connection.sessionId)
        }
      }
      await leaseService.handleSessionClosed({
        computerId: input.computerId,
        reason: input.reason,
        at: input.at ?? now(),
      })
      const closeCode = input.reason === 'computer_revoked' || input.reason === 'computer_rejected'
        ? COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
        : COMPUTER_DESKTOP_CLOSE_NORMAL
      for (const sessionId of sessionIds) {
        await broadcastSessionState(sessionId, {
          error: closeCode === COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
            ? { code: 'session_closed', message: 'Computer access was revoked.' }
            : undefined,
        })
        cleanupSessionConnections(sessionId, {
          closeCode,
          closeReason: `session closed: ${input.reason}`,
        })
      }
    },

    async handleComputerExecutorOffline(input: {
      computerId: string
      at?: string
      reason?: string
    }) {
      const at = input.at ?? now()
      const sessionIds = new Set<string>()
      for (const connection of [...activeHostConnectionBySession.values()]) {
        if (connection.computerId !== input.computerId) {
          continue
        }
        sessionIds.add(connection.sessionId)
        removeHostConnectionFromMaps(connection)
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_NORMAL, 'executor offline')
      }
      for (const connection of [...hostConnectionsById.values()]) {
        if (connection.computerId !== input.computerId) {
          continue
        }
        sessionIds.add(connection.sessionId)
        removeHostConnectionFromMaps(connection)
        closeSocket(connection.socket, COMPUTER_DESKTOP_CLOSE_NORMAL, 'executor offline')
      }
      for (const connection of viewerConnections.values()) {
        if (connection.computerId === input.computerId) {
          sessionIds.add(connection.sessionId)
        }
      }
      await leaseService.handleHostDisconnected({
        computerId: input.computerId,
        at,
      })
      for (const sessionId of sessionIds) {
        await sessionService.markHostDisconnected({
          sessionId,
          reason: input.reason ?? 'executor_offline',
          at,
        })
        await broadcastSessionState(sessionId)
      }
    },

    async pingHost(sessionId: string, pingId?: string) {
      const connection = activeHostConnectionBySession.get(sessionId)
      if (!connection || connection.state !== 'active' || !connection.helloReceived) {
        return null
      }
      const id = pingId ?? generateId()
      const sent = sendJson(connection.socket, {
        type: 'desktop.host.ping',
        pingId: id,
      } satisfies ControlPlaneToHostMessage)
      return sent ? id : null
    },

    async getLeaseState(sessionId: string): Promise<LeaseStateDto | null> {
      const details = await sessionService.getSessionDetails(sessionId)
      if (!details) {
        return null
      }
      return leaseService.getLeaseState({
        computerId: details.session.computerId,
        at: now(),
      })
    },

    dispose() {
      unsubscribeLease?.()
      unsubscribeSession?.()
      unsubscribeLease = null
      unsubscribeSession = null
      for (const connection of viewerConnections.values()) {
        connection.awaitingKeyframe = false
      }
      viewerConnections.clear()
      viewerConnectionIdBySessionViewer.clear()
      for (const connection of hostConnectionsById.values()) {
        clearHostPingTimer(connection)
      }
      hostConnectionsById.clear()
      activeHostConnectionBySession.clear()
    },
  }

  unsubscribeLease = leaseService.subscribe((event) => handleLeaseEventSafe(event))
  unsubscribeSession = sessionService.subscribe((event) => handleSessionEventSafe(event))

  return service
}

export type ComputerDesktopRelayService = ReturnType<typeof createComputerDesktopRelayService>

export const computerDesktopRelayService = createComputerDesktopRelayService({
  sessionService: computerDesktopSessionService,
  leaseService: computerControlLeaseService,
})

computerRegistryService.subscribe((event) => {
  if (event.type === 'computer_sessions_closed') {
    void computerDesktopRelayService.handleComputerSessionsClosed({
      computerId: event.computerId,
      reason: event.reason,
      at: event.at,
    }).catch((error) => {
      console.error('[computer-desktop-relay] failed to close computer sessions', {
        computerId: event.computerId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
    return
  }
  if (event.type === 'computer_executor_offline') {
    void computerDesktopRelayService.handleComputerExecutorOffline({
      computerId: event.computerId,
      at: event.at,
    }).catch((error) => {
      console.error('[computer-desktop-relay] failed to handle executor offline', {
        computerId: event.computerId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }
})
