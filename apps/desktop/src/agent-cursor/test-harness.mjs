// [INPUT]: Offline test configuration (fake Electron display geometry, loopback port 0, scripted SSE drafts).
// [OUTPUT]: In-memory fake Electron windows, real overlay controller instance, real loopback SSE fixture server, and polling helpers for isolated tests.
// [POS]: Test-only harness for worker bridge/integration tests; never touches real Electron windows, input devices, permissions or a real worker.

import { EventEmitter } from 'node:events'
import http from 'node:http'

import { createAgentCursorOverlay } from './controller.mjs'

export const DEFAULT_DISPLAYS = Object.freeze([
  Object.freeze({ id: 2, bounds: Object.freeze({ x: -900, y: -120, width: 640, height: 400 }), scaleFactor: 2 }),
  Object.freeze({ id: 1, bounds: Object.freeze({ x: 0, y: 0, width: 720, height: 440 }), scaleFactor: 2 }),
])

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const waitFor = async (predicate, { timeoutMs = 2_000, intervalMs = 5, label = 'condition' } = {}) => {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await delay(intervalMs)
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super()
    this.sent = []
  }

  setWindowOpenHandler() {}

  send(channel, frame) {
    this.sent.push({ channel, frame: structuredClone(frame) })
  }
}

export class FakeBrowserWindow extends EventEmitter {
  static instances = []

  constructor(options) {
    super()
    FakeBrowserWindow.instances.push(this)
    this.options = options
    this.webContents = new FakeWebContents()
    this.visible = false
    this.destroyed = false
    this.hideCount = 0
  }

  setIgnoreMouseEvents() {}

  setAlwaysOnTop() {}

  setVisibleOnAllWorkspaces() {}

  setFocusable() {}

  setSkipTaskbar() {}

  loadFile() {
    this.webContents.emit('did-finish-load')
    return Promise.resolve()
  }

  showInactive() {
    if (this.destroyed) throw new Error('window destroyed')
    this.visible = true
  }

  hide() {
    this.visible = false
    this.hideCount += 1
  }

  isDestroyed() {
    return this.destroyed
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.visible = false
    this.emit('closed')
  }
}

class FakeScreen extends EventEmitter {
  constructor(displays) {
    super()
    this.displays = displays
  }

  getAllDisplays() {
    return this.displays.map((display) => ({ ...display, bounds: { ...display.bounds } }))
  }
}

class FakeApp extends EventEmitter {}

const makeOverlaySession = () => ({
  setPermissionRequestHandler() {},
  setPermissionCheckHandler() {},
  setDevicePermissionHandler() {},
  webRequest: { onBeforeRequest() {} },
})

export const createTestOverlay = ({
  displays = DEFAULT_DISPLAYS,
  platform = 'darwin',
  logger = { warn() {} },
  overlayIdleMs = 60_000,
  stateOptions = {},
} = {}) => {
  FakeBrowserWindow.instances = []
  const screen = new FakeScreen(displays.map((display) => ({ ...display, bounds: { ...display.bounds } })))
  const app = new FakeApp()
  const overlay = createAgentCursorOverlay({
    platform,
    app,
    screen,
    BrowserWindow: FakeBrowserWindow,
    overlaySession: makeOverlaySession(),
    preloadPath: '/fake/preload.cjs',
    rendererPath: '/fake/renderer/index.html',
    overlayIdleMs,
    stateOptions,
    logger,
  })
  return { overlay, screen, app, windows: () => FakeBrowserWindow.instances }
}

export const buildWorkerEvent = (overrides = {}) => {
  const { kind = 'cursor', sessionId = 'run-1', ...rest } = overrides
  const base = {
    v: 1,
    kind,
    origin: 'native-action',
    authoritative: true,
    sessionId,
    emittedAt: Date.now(),
  }
  if (kind === 'cursor' || kind === 'click') {
    base.actor = { actorType: 'bot', id: 'bot-1', name: 'Wemux' }
    base.point = { space: 'desktop-logical', x: 250, y: 155, displayId: '1' }
  }
  if (kind === 'click') base.click = { button: 'left', count: 1 }
  return { ...base, ...rest }
}

const singleHeader = (headers, name) => {
  const value = headers[name]
  if (value === undefined) return { present: false, value: '' }
  if (Array.isArray(value)) return value.length === 1 ? { present: true, value: value[0] } : { present: true, invalid: true }
  return typeof value === 'string' ? { present: true, value } : { present: true, invalid: true }
}

/** Mirror the worker trusted-subscriber gate: loopback Host, Accept SSE, no browser origin/fetch metadata. */
const authorizeSseRequest = (request, localPort) => {
  if (request.method !== 'GET') return { allowed: false, status: 405, code: 'method_not_allowed' }
  const remote = request.socket.remoteAddress ?? ''
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return { allowed: false, status: 403, code: 'non_loopback_remote' }
  const host = singleHeader(request.headers, 'host')
  const allowedHosts = new Set([`127.0.0.1:${localPort}`, `localhost:${localPort}`, `[::1]:${localPort}`])
  if (!host.present || host.invalid || !allowedHosts.has(host.value.trim().toLowerCase())) {
    return { allowed: false, status: 403, code: 'invalid_host' }
  }
  if (singleHeader(request.headers, 'origin').present) return { allowed: false, status: 403, code: 'forbidden_origin' }
  if (singleHeader(request.headers, 'referer').present) return { allowed: false, status: 403, code: 'forbidden_referer' }
  for (const header of ['sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user']) {
    if (singleHeader(request.headers, header).present) return { allowed: false, status: 403, code: 'forbidden_fetch_metadata' }
  }
  const mode = singleHeader(request.headers, 'sec-fetch-mode')
  if (mode.present && (mode.invalid || mode.value.trim().toLowerCase() !== 'cors')) {
    return { allowed: false, status: 403, code: 'forbidden_fetch_metadata' }
  }
  const accept = singleHeader(request.headers, 'accept')
  const acceptsSse = accept.present && !accept.invalid
    && accept.value.split(',').map((entry) => entry.split(';', 1)[0]?.trim().toLowerCase()).includes('text/event-stream')
  if (!acceptsSse) return { allowed: false, status: 406, code: 'unsupported_accept' }
  return { allowed: true }
}

/** Real loopback HTTP SSE server fixture with worker-shaped trusted-subscriber auth and no replay. */
export const startWorkerSseServer = async ({ authRejected = false, authRejectedStatus = 403 } = {}) => {
  const clients = new Set()
  const requests = []
  let seq = 0
  let port = 0
  let connections = 0
  let rejectSubscriptions = authRejected
  let rejectStatus = authRejectedStatus
  const server = http.createServer((request, response) => {
    const auth = authorizeSseRequest(request, port)
    requests.push({
      method: request.method,
      url: request.url,
      headers: { ...request.headers },
      remoteAddress: request.socket.remoteAddress,
      auth: auth.allowed ? 'accepted' : auth.code,
    })
    if (!auth.allowed) {
      response.writeHead(auth.status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ message: auth.code, code: auth.code }))
      return
    }
    if (rejectSubscriptions) {
      response.writeHead(rejectStatus, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ message: 'auth rejected by fixture', code: 'forbidden_origin' }))
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method !== 'GET' || url.pathname !== '/api/host/action-events') {
      response.writeHead(404, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ message: 'not found' }))
      return
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write(`event: ready\ndata: ${JSON.stringify({ v: 1, seq })}\n\n`)
    clients.add(response)
    connections += 1
    const cleanup = () => clients.delete(response)
    request.once('close', cleanup)
    response.once('close', cleanup)
    response.once('error', cleanup)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port

  const write = (text) => {
    for (const response of [...clients]) {
      try {
        response.write(text)
      } catch {
        clients.delete(response)
      }
    }
  }

  return {
    server,
    port,
    requests,
    get connections() {
      return connections
    },
    get clientCount() {
      return clients.size
    },
    get seq() {
      return seq
    },
    setSeq(value) {
      seq = value
    },
    setAuthRejected(value, status = 403) {
      rejectSubscriptions = value === true
      rejectStatus = status
    },
    publish(draft = {}) {
      let eventSeq
      if (draft.seq !== undefined) {
        eventSeq = draft.seq
      } else {
        seq += 1
        eventSeq = seq
      }
      const kind = draft.kind ?? 'cursor'
      const payload = {
        v: 1,
        kind,
        origin: 'native-action',
        authoritative: true,
        sessionId: 'run-1',
        emittedAt: Date.now(),
        ...(kind === 'cursor' || kind === 'click' ? { actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux' } } : {}),
        ...draft,
        seq: eventSeq,
      }
      write(`event: computer.action\ndata: ${JSON.stringify(payload)}\n\n`)
      return payload
    },
    writeRaw(text) {
      write(text)
    },
    dropClients() {
      for (const response of [...clients]) {
        clients.delete(response)
        response.destroy()
      }
    },
    async close() {
      for (const response of [...clients]) {
        clients.delete(response)
        response.destroy()
      }
      await new Promise((resolve) => server.close(resolve))
    },
  }
}
