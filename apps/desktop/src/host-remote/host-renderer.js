import { encodeFrameEnvelope } from './protocol.mjs'

const TARGET_FPS = 15
const JPEG_QUALITY = 0.62
const MAX_CAPTURE_WIDTH = 1280

const params = new URLSearchParams(window.location.search)
const wsUrl = params.get('wsUrl') || ''
const sessionId = params.get('sessionId') || ''
const token = params.get('token') || ''
const bridge = window.__WEMUX_HOST_SPIKE__

const byId = (id) => document.getElementById(id)

const elements = {
  wsStatus: byId('ws-status'),
  sessionId: byId('session-id'),
  viewerCount: byId('viewer-count'),
  controllerId: byId('controller-id'),
  leaseExpires: byId('lease-expires'),
  revokeControl: byId('revoke-control'),
  captureStatus: byId('capture-status'),
  captureResolution: byId('capture-resolution'),
  captureFps: byId('capture-fps'),
  captureEncode: byId('capture-encode'),
  inputStats: byId('input-stats'),
  startCapture: byId('start-capture'),
  stopCapture: byId('stop-capture'),
  permissionScreen: byId('permission-screen'),
  permissionAccessibility: byId('permission-accessibility'),
  permissionHelper: byId('permission-helper'),
  refreshPermissions: byId('refresh-permissions'),
  promptAccessibility: byId('prompt-accessibility'),
  openScreenSettings: byId('open-screen-settings'),
  openAccessibilitySettings: byId('open-accessibility-settings'),
  log: byId('host-log'),
}

if (!bridge || !wsUrl || !sessionId || !token) {
  byId('capture-status').textContent = 'host bridge or session parameters missing'
  throw new Error('host remote spike cannot start without the desktop host bridge and session parameters')
}

let ws = null
let lease = null
let viewerCount = 0
let lastPermissions = null
let lastHelperError = null
let logLines = []
let remotePressedKeys = new Set()
let serviceState = 'idle'

const inputStats = {
  injected: 0,
  failed: 0,
  skipped: 0,
  lastError: '',
  lastSkipReason: '',
}

const capture = {
  running: false,
  stream: null,
  video: null,
  canvas: null,
  ctx: null,
  timer: null,
  seq: 0,
  config: null,
  frameCount: 0,
  totalBytes: 0,
  fpsFrameCount: 0,
  fpsWindowStartedAt: performance.now(),
  currentFps: 0,
  lastEncodeMs: 0,
  lastFrameBytes: 0,
}

const appendLog = (message) => {
  const line = `[${new Date().toLocaleTimeString()}] ${message}`
  logLines = [line, ...logLines].slice(0, 80)
  elements.log.textContent = logLines.join('\n')
}

const setBadge = (element, label, tone) => {
  element.textContent = label
  element.className = `badge ${tone}`
}

const sendJson = (payload) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false
  }
  try {
    ws.send(JSON.stringify(payload))
    return true
  } catch (error) {
    appendLog(`ws send failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

const renderLease = () => {
  const controllerId = lease?.controllerId ?? null
  elements.controllerId.textContent = controllerId || 'none'
  elements.leaseExpires.textContent = lease?.expiresAtMs
    ? new Date(lease.expiresAtMs).toLocaleTimeString()
    : '-'
  elements.revokeControl.disabled = !controllerId
}

const renderInputStats = () => {
  const parts = [
    `${inputStats.injected} ok`,
    `${inputStats.failed} failed`,
    `${inputStats.skipped} skipped`,
  ]
  let text = parts.join(' / ')
  if (inputStats.lastError) {
    text += ` - ${inputStats.lastError}`
  } else if (inputStats.lastSkipReason) {
    text += ` - ${inputStats.lastSkipReason}`
  }
  elements.inputStats.textContent = text
}

const renderCaptureUi = () => {
  elements.captureStatus.textContent = capture.running ? 'capturing' : serviceState
  elements.captureResolution.textContent = capture.config
    ? `${capture.config.width}x${capture.config.height} @ ${capture.config.fps}fps`
    : '-'
  elements.captureFps.textContent = `${capture.currentFps.toFixed(1)} / ${capture.frameCount}`
  elements.captureEncode.textContent = capture.lastFrameBytes > 0
    ? `${capture.lastEncodeMs.toFixed(1)} ms / ${(capture.lastFrameBytes / 1024).toFixed(1)} KB`
    : '-'
  elements.startCapture.disabled = capture.running
  elements.stopCapture.disabled = !capture.running
}

const sendHostStatus = (message) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return
  }
  sendJson({
    type: 'host.status',
    sessionId,
    captureActive: capture.running,
    width: capture.config?.width,
    height: capture.config?.height,
    fps: capture.running ? capture.currentFps || TARGET_FPS : capture.config?.fps,
    encodeMs: capture.lastEncodeMs || undefined,
    frameBytes: capture.lastFrameBytes || undefined,
    message,
    permissions: lastPermissions
      ? {
          screenRecording: lastPermissions.screenRecording,
          accessibility: lastPermissions.accessibility,
        }
      : undefined,
  })
}

const renderPermissions = () => {
  if (!lastPermissions) {
    elements.permissionScreen.textContent = 'checking...'
    elements.permissionAccessibility.textContent = 'checking...'
    elements.permissionHelper.textContent = 'checking...'
    return
  }
  const screenState = lastPermissions.screenRecording || 'unknown'
  elements.permissionScreen.textContent = screenState === 'granted'
    ? 'granted'
    : `${screenState} (grant in System Settings > Privacy & Security > Screen Recording, then restart Electron)`
  elements.permissionAccessibility.textContent = lastPermissions.accessibility
    ? 'granted'
    : 'not granted (enable under System Settings > Privacy & Security > Accessibility)'
  elements.permissionHelper.textContent = lastPermissions.supported
    ? `${lastPermissions.inputHelper}${lastPermissions.helperError ? ` - ${lastPermissions.helperError}` : ''}`
    : `unsupported on ${lastPermissions.platform}`
}

const releaseRemoteKeys = () => {
  if (remotePressedKeys.size === 0) {
    return
  }
  const keys = [...remotePressedKeys]
  remotePressedKeys = new Set()
  for (const code of keys) {
    void bridge.injectInput({
      kind: 'key',
      action: 'up',
      code,
      key: '',
      repeat: false,
      modifiers: { alt: false, ctrl: false, meta: false, shift: false },
    }).catch(() => {})
  }
}

const applyLeaseState = (nextLease) => {
  const previousControllerId = lease?.controllerId ?? null
  lease = nextLease ?? null
  const nextControllerId = lease?.controllerId ?? null
  if (previousControllerId && previousControllerId !== nextControllerId) {
    releaseRemoteKeys()
  }
  renderLease()
}

const refreshPermissions = async () => {
  try {
    const snapshot = await bridge.getPermissions()
    lastPermissions = snapshot
    lastHelperError = snapshot.helperError || null
    renderPermissions()
    sendHostStatus('permissions refreshed')
    return snapshot
  } catch (error) {
    lastHelperError = error instanceof Error ? error.message : String(error)
    elements.permissionHelper.textContent = `error - ${lastHelperError}`
    appendLog(`permissions refresh failed: ${lastHelperError}`)
    return null
  }
}

const stopCapture = (reason) => {
  if (!capture.running && !capture.stream) {
    serviceState = reason || 'idle'
    renderCaptureUi()
    return
  }
  capture.running = false
  clearTimeout(capture.timer)
  capture.timer = null
  const stream = capture.stream
  capture.stream = null
  const video = capture.video
  capture.video = null
  capture.canvas = null
  capture.ctx = null
  serviceState = reason || 'stopped'
  try {
    stream?.getTracks().forEach((track) => track.stop())
  } catch {
    // Tracks may already be stopped.
  }
  try {
    if (video) {
      video.srcObject = null
      video.remove()
    }
  } catch {
    // Video element may already be detached.
  }
  releaseRemoteKeys()
  appendLog(`capture stopped (${serviceState})`)
  renderCaptureUi()
  sendHostStatus(`capture stopped: ${serviceState}`)
}

const scheduleNextFrame = (delayMs) => {
  if (!capture.running) {
    return
  }
  clearTimeout(capture.timer)
  capture.timer = setTimeout(() => {
    void captureFrame()
  }, Math.max(0, delayMs))
}

const captureFrame = async () => {
  if (!capture.running || !capture.ctx || !capture.video || !capture.canvas) {
    return
  }
  const startedAt = performance.now()
  const capturedAtMs = Date.now()
  try {
    capture.ctx.drawImage(capture.video, 0, 0, capture.canvas.width, capture.canvas.height)
    const blob = await new Promise((resolve) => {
      capture.canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY)
    })
    if (!blob) {
      throw new Error('canvas produced an empty JPEG frame')
    }
    const payload = new Uint8Array(await blob.arrayBuffer())
    const encodeMs = Math.max(0, performance.now() - startedAt)
    const header = {
      type: 'video.frame',
      sessionId,
      seq: capture.seq,
      codec: 'jpeg',
      width: capture.canvas.width,
      height: capture.canvas.height,
      capturedAtMs,
      encodeMs,
    }
    capture.seq += 1
    const envelope = encodeFrameEnvelope(header, payload)
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(envelope)
    }
    capture.lastEncodeMs = encodeMs
    capture.lastFrameBytes = payload.byteLength
    capture.frameCount += 1
    capture.totalBytes += payload.byteLength
    capture.fpsFrameCount += 1
    renderCaptureUi()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    appendLog(`capture frame failed: ${message}`)
    sendHostStatus(`capture frame failed: ${message}`)
  } finally {
    if (capture.running) {
      const elapsed = performance.now() - startedAt
      scheduleNextFrame(Math.max(0, 1000 / TARGET_FPS - elapsed))
    }
  }
}

const startCapture = async () => {
  if (capture.running) {
    return
  }
  serviceState = 'starting'
  renderCaptureUi()
  try {
    await refreshPermissions()
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: TARGET_FPS, max: 30 },
        width: { ideal: MAX_CAPTURE_WIDTH },
        height: { ideal: 720 },
      },
      audio: false,
    })
    const video = document.createElement('video')
    video.className = 'visually-hidden-video'
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    document.body.appendChild(video)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for video metadata')), 5000)
      const finish = () => {
        clearTimeout(timer)
        resolve()
      }
      video.onloadedmetadata = finish
      video.onerror = () => {
        clearTimeout(timer)
        reject(new Error('capture video element failed to load'))
      }
      if (video.readyState >= 1) {
        finish()
      }
    })
    await video.play()
    const sourceWidth = video.videoWidth || MAX_CAPTURE_WIDTH
    const sourceHeight = video.videoHeight || 720
    const width = Math.max(2, Math.min(MAX_CAPTURE_WIDTH, sourceWidth))
    const height = Math.max(2, Math.round((width * sourceHeight) / sourceWidth))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
    if (!ctx) {
      throw new Error('2D canvas context is unavailable')
    }
    capture.stream = stream
    capture.video = video
    capture.canvas = canvas
    capture.ctx = ctx
    capture.running = true
    capture.seq = 0
    capture.frameCount = 0
    capture.totalBytes = 0
    capture.fpsFrameCount = 0
    capture.fpsWindowStartedAt = performance.now()
    capture.currentFps = 0
    capture.lastEncodeMs = 0
    capture.lastFrameBytes = 0
    capture.config = {
      codec: 'jpeg',
      width,
      height,
      fps: TARGET_FPS,
      quality: JPEG_QUALITY,
    }
    serviceState = 'capturing'
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (capture.running) {
        stopCapture('track ended')
      }
    })
    sendJson({ type: 'video.config', sessionId, ...capture.config })
    appendLog(`capture started ${width}x${height} (source ${sourceWidth}x${sourceHeight})`)
    renderCaptureUi()
    sendHostStatus('capture started')
    scheduleNextFrame(0)
  } catch (error) {
    capture.running = false
    serviceState = 'capture failed'
    const message = error?.name === 'NotAllowedError'
      ? 'screen capture permission denied or not granted'
      : (error instanceof Error ? error.message : String(error))
    appendLog(`capture failed: ${message}`)
    elements.captureStatus.textContent = message
    sendHostStatus(`capture failed: ${message}`)
    renderCaptureUi()
  }
}

const handleJsonMessage = (message) => {
  if (!message || typeof message !== 'object') {
    return
  }

  if (message.type === 'session.welcome') {
    viewerCount = message.viewerCount ?? 0
    elements.viewerCount.textContent = String(viewerCount)
    applyLeaseState(message.lease)
    appendLog(`session ${message.sessionId} connected as host (${message.protocolVersion})`)
    return
  }

  if (message.type === 'session.state') {
    viewerCount = message.viewerCount ?? 0
    elements.viewerCount.textContent = String(viewerCount)
    applyLeaseState(message.lease)
    return
  }

  if (message.type === 'lease.state') {
    applyLeaseState(message)
    appendLog(`lease updated: controller=${message.controllerId || 'none'} reason=${message.reason || 'unknown'}`)
    return
  }

  if (message.type === 'input.event') {
    if (!lease?.controllerId || message.viewerId !== lease.controllerId) {
      inputStats.skipped += 1
      inputStats.lastSkipReason = 'viewer does not hold lease'
      renderInputStats()
      return
    }
    const event = message.event
    if (event?.kind === 'key') {
      if (event.action === 'down') {
        remotePressedKeys.add(event.code)
      } else {
        remotePressedKeys.delete(event.code)
      }
    }
    void bridge.injectInput(event).then((result) => {
      if (result?.skipped) {
        inputStats.skipped += 1
        inputStats.lastSkipReason = result.reason || 'unsupported key'
      } else {
        inputStats.injected += 1
        inputStats.lastError = ''
      }
      renderInputStats()
    }).catch((error) => {
      inputStats.failed += 1
      inputStats.lastError = error instanceof Error ? error.message : String(error)
      renderInputStats()
    })
    return
  }

  if (message.type === 'latency.ping') {
    sendJson({
      type: 'latency.pong',
      sessionId,
      pingId: message.pingId,
      viewerId: message.viewerId,
    })
  }
}

ws = new WebSocket(`${wsUrl}?role=host&session=${encodeURIComponent(sessionId)}&token=${encodeURIComponent(token)}`)
ws.binaryType = 'arraybuffer'

ws.addEventListener('open', () => {
  setBadge(elements.wsStatus, 'relay online', 'ok')
  appendLog('outbound relay websocket connected')
  void refreshPermissions()
})

ws.addEventListener('message', (event) => {
  if (typeof event.data !== 'string') {
    return
  }
  let message
  try {
    message = JSON.parse(event.data)
  } catch {
    return
  }
  handleJsonMessage(message)
})

ws.addEventListener('error', () => {
  setBadge(elements.wsStatus, 'relay error', 'bad')
  appendLog('relay websocket error')
})

ws.addEventListener('close', (event) => {
  setBadge(elements.wsStatus, 'relay closed', 'bad')
  appendLog(`relay websocket closed (${event.code}${event.reason ? ` ${event.reason}` : ''})`)
  stopCapture('relay closed')
  applyLeaseState(null)
})

elements.sessionId.textContent = sessionId
elements.startCapture.addEventListener('click', () => void startCapture())
elements.stopCapture.addEventListener('click', () => stopCapture('stopped'))
elements.revokeControl.addEventListener('click', () => {
  sendJson({ type: 'control.revoke', reason: 'host_revoked' })
})
elements.refreshPermissions.addEventListener('click', () => void refreshPermissions())
elements.promptAccessibility.addEventListener('click', async () => {
  try {
    lastPermissions = await bridge.promptAccessibility()
    renderPermissions()
    sendHostStatus('accessibility permission prompt requested')
  } catch (error) {
    appendLog(`prompt accessibility failed: ${error instanceof Error ? error.message : String(error)}`)
  }
})
elements.openScreenSettings.addEventListener('click', () => {
  void bridge.openPermissionSettings('screen').catch((error) => appendLog(`open settings failed: ${error.message}`))
})
elements.openAccessibilitySettings.addEventListener('click', () => {
  void bridge.openPermissionSettings('accessibility').catch((error) => appendLog(`open settings failed: ${error.message}`))
})

window.addEventListener('beforeunload', () => {
  releaseRemoteKeys()
  stopCapture('window closed')
})
window.addEventListener('blur', () => {
  releaseRemoteKeys()
})

setInterval(() => {
  const now = performance.now()
  const elapsed = Math.max(1, now - capture.fpsWindowStartedAt)
  if (capture.running) {
    capture.currentFps = (capture.fpsFrameCount * 1000) / elapsed
    capture.fpsFrameCount = 0
    capture.fpsWindowStartedAt = now
    sendHostStatus('streaming')
  }
  renderCaptureUi()
}, 500)

renderCaptureUi()
renderInputStats()
renderLease()
renderPermissions()
