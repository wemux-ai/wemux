import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { COMPUTER_LOCAL_ACTION_EVENT_VERSION } from '@shared/types'
import { handleHostLocalApiRequest } from '../../local-api/host-routes'
import {
  createLocalComputerActionHub,
  formatLocalActionEventSse,
  hostComputerLocalActionHub,
  projectComputerActionEvent,
} from './local-action-events'

const waitFor = async (probe: () => boolean, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (probe()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for condition')
}

const rawRequest = async (
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string; json: Record<string, unknown> }> => {
  return await new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.on('end', () => {
        let json: Record<string, unknown> = {}
        try {
          json = JSON.parse(body) as Record<string, unknown>
        } catch {
          // Non-JSON bodies stay empty; tests assert status/headers in that case.
        }
        resolve({ statusCode: response.statusCode ?? 0, headers: response.headers, body, json })
      })
    })
    request.on('error', reject)
    request.end()
  })
}

test('local action hub assigns monotonic seq, keeps a bounded buffer, and isolates failing subscribers', () => {
  const emittedAt = Date.parse('2026-12-29T01:02:03.000Z')
  const hub = createLocalComputerActionHub({ maxBuffered: 3, now: () => emittedAt })
  const seen: number[] = []
  const unsubscribe = hub.subscribe((event) => seen.push(event.seq))
  hub.subscribe(() => {
    throw new Error('broken overlay listener')
  })
  const base = { origin: 'native-action' as const, authoritative: true, sessionId: 'req-1' }
  const first = hub.publish({ ...base, kind: 'click', point: { space: 'desktop-logical', x: 10, y: 20 }, click: { button: 'left', count: 1 } })
  const second = hub.publish({ ...base, kind: 'idle', outcome: 'changed' })
  hub.publish({ ...base, kind: 'click', point: { space: 'desktop-logical', x: 30, y: 40 }, click: { button: 'left', count: 1 } })
  hub.publish({ ...base, kind: 'stop', stopReason: 'takeover' })
  assert.equal(first.v, COMPUTER_LOCAL_ACTION_EVENT_VERSION)
  assert.equal(first.seq, 1)
  assert.equal(second.seq, 2)
  assert.equal(first.emittedAt, emittedAt)
  assert.equal('at' in first, false)
  assert.equal('computerId' in first, false)
  assert.equal(first.origin, 'native-action')
  assert.equal(first.authoritative, true)
  assert.equal('demo' in first, false)
  assert.deepEqual(seen, [1, 2, 3, 4])
  const recent = hub.getRecent()
  assert.deepEqual(recent.map((event) => event.seq), [2, 3, 4])
  assert.equal(recent.at(-1)?.stopReason, 'takeover')
  assert.equal(hub.getSeq(), 4)
  unsubscribe()
  hub.publish({ ...base, kind: 'stop', stopReason: 'released' })
  assert.deepEqual(seen, [1, 2, 3, 4])
})

test('local action hub runtime allowlist drops text, images, ids, char counts and unknown draft keys', () => {
  const hub = createLocalComputerActionHub({ now: () => 1800000000000 })
  const draft = {
    kind: 'idle',
    origin: 'synthetic',
    authoritative: false,
    demo: true,
    sessionId: 'req-minimal',
    actor: { actorType: 'bot', id: 'bot-a' },
    outcome: 'changed',
    input: 'typed-secret-input-label',
    // Everything below is outside the minimized wire contract and must never be copied.
    computerId: 'computer-1',
    workspaceId: 'ws-secret-id',
    workspaceSessionId: 'ws-session-secret-id',
    requestId: 'request-secret-id',
    actionId: 'action-secret-id',
    displayId: '1',
    coordinateSpace: 'desktop-logical',
    at: '2026-12-29T00:00:00.000Z',
    chars: 17,
    text: 'typed-secret-秘密',
    value: 'AX value secret',
    title: 'Private Document Title',
    description: 'AX description secret',
    imageBase64: 'data:image/png;base64,AAAA',
    clipboard: 'clipboard secret',
    url: 'https://example.invalid/secret',
  } as unknown as Parameters<typeof hub.publish>[0]
  const event = hub.publish(draft)
  assert.deepEqual(Object.keys(event).sort(), [
    'actor', 'authoritative', 'demo', 'emittedAt', 'kind', 'origin', 'outcome', 'seq', 'sessionId', 'v',
  ])
  assert.equal(event.sessionId, 'req-minimal')
  assert.equal(event.kind, 'idle')
  assert.equal(event.demo, true)
  const json = JSON.stringify(event)
  for (const forbidden of [
    'typed-secret', 'typed-secret-input-label', 'AX value secret', 'Private Document Title', 'AX description secret',
    'image/png', 'clipboard secret', 'example.invalid', 'ws-secret-id', 'ws-session-secret-id',
    'request-secret-id', 'action-secret-id', 'computer-1', 'chars', '2026-12-29T00:00:00.000Z',
  ]) {
    assert.equal(json.includes(forbidden), false, `minimized hub event leaked ${forbidden}`)
  }
})

test('local action projection keeps only ids, coordinates, bounds and action metadata (no text/values/titles/images)', () => {
  const secretText = 'typed-secret-秘密'
  const secretTitle = 'Private Document Title'
  const secretValue = 'AX value secret'
  const data = {
    x: 260,
    y: 256,
    windowPoint: { x: 100, y: 136 },
    windowId: '4242',
    windowBounds: { x: 160, y: 120, width: 1024, height: 720 },
    displayId: '69733248',
    input: 'set_text',
    elementRef: 'e3',
    changed: true,
    coordinateSpace: 'logical',
    // Everything below must be dropped by the whitelist projection.
    text: secretText,
    value: secretValue,
    title: secretTitle,
    description: 'AX description secret',
    imageBase64: 'data:image/png;base64,AAAA',
    clipboard: 'clipboard secret',
    url: 'https://example.invalid/secret',
  }
  const click = projectComputerActionEvent({ type: 'click', data, displayId: '69733248' })
  assert.deepEqual(click, {
    kind: 'click',
    point: { space: 'desktop-logical', x: 260, y: 256, displayId: '69733248' },
    click: { button: 'left', count: 1 },
    windowPoint: { x: 100, y: 136 },
    target: {
      windowId: '4242',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: '69733248',
    },
    input: 'set_text',
  })
  const clickJson = JSON.stringify(click)
  for (const forbidden of [secretText, secretTitle, secretValue, 'AX description secret', 'image/png', 'clipboard secret', 'example.invalid']) {
    assert.equal(clickJson.includes(forbidden), false, `projection leaked ${forbidden}`)
  }

  // Action end maps to overlay `idle` (cursor stays resting, does not hide) with a text-free outcome.
  const actionEnd = projectComputerActionEvent({ type: 'click', data: { ...data, outcome: 'changed' }, kindOverride: 'idle', displayId: '69733248' })
  assert.equal(actionEnd?.kind, 'idle')
  assert.equal(actionEnd?.outcome, 'changed')
  assert.equal(JSON.stringify(actionEnd).includes(secretText), false)
  // Stop maps to overlay `stop` (immediate hide + retired session).
  const stop = projectComputerActionEvent({ type: 'control_lost', data: { outcome: 'stopped' }, kindOverride: 'stop' })
  assert.deepEqual(stop, { kind: 'stop', outcome: 'stopped' })

  // Non-pointer input and typing never produce click coordinates, char counts or text.
  const typed = projectComputerActionEvent({ type: 'type', data: { chars: secretText.length, text: secretText, targetApp: secretTitle } })
  assert.deepEqual(typed, { kind: 'idle' })
  assert.equal(JSON.stringify(typed).includes(secretText), false)
  // Unknown element action labels are not forwarded as free-form strings.
  assert.equal(projectComputerActionEvent({ type: 'click', data: { ...data, input: secretTitle } })?.input, undefined)

  // Legacy pointer click keeps its button/count and display id on the point so the overlay can fail closed on unknown screens.
  const legacyClick = projectComputerActionEvent({ type: 'click', data: { x: 10, y: 20, button: 'right', clickCount: 2, displayId: 'main' } })
  assert.deepEqual(legacyClick, {
    kind: 'click',
    point: { space: 'desktop-logical', x: 10, y: 20, displayId: 'main' },
    click: { button: 'right', count: 2 },
  })

  // Non-overlay event types (window/launch/state) are not projected.
  assert.equal(projectComputerActionEvent({ type: 'launch', data: { app: secretTitle } }), null)
  assert.equal(projectComputerActionEvent({ type: 'window', data: {} }), null)
})

test('SSE text formatter emits one named event with one overlay-v1 JSON data line', () => {
  const chunk = formatLocalActionEventSse({
    v: 1,
    seq: 7,
    emittedAt: 1800000000000,
    kind: 'click',
    origin: 'native-action',
    authoritative: true,
    sessionId: 'req-7',
    actor: { actorType: 'bot', id: 'bot-a' },
    point: { space: 'desktop-logical', x: 1, y: 2, displayId: '1' },
    click: { button: 'left', count: 1 },
  })
  assert.match(chunk, /^event: computer\.action\ndata: \{.*\}\n\n$/)
  const json = JSON.parse(chunk.split('\n')[1]!.replace(/^data: /, '')) as Record<string, unknown>
  assert.equal(json.v, 1)
  assert.equal(json.seq, 7)
  assert.equal(json.kind, 'click')
  assert.equal(json.origin, 'native-action')
  assert.equal(json.authoritative, true)
  assert.equal(json.sessionId, 'req-7')
  assert.deepEqual(json.point, { space: 'desktop-logical', x: 1, y: 2, displayId: '1' })
  assert.deepEqual(json.click, { button: 'left', count: 1 })
})

test('loopback host API streams read-only local action events over SSE and stops after disconnect', async () => {
  hostComputerLocalActionHub.reset()
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    void handleHostLocalApiRequest({
      request,
      response,
      url,
      sendJson(res, statusCode, payload) {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      },
      readJsonBody: async <T,>() => ({}) as T,
    }).then((handled) => {
      if (!handled && !response.headersSent) {
        response.writeHead(404)
        response.end()
      }
    }).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500)
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  let received = ''
  const client = http.get({
    host: '127.0.0.1',
    port: address.port,
    path: '/api/host/action-events',
    headers: { Accept: 'text/event-stream' },
  }, (response) => {
    assert.equal(response.statusCode, 200)
    assert.match(String(response.headers['content-type'] ?? ''), /text\/event-stream/)
    assert.equal(response.headers['cache-control'], 'no-cache, no-transform')
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
    assert.equal(response.headers['access-control-allow-origin'], undefined)
    response.setEncoding('utf8')
    response.on('data', (chunk: string) => {
      received += chunk
    })
  })
  client.on('error', () => undefined)
  try {
    await waitFor(() => received.includes('event: ready'))
    const readyData = received.split('event: ready\ndata: ')[1]?.split('\n')[0] ?? '{}'
    assert.deepEqual(JSON.parse(readyData), { v: 1, seq: 0 })
    assert.equal(received.includes('event: computer.action'), false, 'connect must not replay old clicks')

    hostComputerLocalActionHub.publish({
      kind: 'click',
      origin: 'native-action',
      authoritative: true,
      sessionId: 'req-1',
      actor: { actorType: 'bot', id: 'bot-a' },
      point: { space: 'desktop-logical', x: 260, y: 256, displayId: '1' },
      click: { button: 'left', count: 1 },
      windowPoint: { x: 100, y: 136 },
      target: { windowId: '4242', bounds: { x: 160, y: 120, width: 1024, height: 720 }, displayId: '1' },
      input: 'press',
    })
    hostComputerLocalActionHub.publish({
      kind: 'idle',
      origin: 'native-action',
      authoritative: true,
      sessionId: 'req-1',
      outcome: 'changed',
    })
    await waitFor(() => (received.match(/event: computer\.action/g) ?? []).length === 2)

    const events = received
      .split('\n\n')
      .filter((block) => block.includes('event: computer.action'))
      .map((block) => JSON.parse(block.split('\ndata: ')[1] ?? '{}') as Record<string, unknown>)
    assert.equal(events.length, 2)
    // Overlay v1 gate fields for desktop-logical points.
    assert.equal(events[0]?.v, 1)
    assert.equal(events[0]?.kind, 'click')
    assert.equal(events[0]?.origin, 'native-action')
    assert.equal(events[0]?.authoritative, true)
    assert.equal(events[0]?.sessionId, 'req-1')
    assert.equal(events[0]?.seq, 1)
    assert.equal(typeof events[0]?.emittedAt, 'number')
    assert.ok(Math.abs(Date.now() - (events[0]?.emittedAt as number)) < 5_000, 'emittedAt is epoch ms near now')
    assert.deepEqual(events[0]?.actor, { actorType: 'bot', id: 'bot-a' })
    assert.deepEqual(events[0]?.point, { space: 'desktop-logical', x: 260, y: 256, displayId: '1' })
    assert.deepEqual(events[0]?.click, { button: 'left', count: 1 })
    assert.deepEqual(events[0]?.target, {
      windowId: '4242',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: '1',
    })
    assert.deepEqual(Object.keys(events[0] ?? {}).sort(), [
      'actor', 'authoritative', 'click', 'emittedAt', 'input', 'kind', 'origin', 'point', 'seq', 'sessionId', 'target', 'v', 'windowPoint',
    ])
    assert.equal('computerId' in (events[0] ?? {}), false)
    assert.equal('workspaceSessionId' in (events[0] ?? {}), false)
    assert.equal('requestId' in (events[0] ?? {}), false)
    assert.equal('actionId' in (events[0] ?? {}), false)
    assert.equal('displayId' in (events[0] ?? {}), false)
    assert.equal('chars' in (events[0] ?? {}), false)
    assert.equal('at' in (events[0] ?? {}), false)
    assert.equal(events[1]?.kind, 'idle')
    assert.equal(events[1]?.sessionId, 'req-1')
    assert.equal(events[1]?.outcome, 'changed')
    assert.deepEqual(Object.keys(events[1] ?? {}).sort(), [
      'authoritative', 'emittedAt', 'kind', 'origin', 'outcome', 'seq', 'sessionId', 'v',
    ])

    // A write method is not accepted on the event stream path.
    const post = await rawRequest(address.port, 'POST', '/api/host/action-events', {})
    assert.equal(post.statusCode, 405)
    assert.equal((post.json as { code?: string }).code, 'method_not_allowed')
    assert.equal(post.headers['content-type']?.includes('text/event-stream') ?? false, false)

    client.destroy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Publishing after the overlay disconnected must not throw or block.
    hostComputerLocalActionHub.publish({ kind: 'stop', origin: 'native-action', authoritative: true, sessionId: 'req-1', stopReason: 'takeover' })
  } finally {
    client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    hostComputerLocalActionHub.reset()
  }
})

test('action-event SSE rejects browser origins, rebound/wrong hosts, fetch metadata, bad accept, non-loopback peers, and writes before sending headers', async () => {
  hostComputerLocalActionHub.reset()
  const localPort = 48121
  const trustedHeaders = { host: `127.0.0.1:${localPort}`, accept: 'text/event-stream' }

  // Direct helper assertions keep the gate fail-closed without writing any SSE bytes.
  const originCases: Array<[string, Record<string, string>, string]> = [
    ['same-origin browser', { ...trustedHeaders, origin: `http://127.0.0.1:${localPort}` }, 'forbidden_origin'],
    ['foreign browser', { ...trustedHeaders, origin: 'https://evil.example' }, 'forbidden_origin'],
    ['opaque origin', { ...trustedHeaders, origin: 'null' }, 'forbidden_origin'],
    ['referer', { ...trustedHeaders, referer: `http://127.0.0.1:${localPort}/` }, 'forbidden_referer'],
    ['fetch metadata', { ...trustedHeaders, 'sec-fetch-site': 'same-origin' }, 'forbidden_fetch_metadata'],
    ['navigate fetch mode', { ...trustedHeaders, 'sec-fetch-mode': 'navigate' }, 'forbidden_fetch_metadata'],
    ['rebound host', { ...trustedHeaders, host: `evil.example:${localPort}` }, 'invalid_host'],
    ['wrong port', { ...trustedHeaders, host: '127.0.0.1:48122' }, 'invalid_host'],
    ['duplicate host', { ...trustedHeaders, host: [`127.0.0.1:${localPort}`, 'evil.example'] as unknown as string }, 'invalid_host'],
    ['missing accept', { host: `127.0.0.1:${localPort}` }, 'unsupported_accept'],
    ['wildcard accept', { ...trustedHeaders, accept: '*/*' }, 'unsupported_accept'],
  ]
  for (const [label, headers, code] of originCases) {
    // Use a minimal direct call so the assertion is about the route gate, not JSON transport details.
    const captured: { status?: number; payload?: unknown; wrote?: boolean } = {}
    const handled = await handleHostLocalApiRequest({
      request: {
        method: 'GET',
        headers,
        socket: { remoteAddress: '127.0.0.1', localPort },
      } as unknown as http.IncomingMessage,
      response: {
        writeHead() {
          captured.wrote = true
        },
        write() {
          captured.wrote = true
        },
      } as unknown as http.ServerResponse,
      url: new URL(`http://127.0.0.1:${localPort}/api/host/action-events`),
      sendJson(_res, statusCode, payload) {
        captured.status = statusCode
        captured.payload = payload
      },
      readJsonBody: async <T,>() => ({}) as T,
    })
    assert.equal(handled, true, label)
    assert.equal(captured.wrote, undefined, `${label} must not write SSE headers or events`)
    assert.equal(captured.status, code === 'unsupported_accept' ? 406 : 403, label)
    assert.equal((captured.payload as { code?: string }).code, code, label)
  }

  // A loopback Host header with foreign socket peer is rejected; Node fetch style trusted shape passes.
  const nonLoopback = { status: 0, payload: undefined as unknown }
  const handledNonLoopback = await handleHostLocalApiRequest({
    request: {
      method: 'GET',
      headers: trustedHeaders,
      socket: { remoteAddress: '192.168.1.20', localPort },
    } as unknown as http.IncomingMessage,
    response: {} as http.ServerResponse,
    url: new URL(`http://127.0.0.1:${localPort}/api/host/action-events`),
    sendJson(_res, statusCode, payload) {
      nonLoopback.status = statusCode
      nonLoopback.payload = payload
    },
    readJsonBody: async <T,>() => ({}) as T,
  })
  assert.equal(handledNonLoopback, true)
  assert.equal(nonLoopback.status, 403)
  assert.match((nonLoopback.payload as { message?: string }).message ?? '', /local-only/)

  // Real HTTP integration: rejected requests get JSON errors, no SSE headers, no CORS allow-origin.
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    void handleHostLocalApiRequest({
      request,
      response,
      url,
      sendJson(res, statusCode, payload) {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      },
      readJsonBody: async <T,>() => ({}) as T,
    }).then((handled) => {
      if (!handled && !response.headersSent) {
        response.writeHead(404)
        response.end()
      }
    }).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500)
        response.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    const browser = await rawRequest(address.port, 'GET', '/api/host/action-events', {
      Accept: 'text/event-stream',
      Origin: `http://127.0.0.1:${address.port}`,
    })
    assert.equal(browser.statusCode, 403)
    assert.equal(browser.headers['access-control-allow-origin'], undefined)
    assert.equal(browser.headers['content-type']?.includes('text/event-stream') ?? false, false)
    assert.equal(browser.body.includes('event: ready'), false)
    assert.equal(browser.json.code, 'forbidden_origin')

    const rebound = await rawRequest(address.port, 'GET', '/api/host/action-events', {
      Host: `evil.example:${address.port}`,
      Accept: 'text/event-stream',
    })
    assert.equal(rebound.statusCode, 403)
    assert.equal(rebound.json.code, 'invalid_host')
    assert.equal(rebound.body.includes('event: ready'), false)

    const crossSite = await rawRequest(address.port, 'GET', '/api/host/action-events', {
      Accept: 'text/event-stream',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Site': 'cross-site',
    })
    assert.equal(crossSite.statusCode, 403)
    assert.equal(crossSite.json.code, 'forbidden_fetch_metadata')

    const wrongAccept = await rawRequest(address.port, 'GET', '/api/host/action-events', {
      Accept: 'application/json',
    })
    assert.equal(wrongAccept.statusCode, 406)
    assert.equal(wrongAccept.json.code, 'unsupported_accept')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
