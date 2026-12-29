import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildWorkerActionEventsUrl,
  createWorkerSseParser,
  openWorkerActionEventStream,
  sanitizeWorkerActionEvent,
  WorkerStreamError,
} from './worker-event-source.mjs'

const readyFrame = (seq = 0) => `event: ready\ndata: ${JSON.stringify({ v: 1, seq })}\n\n`
const actionFrame = (event) => `event: computer.action\ndata: ${JSON.stringify(event)}\n\n`

const baseEvent = (overrides = {}) => ({
  v: 1,
  kind: 'cursor',
  origin: 'native-action',
  authoritative: true,
  sessionId: 'run-1',
  seq: 1,
  emittedAt: 1_800_000_000_000,
  actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux' },
  point: { space: 'desktop-logical', x: -625, y: 15, displayId: '2' },
  ...overrides,
})

const fakeSseResponse = (text, { headers = { 'content-type': 'text/event-stream; charset=utf-8' }, url, redirected, type } = {}) => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text))
      controller.close()
    },
  })
  const response = new Response(stream, { status: 200, headers })
  if (url !== undefined) Object.defineProperty(response, 'url', { value: url })
  if (redirected !== undefined) Object.defineProperty(response, 'redirected', { value: redirected })
  if (type !== undefined) Object.defineProperty(response, 'type', { value: type })
  return response
}

test('worker action-events URL only targets a validated loopback IP and port', () => {
  assert.equal(buildWorkerActionEventsUrl(48121), 'http://127.0.0.1:48121/api/host/action-events')
  for (const bad of [0, -1, 65536, 1.5, NaN, Infinity, '48121', 'http://127.0.0.1:48121', null, undefined, {}]) {
    assert.equal(buildWorkerActionEventsUrl(bad), null)
  }
})

test('sanitizes worker events to the overlay whitelist and strips every text/window/extra field', () => {
  const raw = baseEvent({
    input: 'press',
    chars: 12,
    at: '2026-12-29T06:00:00.000Z',
    computerId: 'computer-1',
    workspaceId: 'ws-1',
    workspaceSessionId: 'ws-session-1',
    requestId: 'req-1',
    actionId: 'action-1',
    coordinateSpace: 'desktop-logical',
    outcome: 'changed',
    stopReason: 'takeover',
    windowPoint: { x: 10, y: 20 },
    target: {
      windowId: 'window-secret',
      bounds: { x: 10, y: 20, width: 300, height: 200 },
      displayId: '2',
      title: 'Secret Window Title',
    },
    windowTitle: 'Secret Window Title',
    text: 'hunter2 typed text',
    values: ['secret value'],
    screenshot: 'data:image/png;base64,AAAA',
    actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux', email: 'secret@example.com' },
    point: { space: 'desktop-logical', x: -625, y: 15, displayId: '2', title: 'hidden' },
  })
  const sanitized = sanitizeWorkerActionEvent(raw)
  assert.deepEqual(sanitized, {
    v: 1,
    kind: 'cursor',
    sessionId: 'run-1',
    seq: 1,
    emittedAt: 1_800_000_000_000,
    origin: 'native-action',
    authoritative: true,
    point: { space: 'desktop-logical', x: -625, y: 15, displayId: '2' },
    actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux' },
  })
  const serialized = JSON.stringify(sanitized)
  for (const secret of ['press', 'hunter2', 'Secret Window Title', 'window-secret', 'secret value', 'secret@example.com', 'data:image', 'ws-session-1']) {
    assert.equal(serialized.includes(secret), false, `must not forward ${secret}`)
  }
})

test('sanitizer preserves click metadata and non-authoritative markers for the production gate', () => {
  const click = sanitizeWorkerActionEvent(baseEvent({
    kind: 'click',
    click: { button: 'right', count: 2, extra: 'strip-me' },
    point: { space: 'desktop-logical', x: 250, y: 155, displayId: '1' },
  }))
  assert.deepEqual(click.click, { button: 'right', count: 2 })
  assert.deepEqual(click.point, { space: 'desktop-logical', x: 250, y: 155, displayId: '1' })

  const synthetic = sanitizeWorkerActionEvent(baseEvent({
    origin: 'synthetic',
    authoritative: false,
    demo: true,
  }))
  assert.equal(synthetic.origin, 'synthetic')
  assert.equal(synthetic.authoritative, false)
  assert.equal(synthetic.demo, true)

  const demoMarker = sanitizeWorkerActionEvent(baseEvent({ demo: 'yes' }))
  assert.equal(demoMarker.demo, true)
  const noDemo = sanitizeWorkerActionEvent(baseEvent({ demo: false }))
  assert.equal('demo' in noDemo, false)
})

test('idle and stop events keep only lifecycle fields and never carry coordinates or actor data', () => {
  const stop = sanitizeWorkerActionEvent(baseEvent({
    kind: 'stop',
    stopReason: 'approval_revoked',
    point: { space: 'desktop-logical', x: 1, y: 2 },
    input: 'click',
    text: 'hidden',
  }))
  assert.deepEqual(stop, {
    v: 1,
    kind: 'stop',
    sessionId: 'run-1',
    seq: 1,
    emittedAt: 1_800_000_000_000,
    origin: 'native-action',
    authoritative: true,
  })
  const idle = sanitizeWorkerActionEvent(baseEvent({ kind: 'idle' }))
  assert.deepEqual(Object.keys(idle).sort(), ['authoritative', 'emittedAt', 'kind', 'origin', 'seq', 'sessionId', 'v'])
})

test('sanitizer rejects legacy, unknown, and malformed worker envelopes', () => {
  const legacy = {
    version: 1,
    kind: 'cursor',
    seq: 1,
    at: '2026-12-29T06:00:00.000Z',
    computerId: 'computer-1',
    sessionId: 'run-1',
    coordinateSpace: 'desktop-logical',
    point: { x: 10, y: 20 },
  }
  assert.equal(sanitizeWorkerActionEvent(legacy), null, 'legacy events without authority markers are not accepted')
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ v: 2 })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ kind: 'action_end' })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ kind: 'control_lost' })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ kind: 'type' })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ sessionId: '' })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ sessionId: 'x'.repeat(129) })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ seq: 0 })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ seq: 1.5 })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ emittedAt: NaN })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ emittedAt: 0 })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ point: null })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ point: { space: 'desktop-logical', x: Infinity, y: 1 } })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ point: { space: 'desktop-logical', x: 1, y: 1, displayId: 7 } })), null)
  assert.equal(sanitizeWorkerActionEvent(baseEvent({ point: { space: 'desktop-logical', x: 1, y: 1, displayId: 'd'.repeat(129) } })), null)
  assert.equal(sanitizeWorkerActionEvent(null), null)
  assert.equal(sanitizeWorkerActionEvent([]), null)
})

test('SSE parser requires ready first, enforces exact sequence order, and skips comments/unknown events', () => {
  const seen = []
  const readies = []
  const stale = []
  const parser = createWorkerSseParser({ onReady: (value) => readies.push(value), onEvent: (event) => seen.push(event), onStale: (seq) => stale.push(seq) })

  parser.push(': keep-alive\n\n')
  parser.push('event: ready\r\ndata: {"v":1,"seq":10}\r\n\r\n')
  parser.push('event: heartbeat\ndata: {"ignored":true}\n\n')
  parser.push(actionFrame(baseEvent({ seq: 11, kind: 'cursor' })))
  // Duplicate/out-of-order frames at or below lastSeq are dropped, never emitted.
  parser.push(actionFrame(baseEvent({ seq: 11, kind: 'click' })))
  parser.push(actionFrame(baseEvent({ seq: 10, kind: 'click' })))
  parser.push(actionFrame(baseEvent({ seq: 9, kind: 'click' })))
  // Chunk boundaries may split arbitrary lines and events.
  const next = actionFrame(baseEvent({ seq: 12, kind: 'click' }))
  parser.push(next.slice(0, 17))
  parser.push(next.slice(17, 43))
  parser.push(next.slice(43))
  parser.end()

  assert.deepEqual(readies, [{ v: 1, seq: 10 }])
  assert.deepEqual(seen.map((event) => [event.seq, event.kind]), [[11, 'cursor'], [12, 'click']])
  assert.deepEqual(stale, [11, 10, 9])
  assert.deepEqual(parser.getState(), { started: true, lastSeq: 12, staleDropped: 3, unknownEvents: 1 })
})

test('SSE parser fails closed on missing/legacy/duplicate ready, gaps, malformed frames and truncation', () => {
  const expectCode = (frames, code, end = true) => {
    const parser = createWorkerSseParser({ onReady() {}, onEvent() {} })
    assert.throws(() => {
      for (const frame of [].concat(frames)) parser.push(frame)
      if (end) parser.end()
    }, (error) => error instanceof WorkerStreamError && error.code === code)
  }
  const ready = readyFrame(0)
  expectCode(actionFrame(baseEvent()), 'missing-ready')
  expectCode('event: ready\ndata: {"version":1,"seq":0}\n\n', 'invalid-ready')
  expectCode('event: ready\ndata: {"v":2,"seq":0}\n\n', 'invalid-ready')
  expectCode('event: ready\ndata: {"v":1,"seq":-1}\n\n', 'invalid-ready')
  expectCode([ready, ready], 'duplicate-ready')
  expectCode([ready, actionFrame(baseEvent({ seq: 2 }))], 'seq-gap')
  expectCode([ready, 'event: computer.action\ndata: not-json\n\n'], 'invalid-json')
  expectCode([ready, actionFrame(baseEvent({ seq: 1, point: null }))], 'invalid-event')
  expectCode([ready, actionFrame(baseEvent({ seq: 1, kind: 'action_end' }))], 'invalid-event')
  expectCode([ready, 'event: computer.action\ndata: ' + 'x'.repeat(9000)], 'sse-too-large')
  expectCode([ready, actionFrame(baseEvent({ seq: 1 })).slice(0, -1)], 'truncated-event')
  // An incomplete frame stays buffered until end() detects truncation.
  const partial = createWorkerSseParser({ onReady() {}, onEvent() {} })
  partial.push(ready + actionFrame(baseEvent({ seq: 1 })).slice(0, -1))
  assert.throws(() => partial.end(), (error) => error.code === 'truncated-event')
})

test('openWorkerActionEventStream uses manual redirects, validates the response, and returns sanitized events', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return fakeSseResponse(readyFrame(4) + actionFrame(baseEvent({ seq: 5, input: 'press', text: 'hidden' })), {
      url: 'http://127.0.0.1:48121/api/host/action-events',
    })
  }
  const readies = []
  const events = []
  const result = await openWorkerActionEventStream({
    port: 48121,
    fetchImpl,
    onReady: (value) => readies.push(value),
    onEvent: (event) => events.push(event),
  })
  assert.deepEqual(result, { reason: 'ended' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:48121/api/host/action-events')
  assert.equal(calls[0].options.method, 'GET')
  assert.equal(calls[0].options.redirect, 'manual')
  assert.deepEqual(calls[0].options.headers, { Accept: 'text/event-stream' }, 'only Node fetch trusted-subscriber headers are requested')
  assert.deepEqual(readies, [{ v: 1, seq: 4 }])
  assert.deepEqual(events.map((event) => [event.seq, event.kind, event.point]), [[5, 'cursor', { space: 'desktop-logical', x: -625, y: 15, displayId: '2' }]])
  assert.equal(JSON.stringify(events).includes('hidden'), false)
})

test('openWorkerActionEventStream refuses redirects, non-SSE, wrong status, URL drift and invalid ports', async () => {
  const expectCode = async (fetchImpl, code, port = 48121) => {
    await assert.rejects(openWorkerActionEventStream({ port, fetchImpl }), (error) => error instanceof WorkerStreamError && error.code === code)
  }
  let fetchCalls = 0
  await expectCode(async () => {
    fetchCalls += 1
    return new Response('moved', { status: 302, headers: { location: 'http://127.0.0.1:48122/api/host/action-events' } })
  }, 'redirect-refused')
  assert.equal(fetchCalls, 1, 'redirect must not be followed')
  await expectCode(async () => fakeSseResponse(readyFrame(), { redirected: true }), 'redirect-refused')
  await expectCode(async () => fakeSseResponse(readyFrame(), { type: 'opaqueredirect' }), 'redirect-refused')
  await expectCode(async () => new Response('no', { status: 404, headers: { 'content-type': 'application/json' } }), 'http-status')
  for (const status of [401, 403, 405, 406]) {
    await expectCode(async () => new Response('{"code":"forbidden_origin"}', { status, headers: { 'content-type': 'application/json' } }), 'auth-rejected')
  }
  await expectCode(async () => new Response('no', { status: 500, headers: { 'content-type': 'application/json' } }), 'http-status')
  await expectCode(async () => fakeSseResponse('{"ok":true}', { headers: { 'content-type': 'application/json' } }), 'invalid-content-type')
  await expectCode(async () => fakeSseResponse(readyFrame(), { url: 'http://127.0.0.1:48121/api/status' }), 'url-drift')
  const neverCalled = async () => {
    throw new Error('must not fetch')
  }
  await expectCode(neverCalled, 'invalid-port', 0)
  await expectCode(neverCalled, 'invalid-port', 70000)
  await expectCode(neverCalled, 'invalid-port', '48121')
  await expectCode(async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0xfd])
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }, 'invalid-utf8')
})

test('openWorkerActionEventStream reports abort as a clean reason and maps fetch failures', async () => {
  const aborted = new AbortController()
  aborted.abort()
  const result = await openWorkerActionEventStream({
    port: 48121,
    signal: aborted.signal,
    fetchImpl: async (_url, options) => {
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      throw new Error('unexpected')
    },
  })
  assert.deepEqual(result, { reason: 'aborted' })
  await assert.rejects(openWorkerActionEventStream({
    port: 48121,
    fetchImpl: async () => {
      throw new TypeError('fetch failed')
    },
  }), TypeError)
})
