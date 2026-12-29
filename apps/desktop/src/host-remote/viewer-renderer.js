import { decodeFrameEnvelope, parseInputEvent } from './protocol.mjs'

const SAMPLE_LIMIT = 60

const params = new URLSearchParams(window.location.search)
const wsUrl = params.get('wsUrl') || ''
const sessionId = params.get('sessionId') || ''
const token = params.get('token') || ''

const byId = (id) => document.getElementById(id)

const elements = {
  wsStatus: byId('ws-status'),
  hostBadge: byId('host-badge'),
  leaseBadge: byId('lease-badge'),
  viewerId: byId('viewer-id'),
  controllerId: byId('controller-id'),
  leaseReason: byId('lease-reason'),
  requestControl: byId('request-control'),
  releaseControl: byId('release-control'),
  controlHint: byId('control-hint'),
  stage: byId('stage'),
  canvas: byId('canvas'),
  stageEmpty: byId('stage-empty'),
  streamResolution: byId('stream-resolution'),
  streamFps: byId('stream-fps'),
  streamBitrate: byId('stream-bitrate'),
  streamDropped: byId('stream-dropped'),
  streamEncode: byId('stream-encode'),
  streamRender: byId('stream-render'),
  streamE2e: byId('stream-e2e'),
  streamRtt: byId('stream-rtt'),
  streamErrors: byId('stream-errors'),
  hostCapture: byId('host-capture'),
  hostPermissions: byId('host-permissions'),
  hostMessage: byId('host-message'),
}

if (!wsUrl || !sessionId || !token) {
  elements.controlHint.textContent = 'viewer session parameters missing'
  throw new Error('viewer remote spike cannot start without session parameters')
}

const canvas = elements.canvas
const ctx = canvas.getContext('2d', { alpha: false })
const pendingPings = new Map()
const pressedKeys = new Set()
const pressedButtons = new Map()

let ws = null
let viewerId = null
let lease = null
let hostConnected = false
let viewerCount = 0
let videoConfig = null
let lastHostStatus = null
let lastFrameHeader = null
let pendingFrame = null
let rendering = false
let moveRaf = 0
let pendingMove = null
let lastPointer = { x: 0.5, y: 0.5 }

const stats = {
  received: 0,
  rendered: 0,
  dropped: 0,
  decodeErrors: 0,
  bytes: 0,
  tickFrames: 0,
  tickBytes: 0,
  lastTickAt: performance.now(),
  currentFps: 0,
  currentKbps: 0,
  encodeSamples: [],
  renderSamples: [],
  e2eSamples: [],
  rttSamples: [],
}

const pushSample = (samples, value) => {
  if (!Number.isFinite(value)) {
    return
  }
  samples.push(value)
  if (samples.length > SAMPLE_LIMIT) {
    samples.splice(0, samples.length - SAMPLE_LIMIT)
  }
}

const summarize = (samples) => {
  if (!samples.length) {
    return null
  }
  const sorted = [...samples].sort((left, right) => left - right)
  const at = (ratio) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))]
  return {
    avg: samples.reduce((sum, value) => sum + value, 0) / samples.length,
    p50: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
  }
}

const formatMsSummary = (samples) => {
  const summary = summarize(samples)
  if (!summary) {
    return '-'
  }
  return `p50 ${summary.p50.toFixed(1)} / p95 ${summary.p95.toFixed(1)}`
}

const setBadge = (element, label, tone) => {
  element.textContent = label
  element.className = `badge ${tone}`
}

const setHint = (text) => {
  elements.controlHint.textContent = text
}

const isControlling = () => Boolean(viewerId && lease?.controllerId === viewerId)

const sendJson = (payload) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return false
  }
  try {
    ws.send(JSON.stringify(payload))
    return true
  } catch (error) {
    setHint(`Send failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

const sendInput = (event) => {
  if (!isControlling() || !ws || ws.readyState !== WebSocket.OPEN) {
    return false
  }
  const normalized = parseInputEvent(event)
  if (!normalized) {
    return false
  }
  try {
    ws.send(JSON.stringify({ type: 'input.event', event: normalized }))
    return true
  } catch {
    return false
  }
}

const releaseLocalPressedInputs = (sendUpEvents) => {
  const keys = [...pressedKeys]
  pressedKeys.clear()
  const buttons = [...pressedButtons.values()]
  pressedButtons.clear()
  if (!sendUpEvents) {
    return
  }
  for (const code of keys) {
    sendInput({
      kind: 'key',
      action: 'up',
      code,
      key: '',
      repeat: false,
      modifiers: { alt: false, ctrl: false, meta: false, shift: false },
    })
  }
  for (const button of buttons) {
    sendInput({
      kind: 'pointer.button',
      button,
      action: 'up',
      ...lastPointer,
    })
  }
}

const renderLeaseUi = () => {
  const controllerId = lease?.controllerId ?? null
  const controlling = isControlling()
  elements.viewerId.textContent = viewerId || '-'
  elements.controllerId.textContent = controllerId || 'none'
  elements.leaseReason.textContent = lease?.reason || '-'
  if (!controllerId) {
    setBadge(elements.leaseBadge, 'no control', 'warn')
  } else if (controlling) {
    setBadge(elements.leaseBadge, 'you control', 'ok')
  } else {
    setBadge(elements.leaseBadge, `${controllerId} controls`, 'warn')
  }
  const wsOpen = Boolean(ws && ws.readyState === WebSocket.OPEN)
  elements.requestControl.disabled = !wsOpen || controlling
  elements.releaseControl.disabled = !wsOpen || !controlling
  canvas.classList.toggle('controlling', controlling)
}

const renderHostUi = () => {
  if (hostConnected) {
    setBadge(elements.hostBadge, `host online (${viewerCount} viewer${viewerCount === 1 ? '' : 's'})`, 'ok')
  } else {
    setBadge(elements.hostBadge, 'host offline', 'warn')
  }
  if (!lastHostStatus) {
    elements.hostCapture.textContent = '-'
    elements.hostPermissions.textContent = '-'
    elements.hostMessage.textContent = '-'
    return
  }
  elements.hostCapture.textContent = lastHostStatus.captureActive
    ? `${lastHostStatus.width || '?'}x${lastHostStatus.height || '?'} @ ${(lastHostStatus.fps || 0).toFixed(1)} fps`
    : 'not capturing'
  elements.hostPermissions.textContent = lastHostStatus.permissions
    ? `screen: ${lastHostStatus.permissions.screenRecording || 'unknown'} / accessibility: ${lastHostStatus.permissions.accessibility ? 'yes' : 'no'}`
    : '-'
  elements.hostMessage.textContent = lastHostStatus.message || '-'
}

const renderStreamUi = () => {
  elements.streamResolution.textContent = lastFrameHeader
    ? `${lastFrameHeader.width}x${lastFrameHeader.height} (${lastFrameHeader.codec})`
    : videoConfig
      ? `${videoConfig.width}x${videoConfig.height} (${videoConfig.codec})`
      : '-'
  elements.streamFps.textContent = `${stats.currentFps.toFixed(1)} / ${stats.rendered}`
  elements.streamBitrate.textContent = `${stats.currentKbps.toFixed(0)} kbps`
  elements.streamDropped.textContent = String(stats.dropped)
  elements.streamEncode.textContent = formatMsSummary(stats.encodeSamples)
  elements.streamRender.textContent = formatMsSummary(stats.renderSamples)
  elements.streamE2e.textContent = formatMsSummary(stats.e2eSamples)
  elements.streamRtt.textContent = formatMsSummary(stats.rttSamples)
  elements.streamErrors.textContent = String(stats.decodeErrors)
}

const layoutCanvas = () => {
  if (!canvas.width || !canvas.height) {
    return
  }
  const availableWidth = Math.max(1, elements.stage.clientWidth)
  const availableHeight = Math.max(1, elements.stage.clientHeight)
  const scale = Math.min(availableWidth / canvas.width, availableHeight / canvas.height)
  canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`
  canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`
}

const applyLeaseState = (nextLease, reasonOverride) => {
  const wasControlling = isControlling()
  lease = nextLease ? { ...nextLease, ...(reasonOverride ? { reason: reasonOverride } : {}) } : null
  const nowControlling = isControlling()
  if (wasControlling && !nowControlling) {
    releaseLocalPressedInputs(false)
    canvas.blur()
    setHint(lease?.controllerId ? `Control moved to ${lease.controllerId}.` : 'Control released.')
  } else if (!wasControlling && nowControlling) {
    canvas.focus()
    setHint('You have control. Pointer, wheel and keyboard input are live.')
  } else if (!nowControlling) {
    const controller = lease?.controllerId
    setHint(controller ? `${controller} holds control.` : 'No one holds control. Request control to interact.')
  }
  renderLeaseUi()
}

const handleHostMessage = (message) => {
  if (!message || typeof message !== 'object') {
    return
  }

  if (message.type === 'session.welcome') {
    viewerId = message.viewerId || null
    hostConnected = message.hostConnected === true
    viewerCount = message.viewerCount ?? 0
    applyLeaseState(message.lease)
    renderHostUi()
    setBadge(elements.wsStatus, 'relay online', 'ok')
    return
  }

  if (message.type === 'session.state') {
    hostConnected = message.hostConnected === true
    viewerCount = message.viewerCount ?? 0
    applyLeaseState(message.lease)
    renderHostUi()
    return
  }

  if (message.type === 'lease.state') {
    applyLeaseState(message, message.reason)
    return
  }

  if (message.type === 'control.result') {
    if (message.action === 'request' && message.granted !== true) {
      setHint(message.reason === 'held_by_other'
        ? 'Request denied: another viewer holds control.'
        : `Request denied: ${message.reason || 'unknown reason'}`)
    } else if (message.action === 'release' && message.released !== true) {
      setHint('Release ignored: you were not the controller.')
    }
    return
  }

  if (message.type === 'video.config') {
    videoConfig = message
    renderStreamUi()
    layoutCanvas()
    return
  }

  if (message.type === 'host.status') {
    lastHostStatus = message
    renderHostUi()
    return
  }

  if (message.type === 'latency.pong') {
    const sentAt = pendingPings.get(message.pingId)
    if (sentAt) {
      pendingPings.delete(message.pingId)
      pushSample(stats.rttSamples, Math.max(0, Date.now() - sentAt))
      renderStreamUi()
    }
    return
  }

  if (message.type === 'input.rejected') {
    if (message.reason === 'no_control_lease') {
      setHint('Input rejected: no control lease.')
    } else if (message.reason === 'invalid_input_event') {
      setHint('Input rejected: invalid input event.')
    }
  }
}

const renderNextFrame = async () => {
  if (rendering) {
    return
  }
  rendering = true
  try {
    while (pendingFrame) {
      const frame = pendingFrame
      pendingFrame = null
      const { header, payload } = frame
      const startedAt = performance.now()
      try {
        const bitmap = await createImageBitmap(new Blob([payload], { type: 'image/jpeg' }))
        if (canvas.width !== header.width || canvas.height !== header.height) {
          canvas.width = header.width
          canvas.height = header.height
          layoutCanvas()
        }
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        bitmap.close?.()
        const renderMs = Math.max(0, performance.now() - startedAt)
        const e2eMs = Math.max(0, Date.now() - header.capturedAtMs)
        lastFrameHeader = header
        stats.rendered += 1
        stats.tickFrames += 1
        pushSample(stats.encodeSamples, header.encodeMs)
        pushSample(stats.renderSamples, renderMs)
        pushSample(stats.e2eSamples, e2eMs)
        elements.stageEmpty.classList.add('hidden')
        renderStreamUi()
      } catch (error) {
        stats.decodeErrors += 1
        renderStreamUi()
      }
    }
  } finally {
    rendering = false
    if (pendingFrame) {
      void renderNextFrame()
    }
  }
}

const handleBinaryFrame = (data) => {
  let bytes
  if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data)
  } else if (data instanceof Uint8Array) {
    bytes = data
  } else {
    return
  }
  const decoded = decodeFrameEnvelope(bytes)
  if (!decoded || decoded.header.sessionId !== sessionId) {
    return
  }
  stats.received += 1
  stats.bytes += decoded.payload.byteLength
  stats.tickBytes += decoded.payload.byteLength
  if (pendingFrame) {
    stats.dropped += 1
  }
  pendingFrame = decoded
  void renderNextFrame()
}

const getNormalizedPoint = (event) => {
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) {
    return null
  }
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  }
}

const flushPendingPointerMove = () => {
  moveRaf = 0
  if (!pendingMove) {
    return
  }
  const point = pendingMove
  pendingMove = null
  sendInput({ kind: 'pointer.move', x: point.x, y: point.y })
}

const isEditableTarget = (target) => (
  target instanceof HTMLElement
  && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
)

const pointerButtonName = (button) => {
  if (button === 0) return 'left'
  if (button === 1) return 'middle'
  if (button === 2) return 'right'
  return null
}

const finishPointerButton = (event) => {
  const button = pressedButtons.get(event.pointerId)
  if (!button) {
    return
  }
  pressedButtons.delete(event.pointerId)
  if (!isControlling()) {
    return
  }
  event.preventDefault()
  sendInput({
    kind: 'pointer.button',
    button,
    action: 'up',
    ...lastPointer,
  })
}

ws = new WebSocket(`${wsUrl}?role=viewer&session=${encodeURIComponent(sessionId)}&token=${encodeURIComponent(token)}`)
ws.binaryType = 'arraybuffer'

ws.addEventListener('open', () => {
  setBadge(elements.wsStatus, 'relay online', 'ok')
  renderLeaseUi()
})

ws.addEventListener('message', (event) => {
  if (typeof event.data === 'string') {
    let message
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    handleHostMessage(message)
    return
  }
  handleBinaryFrame(event.data)
})

ws.addEventListener('error', () => {
  setBadge(elements.wsStatus, 'relay error', 'bad')
  setHint('Relay websocket error.')
})

ws.addEventListener('close', (event) => {
  setBadge(elements.wsStatus, 'relay closed', 'bad')
  hostConnected = false
  applyLeaseState(null)
  renderHostUi()
  renderLeaseUi()
  setHint(`Relay websocket closed (${event.code}${event.reason ? ` ${event.reason}` : ''}).`)
})

elements.requestControl.addEventListener('click', () => {
  if (sendJson({ type: 'control.request' })) {
    setHint('Requesting control...')
  }
})

elements.releaseControl.addEventListener('click', () => {
  releaseLocalPressedInputs(true)
  if (sendJson({ type: 'control.release' })) {
    setHint('Releasing control...')
  }
})

canvas.addEventListener('pointermove', (event) => {
  const point = getNormalizedPoint(event)
  if (!point) {
    return
  }
  lastPointer = point
  if (!isControlling()) {
    return
  }
  pendingMove = point
  if (!moveRaf) {
    moveRaf = requestAnimationFrame(flushPendingPointerMove)
  }
})

canvas.addEventListener('pointerdown', (event) => {
  if (!isControlling()) {
    setHint('Request control before interacting with the remote screen.')
    return
  }
  const point = getNormalizedPoint(event)
  if (!point) {
    return
  }
  lastPointer = point
  const button = pointerButtonName(event.button)
  if (!button) {
    return
  }
  event.preventDefault()
  canvas.focus()
  try {
    canvas.setPointerCapture(event.pointerId)
  } catch {
    // Pointer capture is best-effort.
  }
  pressedButtons.set(event.pointerId, button)
  sendInput({
    kind: 'pointer.button',
    button,
    action: 'down',
    ...point,
  })
})

canvas.addEventListener('pointerup', finishPointerButton)
canvas.addEventListener('pointercancel', finishPointerButton)
canvas.addEventListener('contextmenu', (event) => {
  if (isControlling()) {
    event.preventDefault()
  }
})

canvas.addEventListener('wheel', (event) => {
  if (!isControlling()) {
    return
  }
  event.preventDefault()
  const point = getNormalizedPoint(event)
  if (point) {
    lastPointer = point
  }
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
  const clamp = (value) => Math.max(-10000, Math.min(10000, value * scale))
  sendInput({
    kind: 'wheel',
    deltaX: clamp(event.deltaX),
    deltaY: clamp(event.deltaY),
    ...lastPointer,
  })
}, { passive: false })

window.addEventListener('keydown', (event) => {
  if (!isControlling() || !event.code) {
    return
  }
  if (isEditableTarget(event.target)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  pressedKeys.add(event.code)
  sendInput({
    kind: 'key',
    action: 'down',
    code: event.code,
    key: event.key,
    repeat: event.repeat,
    modifiers: {
      alt: event.altKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    },
  })
}, { capture: true })

window.addEventListener('keyup', (event) => {
  if (!event.code) {
    return
  }
  pressedKeys.delete(event.code)
  if (!isControlling()) {
    return
  }
  if (isEditableTarget(event.target)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  sendInput({
    kind: 'key',
    action: 'up',
    code: event.code,
    key: event.key,
    repeat: false,
    modifiers: {
      alt: event.altKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    },
  })
}, { capture: true })

window.addEventListener('blur', () => {
  if (pendingMove) {
    pendingMove = null
  }
  releaseLocalPressedInputs(true)
})

window.addEventListener('resize', layoutCanvas)

setInterval(() => {
  if (ws && ws.readyState === WebSocket.OPEN && isControlling()) {
    sendJson({ type: 'lease.heartbeat' })
  }
}, 5000)

setInterval(() => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return
  }
  const pingId = `ping-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  pendingPings.set(pingId, Date.now())
  if (pendingPings.size > 8) {
    const oldest = pendingPings.keys().next().value
    pendingPings.delete(oldest)
  }
  sendJson({ type: 'latency.ping', pingId })
}, 1000)

setInterval(() => {
  const now = performance.now()
  const elapsedSeconds = Math.max(0.001, (now - stats.lastTickAt) / 1000)
  stats.currentFps = stats.tickFrames / elapsedSeconds
  stats.currentKbps = (stats.tickBytes * 8 / 1000) / elapsedSeconds
  stats.tickFrames = 0
  stats.tickBytes = 0
  stats.lastTickAt = now
  if (!isControlling()) {
    renderLeaseUi()
  }
  renderStreamUi()
}, 500)

requestAnimationFrame(layoutCanvas)
renderStreamUi()
renderHostUi()
renderLeaseUi()
