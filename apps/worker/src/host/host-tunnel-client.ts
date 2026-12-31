// [INPUT]: Session open details (tunnel URL/token/config), host driver, input gate, and control-plane host-tunnel messages.
// [OUTPUT]: Outbound host tunnel WebSocket client with hello/config/lease/input handling, media framing, backpressure, reconnect/backoff, and token rotation.
// [POS]: Worker-side host transport for Computer remote desktop sessions (P1.2/P1.3); outbound-only, no inbound listener.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { WebSocket as NodeWebSocket } from 'ws'
import type {
  ComputerHostCapabilities,
  ControlPlaneToHostMessage,
  DesktopMediaFrameHeader,
  DesktopSessionConfig,
  HostToControlPlaneMessage,
} from '@shared/types'
import {
  COMPUTER_DESKTOP_PROTOCOL_VERSION,
  encodeDesktopMediaFrame,
} from '@shared/types'
import type {
  HostDriver,
  HostDriverFrame,
  HostDriverStatusEvent,
} from './drivers/types'
import type { HostInputGate, HostInputRejectionReason } from './host-input-gate'

const WS_OPEN = 1
export const DEFAULT_HOST_TUNNEL_RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 30_000]
export const DEFAULT_HOST_TUNNEL_MAX_BUFFERED_BYTES = 512 * 1024

export interface HostTunnelSocket {
  readonly readyState: number
  readonly bufferedAmount?: number
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: unknown, isBinary?: boolean) => void): unknown
  on(event: 'close', listener: (code: number, reason?: unknown) => void): unknown
  on(event: 'error', listener: (error: unknown) => void): unknown
}

export type HostTunnelConnectionStatus = 'connecting' | 'open' | 'closed' | 'error'

export interface HostTunnelClientOptions {
  sessionId: string
  executorId: string
  tunnelUrl: string
  tunnelToken: string
  capabilities: ComputerHostCapabilities
  config: DesktopSessionConfig
  driver: HostDriver
  inputGate: HostInputGate
  socketFactory?: (url: string) => HostTunnelSocket
  now?: () => number
  reconnectDelaysMs?: number[]
  maxBufferedBytes?: number
  setTimeoutImpl?: typeof setTimeout
  clearTimeoutImpl?: typeof clearTimeout
  onStatus?: (status: HostTunnelConnectionStatus, message?: string) => void
  onLog?: (message: string, details?: Record<string, unknown>) => void
}

export interface HostTunnelClientState {
  status: HostTunnelConnectionStatus
  helloAccepted: boolean
  capturing: boolean
  reconnectAttempt: number
  framesSent: number
  framesDropped: number
  lastError?: string
}

const defaultSocketFactory = (url: string): HostTunnelSocket => {
  const socket = new NodeWebSocket(url)
  return socket as unknown as HostTunnelSocket
}

export const buildHostTunnelUrl = (baseUrl: string, params: { sessionId: string; token: string }) => {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new TypeError('invalid host tunnel url')
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new TypeError('host tunnel url must use ws:// or wss://')
  }
  url.searchParams.set('session_id', params.sessionId)
  url.searchParams.set('token', params.token)
  return url.toString()
}

const readMessageText = async (data: unknown): Promise<string | null> => {
  if (typeof data === 'string') {
    return data
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) {
    return data.toString('utf8')
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8')
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  }
  return null
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

const errorMessageCode = (error: unknown) => {
  if (error instanceof Error && typeof (error as unknown as { code?: unknown }).code === 'string') {
    return (error as unknown as { code: string }).code
  }
  return error instanceof Error ? error.message : String(error)
}

export const createHostTunnelClient = (options: HostTunnelClientOptions) => {
  const now = options.now ?? (() => Date.now())
  const reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_HOST_TUNNEL_RECONNECT_DELAYS_MS
  const maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_HOST_TUNNEL_MAX_BUFFERED_BYTES
  const setTimeoutImpl = options.setTimeoutImpl ?? setTimeout
  const clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout
  const socketFactory = options.socketFactory ?? defaultSocketFactory
  const log = options.onLog ?? (() => {})

  let tunnelUrl = options.tunnelUrl
  let tunnelToken = options.tunnelToken
  let config: DesktopSessionConfig = { ...options.config }
  const capabilities: ComputerHostCapabilities = options.capabilities

  let status: HostTunnelConnectionStatus = 'closed'
  let socket: HostTunnelSocket | null = null
  let helloAccepted = false
  let capturing = false
  let selectedDisplayId: string | undefined
  let captureStarting = false
  let closedManually = false
  let terminalFailure = false
  let reconnectAttempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let frameSeq = 0
  let framesSent = 0
  let framesDropped = 0
  let lastError: string | undefined
  let messageQueue: Promise<void> = Promise.resolve()
  let currentGeneration = 0

  const setStatus = (next: HostTunnelConnectionStatus, message?: string) => {
    if (next === 'error' && message) {
      lastError = message
    }
    if (status === next && !message) {
      return
    }
    status = next
    options.onStatus?.(next, message)
  }

  const sendJson = (message: HostToControlPlaneMessage) => {
    if (!socket || socket.readyState !== WS_OPEN) {
      return false
    }
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch (error) {
      log('failed to send host tunnel message', {
        type: message.type,
        error: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  const clearReconnectTimer = () => {
    if (reconnectTimer) {
      clearTimeoutImpl(reconnectTimer)
      reconnectTimer = null
    }
  }

  const stopCaptureAndRelease = async () => {
    const wasCapturing = capturing
    capturing = false
    captureStarting = false
    options.inputGate.reset({ rejectReason: 'stale_lease' })
    if (wasCapturing) {
      try {
        await options.driver.stopCapture()
      } catch (error) {
        log('stopCapture failed', { error: errorMessageCode(error) })
      }
    }
    try {
      await options.driver.releaseAllInput()
    } catch (error) {
      log('releaseAllInput failed', { error: errorMessageCode(error) })
    }
  }

  const emitHostStatus = async (input: {
    status: 'capturing' | 'stopped' | 'error'
    error?: { code: string; message: string }
    force?: boolean
  }) => {
    let permissions: Extract<HostToControlPlaneMessage, { type: 'desktop.host.status' }>['permissions']
    try {
      permissions = await options.driver.probePermissions()
    } catch {
      permissions = undefined
    }
    let displays: Extract<HostToControlPlaneMessage, { type: 'desktop.host.status' }>['displays']
    try {
      const latestCapabilities = await options.driver.getCapabilities({ hostVersion: capabilities.hostVersion })
      displays = latestCapabilities.screen.displays
    } catch {
      displays = capabilities.screen.displays
    }
    sendJson({
      type: 'desktop.host.status',
      sessionId: options.sessionId,
      status: input.status,
      ...(permissions ? { permissions } : {}),
      ...(displays && displays.length > 0 ? { displays } : {}),
      ...(selectedDisplayId ? { activeDisplayId: selectedDisplayId } : {}),
      ...(input.error ? { error: input.error } : {}),
    })
  }

  const handleDriverStatus = (event: HostDriverStatusEvent) => {
    if (event.status === 'capturing') {
      capturing = true
      if (event.activeDisplayId) {
        selectedDisplayId = event.activeDisplayId
      }
      void emitHostStatus({ status: 'capturing' })
      return
    }
    if (event.status === 'error') {
      capturing = false
      void emitHostStatus({
        status: 'error',
        error: event.error ?? { code: 'capture_error', message: 'Host capture reported an error.' },
      })
      return
    }
    capturing = false
    void emitHostStatus({ status: 'stopped' })
  }

  const sendMediaFrame = (frame: HostDriverFrame) => {
    if (!helloAccepted || !socket || socket.readyState !== WS_OPEN) {
      return
    }
    const bufferedAmount = Math.max(0, Math.floor(socket.bufferedAmount ?? 0))
    if (bufferedAmount >= maxBufferedBytes && !frame.keyframe) {
      framesDropped += 1
      return
    }
    const header: DesktopMediaFrameHeader = {
      type: 'desktop.frame',
      sessionId: options.sessionId,
      seq: frameSeq,
      codec: frame.codec,
      keyframe: frame.keyframe,
      tsMs: Math.max(0, Math.floor(frame.tsMs)),
      width: frame.width,
      height: frame.height,
      ...(frame.displayId ? { displayId: frame.displayId } : {}),
    }
    let encoded: Uint8Array
    try {
      encoded = encodeDesktopMediaFrame(header, frame.payload)
    } catch (error) {
      framesDropped += 1
      log('failed to encode media frame', { error: errorMessageCode(error) })
      return
    }
    frameSeq += 1
    try {
      socket.send(encoded)
      framesSent += 1
    } catch (error) {
      framesDropped += 1
      log('failed to send media frame', { error: errorMessageCode(error) })
    }
  }

  const ensureCaptureStarted = async () => {
    if (capturing || captureStarting) {
      return
    }
    captureStarting = true
    try {
      await options.driver.startCapture({
        onFrame: sendMediaFrame,
        onStatus: handleDriverStatus,
      }, { ...config }, selectedDisplayId ? { displayId: selectedDisplayId } : undefined)
      capturing = true
      await emitHostStatus({ status: 'capturing' })
    } catch (error) {
      capturing = false
      const code = errorMessageCode(error)
      const isPermission = code.includes('permission')
      await emitHostStatus({
        status: 'error',
        error: {
          code: isPermission ? 'permission_required' : 'capture_start_failed',
          message: code,
        },
      })
      setStatus('error', code)
    } finally {
      captureStarting = false
    }
  }

  const serializeInput = (message: Extract<ControlPlaneToHostMessage, { type: 'desktop.host.input' }>) => {
    const evaluation = options.inputGate.evaluateInput({
      surface: message.surface,
      leaseId: message.leaseId,
      epoch: message.epoch,
      seq: message.seq,
    })
    if (!evaluation.ok) {
      sendJson({
        type: 'desktop.host.input.rejected',
        sessionId: options.sessionId,
        seq: message.seq,
        reason: evaluation.reason,
      })
      return Promise.resolve()
    }
    return options.driver.injectInput(message.event)
      .then((result) => {
        if (result.ok) {
          return
        }
        const reason: HostInputRejectionReason = 'input_unavailable'
        sendJson({
          type: 'desktop.host.input.rejected',
          sessionId: options.sessionId,
          seq: message.seq,
          reason,
        })
      })
      .catch((error) => {
        log('input injection failed', { error: errorMessageCode(error) })
        sendJson({
          type: 'desktop.host.input.rejected',
          sessionId: options.sessionId,
          seq: message.seq,
          reason: 'input_unavailable',
        })
      })
  }

  const handleServerMessage = async (message: ControlPlaneToHostMessage) => {
    switch (message.type) {
      case 'desktop.host.hello.ack': {
        if (!message.accepted) {
          const reason = message.reason ?? 'rejected'
          if (
            reason === 'invalid_token'
            || reason === 'executor_mismatch'
            || reason === 'protocol_mismatch'
            || reason === 'session_not_found'
            || reason === 'session_closed'
          ) {
            terminalFailure = true
            setStatus('error', reason)
            return
          }
          setStatus('connecting', reason)
          scheduleReconnect()
          return
        }
        helloAccepted = true
        reconnectAttempt = 0
        setStatus('open')
        await ensureCaptureStarted()
        return
      }
      case 'desktop.host.configure': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        config = { ...message.config }
        if (!helloAccepted) {
          return
        }
        if (!capturing) {
          await ensureCaptureStarted()
          return
        }
        try {
          await options.driver.configure({ ...config }, selectedDisplayId ? { displayId: selectedDisplayId } : undefined)
          await emitHostStatus({ status: 'capturing' })
        } catch (error) {
          const code = errorMessageCode(error)
          await emitHostStatus({
            status: 'error',
            error: { code: 'capture_configure_failed', message: code },
          })
          setStatus('error', code)
        }
        return
      }
      case 'desktop.host.lease': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        options.inputGate.applyLease(message.lease)
        return
      }
      case 'desktop.host.control_lost': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        options.inputGate.handleControlLost({
          surface: message.surface,
          leaseId: message.leaseId,
          epoch: message.epoch,
          reason: message.reason,
        })
        return
      }
      case 'desktop.host.input': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        await serializeInput(message)
        return
      }
      case 'desktop.host.displays.request': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        const latestCapabilities = await options.driver.getCapabilities({ hostVersion: capabilities.hostVersion }).catch(() => capabilities)
        const permissions = await options.driver.probePermissions().catch(() => undefined)
        sendJson({
          type: 'desktop.host.status',
          sessionId: options.sessionId,
          status: capturing ? 'capturing' : 'stopped',
          ...(permissions ? { permissions } : {}),
          ...(latestCapabilities.screen.displays.length > 0 ? { displays: latestCapabilities.screen.displays } : {}),
          ...(selectedDisplayId ? { activeDisplayId: selectedDisplayId } : {}),
        })
        return
      }
      case 'desktop.host.display.select': {
        if (message.sessionId !== options.sessionId) {
          return
        }
        const displayId = typeof message.displayId === 'string' ? message.displayId.trim() : ''
        if (!displayId) {
          return
        }
        selectedDisplayId = displayId
        if (!helloAccepted) {
          return
        }
        if (!capturing) {
          await ensureCaptureStarted()
          return
        }
        try {
          await options.driver.configure({ ...config }, { displayId })
          await emitHostStatus({ status: 'capturing' })
        } catch (error) {
          const code = errorMessageCode(error)
          await emitHostStatus({
            status: 'error',
            error: { code: 'capture_display_switch_failed', message: code },
          })
          setStatus('error', code)
        }
        return
      }
      case 'desktop.host.ping': {
        sendJson({ type: 'desktop.host.pong', pingId: message.pingId })
        return
      }
      default:
        return
    }
  }

  const enqueueServerMessage = (message: ControlPlaneToHostMessage) => {
    messageQueue = messageQueue
      .then(() => handleServerMessage(message))
      .catch((error) => {
        log('host tunnel message handling failed', { error: errorMessageCode(error) })
      })
  }

  const scheduleReconnect = () => {
    if (closedManually || terminalFailure || reconnectTimer) {
      return
    }
    const delayIndex = Math.min(reconnectAttempt, reconnectDelaysMs.length - 1)
    const delay = reconnectDelaysMs[Math.max(0, delayIndex)] ?? 1_000
    reconnectAttempt += 1
    setStatus('connecting')
    reconnectTimer = setTimeoutImpl(() => {
      reconnectTimer = null
      openSocket()
    }, delay)
    ;(reconnectTimer as { unref?: () => void }).unref?.()
  }

  const handleSocketClosed = (generation: number, code?: number, reason?: unknown) => {
    if (generation !== currentGeneration) {
      return
    }
    socket = null
    helloAccepted = false
    capturing = false
    captureStarting = false
    options.inputGate.reset({ rejectReason: 'stale_lease' })
    void options.driver.stopCapture().catch(() => {})
    void options.driver.releaseAllInput().catch(() => {})
    if (closedManually || terminalFailure) {
      return
    }
    const reasonText = typeof reason === 'string'
      ? reason
      : Buffer.isBuffer(reason)
        ? reason.toString('utf8')
        : reason instanceof Uint8Array
          ? Buffer.from(reason).toString('utf8')
          : undefined
    log('host tunnel socket closed', { code, reason: reasonText })
    if (code === 4401 || code === 4403 || code === 4404) {
      terminalFailure = true
      setStatus('error', `tunnel_closed_${code}`)
      return
    }
    if (code === 1000 && reasonText && /session closed|revoked|superseded/i.test(reasonText)) {
      terminalFailure = true
      setStatus('closed', reasonText)
      return
    }
    scheduleReconnect()
  }

  const openSocket = () => {
    if (closedManually || terminalFailure) {
      return
    }
    clearReconnectTimer()
    let url: string
    try {
      url = buildHostTunnelUrl(tunnelUrl, {
        sessionId: options.sessionId,
        token: tunnelToken,
      })
    } catch (error) {
      terminalFailure = true
      setStatus('error', errorMessageCode(error))
      return
    }
    const generation = ++currentGeneration
    let nextSocket: HostTunnelSocket
    try {
      nextSocket = socketFactory(url)
    } catch (error) {
      log('failed to create host tunnel socket', { error: errorMessageCode(error) })
      scheduleReconnect()
      return
    }
    socket = nextSocket
    helloAccepted = false
    setStatus('connecting')

    nextSocket.on('open', () => {
      if (generation !== currentGeneration) {
        return
      }
      sendJson({
        type: 'desktop.host.hello',
        protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
        sessionId: options.sessionId,
        tunnelToken,
        executorId: options.executorId,
        capabilities,
      })
    })

    nextSocket.on('message', (data) => {
      if (generation !== currentGeneration) {
        return
      }
      void readMessageText(data).then((text) => {
        if (!text || generation !== currentGeneration) {
          return
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          return
        }
        if (!isRecord(parsed) || typeof parsed.type !== 'string') {
          return
        }
        enqueueServerMessage(parsed as unknown as ControlPlaneToHostMessage)
      })
    })

    nextSocket.on('close', (code, reason) => {
      handleSocketClosed(generation, code, reason)
    })

    nextSocket.on('error', (error) => {
      if (generation !== currentGeneration) {
        return
      }
      log('host tunnel socket error', { error: errorMessageCode(error) })
    })
  }

  const updateToken = (params: {
    tunnelToken: string
    tunnelUrl?: string
    config?: DesktopSessionConfig
  }) => {
    const previousSocket = socket
    const previousGeneration = currentGeneration
    socket = null
    helloAccepted = false
    terminalFailure = false
    closedManually = false
    clearReconnectTimer()
    reconnectAttempt = 0
    tunnelToken = params.tunnelToken
    if (params.tunnelUrl) {
      tunnelUrl = params.tunnelUrl
    }
    if (params.config) {
      config = { ...params.config }
    }
    options.inputGate.reset({ rejectReason: 'stale_lease' })
    capturing = false
    captureStarting = false
    void options.driver.stopCapture().catch(() => {})
    void options.driver.releaseAllInput().catch(() => {})
    if (previousSocket) {
      try {
        previousSocket.close(1000, 'token updated')
      } catch {
        // Ignore sockets that are already closing.
      }
    }
    currentGeneration = previousGeneration + 1
    openSocket()
  }

  const connect = () => {
    closedManually = false
    terminalFailure = false
    reconnectAttempt = 0
    openSocket()
  }

  const close = async () => {
    closedManually = true
    terminalFailure = true
    clearReconnectTimer()
    currentGeneration += 1
    const previousSocket = socket
    socket = null
    helloAccepted = false
    try {
      previousSocket?.close(1000, 'host tunnel closed')
    } catch {
      // Ignore sockets that are already closed.
    }
    await stopCaptureAndRelease()
    messageQueue = Promise.resolve()
  }

  const getState = (): HostTunnelClientState => ({
    status,
    helloAccepted,
    capturing,
    reconnectAttempt,
    framesSent,
    framesDropped,
    ...(lastError ? { lastError } : {}),
  })

  const flush = async () => {
    await messageQueue
    await options.inputGate.flush()
  }

  return {
    connect,
    close,
    updateToken,
    getState,
    flush,
    // Exposed for tests and deterministic frame emission hooks.
    sendMediaFrame,
    getInputGate: () => options.inputGate,
  }
}

export type HostTunnelClient = ReturnType<typeof createHostTunnelClient>
