// [INPUT]: Outbound host/viewer WebSocket connections with session/role tokens and validated protocol messages.
// [OUTPUT]: Loopback relay that brokers binary video frames and lease-gated input between a host and viewers.
// [POS]: Dev-only stand-in for the cloud host-remote relay route; both host and viewer dial outbound to it.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import {
  HostRemoteLease,
  HOST_REMOTE_DEFAULT_LEASE_TTL_MS,
  HOST_REMOTE_MAX_CONTROL_MESSAGE_CHARS,
  HOST_REMOTE_PROTOCOL_VERSION,
  decodeFrameEnvelope,
  parseInputEvent,
} from './protocol.mjs'

const MAX_VIEWER_BUFFERED_BYTES = 2 * 1024 * 1024

const isRecord = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const isNonEmptyString = (value, maxLength = 128) => (
  typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
)

const safeTokenEqual = (actual, expected) => {
  const left = Buffer.from(actual, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.length !== right.length) {
    return false
  }
  return timingSafeEqual(left, right)
}

const writeUnauthorized = (socket) => {
  socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
  socket.destroy()
}

const sanitizeVideoConfig = (message, sessionId) => {
  if (
    message.sessionId !== sessionId
    || typeof message.width !== 'number'
    || !Number.isInteger(message.width)
    || message.width <= 0
    || typeof message.height !== 'number'
    || !Number.isInteger(message.height)
    || message.height <= 0
    || typeof message.fps !== 'number'
    || !Number.isFinite(message.fps)
    || message.fps <= 0
    || message.codec !== 'jpeg'
  ) {
    return null
  }

  return {
    type: 'video.config',
    sessionId,
    codec: 'jpeg',
    width: message.width,
    height: message.height,
    fps: message.fps,
    quality: typeof message.quality === 'number' && Number.isFinite(message.quality) ? message.quality : undefined,
  }
}

const sanitizeHostStatus = (message, sessionId) => {
  if (message.sessionId !== undefined && message.sessionId !== sessionId) {
    return null
  }
  return {
    type: 'host.status',
    sessionId,
    captureActive: message.captureActive === true,
    width: Number.isInteger(message.width) && message.width > 0 ? message.width : undefined,
    height: Number.isInteger(message.height) && message.height > 0 ? message.height : undefined,
    fps: typeof message.fps === 'number' && Number.isFinite(message.fps) ? message.fps : undefined,
    encodeMs: typeof message.encodeMs === 'number' && Number.isFinite(message.encodeMs) ? message.encodeMs : undefined,
    frameBytes: Number.isInteger(message.frameBytes) && message.frameBytes >= 0 ? message.frameBytes : undefined,
    message: typeof message.message === 'string' ? message.message.slice(0, 240) : undefined,
    permissions: isRecord(message.permissions) ? {
      screenRecording: typeof message.permissions.screenRecording === 'string' ? message.permissions.screenRecording : undefined,
      accessibility: typeof message.permissions.accessibility === 'boolean' ? message.permissions.accessibility : undefined,
    } : undefined,
  }
}

export const createHostRemoteRelayServer = async ({
  port = 0,
  host = '127.0.0.1',
  sessionId = 'host-remote-spike',
  hostToken = randomBytes(24).toString('base64url'),
  viewerToken = randomBytes(24).toString('base64url'),
  leaseTtlMs = HOST_REMOTE_DEFAULT_LEASE_TTL_MS,
  leaseNow = () => Date.now(),
} = {}) => {
  const lease = new HostRemoteLease({ ttlMs: leaseTtlMs, now: leaseNow })
  const now = () => leaseNow()
  const isoNow = () => new Date(now()).toISOString()

  let hostSocket = null
  let lastVideoConfig = null
  let lastHostStatus = null
  const viewers = new Map()
  const viewerIdBySocket = new Map()
  let viewerSequence = 0
  const stats = {
    collisions: 0,
    leaseGrants: 0,
    framesForwarded: 0,
    framesDropped: 0,
    framesInvalid: 0,
    inputAccepted: 0,
    inputRejected: 0,
    viewersTotal: 0,
  }

  const sendJson = (socket, payload) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false
    }
    try {
      socket.send(JSON.stringify(payload))
      return true
    } catch {
      return false
    }
  }

  const broadcastJson = (payload, { includeHost = true, includeViewers = true } = {}) => {
    if (includeHost && hostSocket) {
      sendJson(hostSocket, payload)
    }
    if (includeViewers) {
      for (const socket of viewers.values()) {
        sendJson(socket, payload)
      }
    }
  }

  const broadcastBinary = (payload) => {
    for (const [viewerId, socket] of viewers.entries()) {
      if (socket.readyState !== WebSocket.OPEN) {
        continue
      }
      if ((socket.bufferedAmount ?? 0) > MAX_VIEWER_BUFFERED_BYTES) {
        stats.framesDropped += 1
        continue
      }
      try {
        socket.send(payload, { binary: true })
        stats.framesForwarded += 1
      } catch {
        stats.framesDropped += 1
      }
    }
  }

  const sessionState = () => ({
    type: 'session.state',
    sessionId,
    hostConnected: Boolean(hostSocket && hostSocket.readyState === WebSocket.OPEN),
    viewerCount: viewers.size,
    lease: lease.snapshot(now()),
    sentAt: isoNow(),
  })

  const leaseStateMessage = (state) => ({
    type: 'lease.state',
    sessionId,
    ...state,
    sentAt: isoNow(),
  })

  const broadcastSessionState = () => broadcastJson(sessionState())
  const broadcastLease = (state) => broadcastJson(leaseStateMessage(state))

  const handleViewerMessage = (viewerId, socket, raw) => {
    if (typeof raw !== 'string') {
      return
    }
    if (raw.length > HOST_REMOTE_MAX_CONTROL_MESSAGE_CHARS) {
      return
    }
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(message) || typeof message.type !== 'string') {
      return
    }

    if (message.type === 'control.request') {
      const result = lease.request(viewerId, now())
      if (result.granted) {
        stats.leaseGrants += 1
      }
      sendJson(socket, {
        type: 'control.result',
        action: 'request',
        granted: result.granted,
        reason: result.reason,
        state: result.state,
        sentAt: isoNow(),
      })
      if (result.granted) {
        broadcastLease(result.state)
      }
      return
    }

    if (message.type === 'control.release') {
      const result = lease.release(viewerId, now())
      sendJson(socket, {
        type: 'control.result',
        action: 'release',
        released: result.released,
        reason: result.reason,
        state: result.state,
        sentAt: isoNow(),
      })
      if (result.released) {
        broadcastLease(result.state)
      }
      return
    }

    if (message.type === 'lease.heartbeat') {
      const touched = lease.touch(viewerId, now())
      if (touched) {
        sendJson(socket, {
          type: 'lease.heartbeat.ack',
          sessionId,
          expiresAtMs: lease.snapshot(now()).expiresAtMs,
          sentAt: isoNow(),
        })
      }
      return
    }

    if (message.type === 'input.event') {
      const event = parseInputEvent(message.event)
      if (!event) {
        stats.inputRejected += 1
        sendJson(socket, { type: 'input.rejected', reason: 'invalid_input_event', sentAt: isoNow() })
        return
      }
      if (!lease.canAcceptInput(viewerId, now())) {
        stats.inputRejected += 1
        sendJson(socket, { type: 'input.rejected', reason: 'no_control_lease', sentAt: isoNow() })
        return
      }
      stats.inputAccepted += 1
      lease.touch(viewerId, now())
      if (hostSocket && hostSocket.readyState === WebSocket.OPEN) {
        sendJson(hostSocket, {
          type: 'input.event',
          sessionId,
          viewerId,
          event,
          sentAt: isoNow(),
        })
      }
      return
    }

    if (message.type === 'latency.ping') {
      if (!isNonEmptyString(message.pingId, 64)) {
        return
      }
      if (hostSocket && hostSocket.readyState === WebSocket.OPEN) {
        sendJson(hostSocket, {
          type: 'latency.ping',
          sessionId,
          viewerId,
          pingId: message.pingId,
          sentAt: isoNow(),
        })
      }
      return
    }
  }

  const handleHostMessage = (socket, raw, isBinary) => {
    if (isBinary) {
      const decoded = decodeFrameEnvelope(raw)
      if (!decoded || decoded.header.sessionId !== sessionId) {
        stats.framesInvalid += 1
        return
      }
      broadcastBinary(raw)
      return
    }

    if (typeof raw !== 'string' || raw.length > HOST_REMOTE_MAX_CONTROL_MESSAGE_CHARS) {
      return
    }
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(message) || typeof message.type !== 'string') {
      return
    }

    if (message.type === 'video.config') {
      const config = sanitizeVideoConfig(message, sessionId)
      if (!config) {
        return
      }
      lastVideoConfig = { ...config, sentAt: isoNow() }
      broadcastJson(lastVideoConfig, { includeHost: false })
      return
    }

    if (message.type === 'host.status') {
      const status = sanitizeHostStatus(message, sessionId)
      if (!status) {
        return
      }
      lastHostStatus = { ...status, sentAt: isoNow() }
      broadcastJson(lastHostStatus, { includeHost: false })
      return
    }

    if (message.type === 'control.revoke') {
      const reason = isNonEmptyString(message.reason, 64) ? message.reason : 'host_revoked'
      const result = lease.revoke(reason, now())
      if (result.revoked) {
        broadcastLease(result.state)
      }
      broadcastSessionState()
      return
    }

    if (message.type === 'latency.pong') {
      if (!isNonEmptyString(message.pingId, 64) || !isNonEmptyString(message.viewerId, 128)) {
        return
      }
      const viewerSocket = viewers.get(message.viewerId)
      if (!viewerSocket) {
        return
      }
      sendJson(viewerSocket, {
        type: 'latency.pong',
        sessionId,
        viewerId: message.viewerId,
        pingId: message.pingId,
        sentAt: isoNow(),
      })
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 })

  const httpServer = createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1')
    if (request.method === 'GET' && requestUrl.pathname === '/health') {
      response.statusCode = 200
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.setHeader('Cache-Control', 'no-store')
      response.end(`${JSON.stringify({
        ok: true,
        sessionId,
        hostConnected: Boolean(hostSocket && hostSocket.readyState === WebSocket.OPEN),
        viewerCount: viewers.size,
        stats,
      })}\n`)
      return
    }
    response.statusCode = 404
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.end(`${JSON.stringify({ message: 'not found' })}\n`)
  })

  httpServer.on('upgrade', (request, socket, head) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1')
    if (requestUrl.pathname !== '/ws') {
      writeUnauthorized(socket)
      return
    }

    const role = requestUrl.searchParams.get('role') || ''
    const requestSessionId = requestUrl.searchParams.get('session') || ''
    const token = requestUrl.searchParams.get('token') || ''
    const expectedToken = role === 'host' ? hostToken : role === 'viewer' ? viewerToken : ''
    if (
      !expectedToken
      || requestSessionId !== sessionId
      || !token
      || !safeTokenEqual(token, expectedToken)
    ) {
      writeUnauthorized(socket)
      return
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, { role })
    })
  })

  wss.on('connection', (socket, _request, meta) => {
    const role = meta?.role
    if (role === 'host') {
      if (hostSocket && hostSocket.readyState === WebSocket.OPEN) {
        stats.collisions += 1
        socket.close(4409, 'host_already_connected')
        return
      }
      hostSocket = socket
      const state = sessionState()
      sendJson(socket, {
        type: 'session.welcome',
        role: 'host',
        sessionId,
        protocolVersion: HOST_REMOTE_PROTOCOL_VERSION,
        hostConnected: true,
        viewerCount: viewers.size,
        lease: state.lease,
        sentAt: isoNow(),
      })
      broadcastSessionState()
    } else {
      viewerSequence += 1
      const viewerId = `viewer-${viewerSequence}`
      viewers.set(viewerId, socket)
      viewerIdBySocket.set(socket, viewerId)
      stats.viewersTotal += 1
      const state = sessionState()
      sendJson(socket, {
        type: 'session.welcome',
        role: 'viewer',
        viewerId,
        sessionId,
        protocolVersion: HOST_REMOTE_PROTOCOL_VERSION,
        hostConnected: state.hostConnected,
        viewerCount: viewers.size,
        lease: state.lease,
        sentAt: isoNow(),
      })
      if (lastVideoConfig) {
        sendJson(socket, lastVideoConfig)
      }
      if (lastHostStatus) {
        sendJson(socket, lastHostStatus)
      }
      broadcastSessionState()
    }

    socket.on('message', (data, isBinary) => {
      if (!isBinary) {
        const text = typeof data === 'string'
          ? data
          : Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : String(data)
        if (role === 'host') {
          handleHostMessage(socket, text, false)
        } else {
          const viewerId = viewerIdBySocket.get(socket)
          if (viewerId) {
            handleViewerMessage(viewerId, socket, text)
          }
        }
        return
      }
      if (role === 'host') {
        handleHostMessage(socket, data, true)
      }
    })

    socket.on('close', () => {
      if (role === 'host') {
        if (hostSocket !== socket) {
          return
        }
        hostSocket = null
        const state = lease.snapshot(now())
        if (state.controllerId) {
          const result = lease.revoke('host_disconnected', now())
          if (result.revoked) {
            broadcastLease(result.state)
          }
        }
        broadcastSessionState()
        return
      }

      const viewerId = viewerIdBySocket.get(socket)
      if (!viewerId) {
        return
      }
      viewerIdBySocket.delete(socket)
      viewers.delete(viewerId)
      const state = lease.snapshot(now())
      if (state.controllerId === viewerId) {
        const result = lease.revoke('viewer_disconnected', now())
        if (result.revoked) {
          broadcastLease(result.state)
        }
      }
      broadcastSessionState()
    })

    socket.on('error', () => {})
  })

  const leaseExpiryTimer = setInterval(() => {
    if (lease.expire(now())) {
      broadcastLease(lease.snapshot(now()))
    }
  }, Math.max(25, Math.min(1000, Math.floor(leaseTtlMs / 4))))
  leaseExpiryTimer.unref?.()

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(port, host, () => {
      httpServer.off('error', reject)
      resolve()
    })
  })

  const address = httpServer.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const wsUrl = `ws://${host}:${actualPort}/ws`

  return {
    sessionId,
    hostToken,
    viewerToken,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    wsUrl,
    lease,
    stats,
    getAddress: () => ({ host, port: actualPort, wsUrl }),
    close: async () => {
      clearInterval(leaseExpiryTimer)
      for (const client of wss.clients) {
        try {
          client.terminate()
        } catch {
          // Client may already be closed.
        }
      }
      await new Promise((resolve) => {
        wss.close(() => resolve())
      })
      await new Promise((resolve) => {
        httpServer.close(() => resolve())
      })
    },
  }
}
