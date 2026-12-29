// [INPUT]: Validated loopback worker port, trusted Node fetch, and an AbortSignal; worker SSE bytes from GET /api/host/action-events.
// [OUTPUT]: Ready baseline and sanitized Agent Cursor v1 events; rejects redirects, auth failures (403/405/406 without downgrade), non-SSE responses, URL drift, non-monotonic sequences, and text-bearing fields.
// [POS]: Desktop main-process transport boundary between the local worker action stream and the overlay event gate (never renderer/web input).
// [PROTOCOL]: Update README.md when the worker SSE wire contract changes.

export const WORKER_ACTION_EVENTS_PATH = '/api/host/action-events'
export const WORKER_ACTION_EVENT_NAME = 'computer.action'
export const WORKER_ACTION_READY_EVENT_NAME = 'ready'
export const WORKER_ACTION_PROTOCOL_VERSION = 1

const MAX_PORT = 65535
const MAX_SESSION_ID = 128
const MAX_ACTOR_ID = 128
const MAX_DISPLAY_ID = 128
const MAX_SSE_LINE = 8 * 1024
const MAX_SSE_BUFFER = 32 * 1024
const MAX_DATA_LINES = 256
const WIRE_KINDS = new Set(['cursor', 'click', 'idle', 'stop'])
// Worker trusted-subscriber gate answers 403 (host/origin/fetch metadata), 405 (method) or 406 (accept).
const AUTH_REJECTED_STATUSES = new Set([401, 403, 405, 406])

export class WorkerStreamError extends Error {
  constructor(code) {
    super(code)
    this.name = 'WorkerStreamError'
    this.code = code
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

/** Build the only URL the desktop will ever open for local action events: literal loopback IP + validated port. */
export const buildWorkerActionEventsUrl = (port) => {
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) return null
  return `http://127.0.0.1:${port}${WORKER_ACTION_EVENTS_PATH}`
}

/**
 * Project a wire-compatible worker event down to the fields the overlay needs. Authority markers are
 * preserved verbatim (never invented here) so synthetic/demo events still fail the overlay gate.
 * Text-bearing and unrelated fields (input, chars, window titles, targets, request/workspace ids,
 * outcome, stopReason, computerId, at) are never forwarded.
 */
export const sanitizeWorkerActionEvent = (raw) => {
  if (!isRecord(raw)) return null
  if (raw.v !== WORKER_ACTION_PROTOCOL_VERSION) return null
  if (!WIRE_KINDS.has(raw.kind)) return null
  if (typeof raw.sessionId !== 'string' || !raw.sessionId.trim() || raw.sessionId.length > MAX_SESSION_ID) return null
  if (!Number.isInteger(raw.seq) || raw.seq < 1) return null
  if (!isFiniteNumber(raw.emittedAt) || raw.emittedAt <= 0) return null

  const event = {
    v: WORKER_ACTION_PROTOCOL_VERSION,
    kind: raw.kind,
    sessionId: raw.sessionId.trim(),
    seq: raw.seq,
    emittedAt: raw.emittedAt,
  }
  // Any demo marker other than an explicit false is kept as demo:true so the production gate rejects it.
  if (raw.demo !== undefined && raw.demo !== false) event.demo = true
  if (typeof raw.origin === 'string') event.origin = raw.origin
  if (typeof raw.authoritative === 'boolean') event.authoritative = raw.authoritative

  if (raw.kind !== 'cursor' && raw.kind !== 'click') return event

  if (!isRecord(raw.point)) return null
  const { space, x, y } = raw.point
  if (typeof space !== 'string' || !isFiniteNumber(x) || !isFiniteNumber(y)) return null
  const point = { space, x, y }
  if (raw.point.displayId !== undefined) {
    if (typeof raw.point.displayId !== 'string' || raw.point.displayId.length > MAX_DISPLAY_ID) return null
    point.displayId = raw.point.displayId
  }
  event.point = point

  if (isRecord(raw.actor)) {
    const actor = {}
    if (typeof raw.actor.actorType === 'string') actor.actorType = raw.actor.actorType
    if (typeof raw.actor.id === 'string' && raw.actor.id.length <= MAX_ACTOR_ID) actor.id = raw.actor.id
    if (typeof raw.actor.name === 'string') actor.name = raw.actor.name
    event.actor = actor
  }

  if (raw.kind === 'click' && isRecord(raw.click)) {
    const click = {}
    if (typeof raw.click.button === 'string') click.button = raw.click.button
    if (typeof raw.click.count === 'number') click.count = raw.click.count
    event.click = click
  }

  return event
}

/**
 * Incremental SSE parser for the worker action stream. The first dispatched event must be
 * `ready {v:1, seq}`; later `computer.action` events must advance seq by exactly one. Events at or
 * below the last accepted seq are dropped as stale/out-of-order (never drawn); gaps fail closed.
 */
export const createWorkerSseParser = (handlers = {}) => {
  let started = false
  let lastSeq = -1
  let staleDropped = 0
  let unknownEvents = 0
  let buffer = ''
  let eventName = ''
  let dataLines = []

  const fail = (code) => {
    throw new WorkerStreamError(code)
  }

  const resetEvent = () => {
    eventName = ''
    dataLines = []
  }

  const dispatch = () => {
    const name = eventName || 'message'
    const hasData = dataLines.length > 0
    const data = dataLines.join('\n')
    resetEvent()
    if (!hasData) return

    if (!started) {
      if (name !== WORKER_ACTION_READY_EVENT_NAME) fail('missing-ready')
      let parsed
      try {
        parsed = JSON.parse(data)
      } catch {
        fail('invalid-ready')
      }
      if (!isRecord(parsed) || parsed.v !== WORKER_ACTION_PROTOCOL_VERSION || !Number.isInteger(parsed.seq) || parsed.seq < 0) {
        fail('invalid-ready')
      }
      started = true
      lastSeq = parsed.seq
      handlers.onReady?.({ v: WORKER_ACTION_PROTOCOL_VERSION, seq: parsed.seq })
      return
    }

    if (name === WORKER_ACTION_READY_EVENT_NAME) fail('duplicate-ready')
    if (name !== WORKER_ACTION_EVENT_NAME) {
      unknownEvents += 1
      return
    }

    let raw
    try {
      raw = JSON.parse(data)
    } catch {
      fail('invalid-json')
    }
    if (!isRecord(raw) || raw.v !== WORKER_ACTION_PROTOCOL_VERSION) fail('invalid-event')
    if (!Number.isInteger(raw.seq) || raw.seq < 1) fail('invalid-event')
    if (raw.seq <= lastSeq) {
      staleDropped += 1
      handlers.onStale?.(raw.seq)
      return
    }
    if (raw.seq !== lastSeq + 1) fail('seq-gap')
    const event = sanitizeWorkerActionEvent(raw)
    if (!event) fail('invalid-event')
    lastSeq = raw.seq
    handlers.onEvent?.(event)
  }

  const feedLine = (line) => {
    if (line === '') {
      dispatch()
      return
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') {
      eventName = value
    } else if (field === 'data') {
      dataLines.push(value)
      if (dataLines.length > MAX_DATA_LINES) fail('sse-too-large')
    }
  }

  return {
    push(chunk) {
      if (typeof chunk !== 'string') fail('invalid-chunk')
      buffer += chunk
      if (buffer.length > MAX_SSE_BUFFER) fail('sse-too-large')
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline === -1) break
        let line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line.length > MAX_SSE_LINE) fail('sse-too-large')
        feedLine(line)
      }
    },
    end() {
      if (buffer.length > 0) {
        const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer
        buffer = ''
        if (line.length > MAX_SSE_LINE) fail('sse-too-large')
        feedLine(line)
      }
      if (dataLines.length > 0 || eventName) fail('truncated-event')
    },
    getState: () => ({ started, lastSeq, staleDropped, unknownEvents }),
  }
}

const verifyResponse = (response, expectedUrl) => {
  if (!response || typeof response !== 'object') throw new WorkerStreamError('invalid-response')
  if (response.type === 'opaqueredirect' || response.redirected === true) throw new WorkerStreamError('redirect-refused')
  if (Number.isInteger(response.status) && response.status >= 300 && response.status < 400) {
    throw new WorkerStreamError('redirect-refused')
  }
  if (AUTH_REJECTED_STATUSES.has(response.status)) throw new WorkerStreamError('auth-rejected')
  if (response.status !== 200) throw new WorkerStreamError('http-status')
  if (response.url && response.url !== expectedUrl) throw new WorkerStreamError('url-drift')
  const contentType = typeof response.headers?.get === 'function' ? response.headers.get('content-type') ?? '' : ''
  if (contentType.split(';', 1)[0].trim().toLowerCase() !== 'text/event-stream') {
    throw new WorkerStreamError('invalid-content-type')
  }
  if (!response.body || typeof response.body.getReader !== 'function') throw new WorkerStreamError('missing-body')
}

/** Open the loopback SSE stream once, validate its envelope and feed parsed events to handlers. */
export const openWorkerActionEventStream = async ({
  port,
  fetchImpl,
  signal,
  onOpen,
  onReady,
  onEvent,
  onStale,
} = {}) => {
  const url = buildWorkerActionEventsUrl(port)
  if (!url) throw new WorkerStreamError('invalid-port')
  const fetchFn = fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') throw new WorkerStreamError('fetch-unavailable')

  let response
  try {
    // Trusted subscriber shape: literal loopback IP, Host auto-set by Node fetch to 127.0.0.1:<port>,
    // Accept text/event-stream, Node's single Sec-Fetch-Mode: cors, and no Origin/Referer/cookies/auth.
    response = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      redirect: 'manual',
      signal,
    })
  } catch (error) {
    if (signal?.aborted) return { reason: 'aborted' }
    throw error
  }
  verifyResponse(response, url)
  onOpen?.()

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const parser = createWorkerSseParser({ onReady, onEvent, onStale })
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      let text
      try {
        text = decoder.decode(value, { stream: true })
      } catch {
        throw new WorkerStreamError('invalid-utf8')
      }
      parser.push(text)
    }
    let tail = ''
    try {
      tail = decoder.decode()
    } catch {
      throw new WorkerStreamError('invalid-utf8')
    }
    if (tail) parser.push(tail)
    parser.end()
    return { reason: signal?.aborted ? 'aborted' : 'ended' }
  } catch (error) {
    try {
      await reader.cancel()
    } catch {
      // Best effort reader teardown.
    }
    if (signal?.aborted) return { reason: 'aborted' }
    if (error instanceof WorkerStreamError) throw error
    throw new WorkerStreamError('stream-lost')
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Reader may already be closed.
    }
  }
}
