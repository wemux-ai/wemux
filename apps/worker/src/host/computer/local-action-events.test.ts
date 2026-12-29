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

test('local action hub assigns monotonic seq, keeps a bounded buffer, and isolates failing subscribers', () => {
  const hub = createLocalComputerActionHub({ maxBuffered: 3, now: () => '2026-12-29T01:02:03.000Z' })
  const seen: number[] = []
  const unsubscribe = hub.subscribe((event) => seen.push(event.seq))
  hub.subscribe(() => {
    throw new Error('broken overlay listener')
  })
  const first = hub.publish({ computerId: 'c1', kind: 'click', point: { x: 10, y: 20 } })
  const second = hub.publish({ computerId: 'c1', kind: 'action_end', outcome: 'changed' })
  hub.publish({ computerId: 'c1', kind: 'click', point: { x: 30, y: 40 } })
  hub.publish({ computerId: 'c1', kind: 'control_lost', stopReason: 'takeover' })
  assert.equal(first.version, COMPUTER_LOCAL_ACTION_EVENT_VERSION)
  assert.equal(first.seq, 1)
  assert.equal(second.seq, 2)
  assert.equal(first.at, '2026-12-29T01:02:03.000Z')
  assert.deepEqual(seen, [1, 2, 3, 4])
  const recent = hub.getRecent()
  assert.deepEqual(recent.map((event) => event.seq), [2, 3, 4])
  assert.equal(recent.at(-1)?.stopReason, 'takeover')
  assert.equal(hub.getSeq(), 4)
  unsubscribe()
  hub.publish({ computerId: 'c1', kind: 'released', stopReason: 'released' })
  assert.deepEqual(seen, [1, 2, 3, 4])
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
    coordinateSpace: 'desktop-logical',
    point: { x: 260, y: 256 },
    windowPoint: { x: 100, y: 136 },
    target: {
      windowId: '4242',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: '69733248',
    },
    displayId: '69733248',
    input: 'set_text',
  })
  const clickJson = JSON.stringify(click)
  for (const forbidden of [secretText, secretTitle, secretValue, 'AX description secret', 'image/png', 'clipboard secret', 'example.invalid']) {
    assert.equal(clickJson.includes(forbidden), false, `projection leaked ${forbidden}`)
  }

  const actionEnd = projectComputerActionEvent({ type: 'click', data: { ...data, outcome: 'changed' }, kindOverride: 'action_end', displayId: '69733248' })
  assert.equal(actionEnd?.kind, 'action_end')
  assert.equal(actionEnd?.outcome, 'changed')
  assert.equal(JSON.stringify(actionEnd).includes(secretText), false)

  const typed = projectComputerActionEvent({ type: 'type', data: { chars: secretText.length, text: secretText, targetApp: secretTitle } })
  assert.deepEqual(typed, { kind: 'type', chars: secretText.length })
  assert.equal(JSON.stringify(typed).includes(secretText), false)

  // Non-overlay event types (window/launch/state) are not projected.
  assert.equal(projectComputerActionEvent({ type: 'launch', data: { app: secretTitle } }), null)
  assert.equal(projectComputerActionEvent({ type: 'window', data: {} }), null)
})

test('SSE text formatter emits one named event with one JSON data line', () => {
  const chunk = formatLocalActionEventSse({
    version: 1,
    seq: 7,
    at: '2026-12-29T00:00:00.000Z',
    computerId: 'c1',
    kind: 'click',
    coordinateSpace: 'desktop-logical',
    point: { x: 1, y: 2 },
  })
  assert.match(chunk, /^event: computer\.action\ndata: \{.*\}\n\n$/)
  const json = JSON.parse(chunk.split('\n')[1]!.replace(/^data: /, '')) as { seq: number; kind: string }
  assert.equal(json.seq, 7)
  assert.equal(json.kind, 'click')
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
  const client = http.get({ host: '127.0.0.1', port: address.port, path: '/api/host/action-events' }, (response) => {
    assert.equal(response.statusCode, 200)
    assert.match(String(response.headers['content-type'] ?? ''), /text\/event-stream/)
    assert.equal(response.headers['cache-control'], 'no-cache, no-transform')
    response.setEncoding('utf8')
    response.on('data', (chunk: string) => {
      received += chunk
    })
  })
  client.on('error', () => undefined)
  try {
    await waitFor(() => received.includes('event: ready'))
    const readyData = received.split('event: ready\ndata: ')[1]?.split('\n')[0] ?? '{}'
    assert.deepEqual(JSON.parse(readyData), { version: 1, seq: 0 })
    assert.equal(received.includes('event: computer.action'), false, 'connect must not replay old clicks')

    hostComputerLocalActionHub.publish({
      computerId: 'computer-1',
      kind: 'click',
      sessionId: 'ws-session-1',
      requestId: 'req-1',
      actionId: 'action-1',
      coordinateSpace: 'desktop-logical',
      point: { x: 260, y: 256 },
      windowPoint: { x: 100, y: 136 },
      target: { windowId: '4242', bounds: { x: 160, y: 120, width: 1024, height: 720 }, displayId: '1' },
      displayId: '1',
      input: 'press',
    })
    hostComputerLocalActionHub.publish({
      computerId: 'computer-1',
      kind: 'action_end',
      sessionId: 'ws-session-1',
      requestId: 'req-1',
      actionId: 'action-1',
      outcome: 'changed',
    })
    await waitFor(() => (received.match(/event: computer\.action/g) ?? []).length === 2)

    const events = received
      .split('\n\n')
      .filter((block) => block.includes('event: computer.action'))
      .map((block) => JSON.parse(block.split('\ndata: ')[1] ?? '{}') as Record<string, unknown>)
    assert.equal(events.length, 2)
    assert.equal(events[0]?.kind, 'click')
    assert.equal(events[0]?.seq, 1)
    assert.equal(events[0]?.sessionId, 'ws-session-1')
    assert.deepEqual(events[0]?.point, { x: 260, y: 256 })
    assert.deepEqual(events[0]?.target, {
      windowId: '4242',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: '1',
    })
    assert.equal(events[1]?.kind, 'action_end')
    assert.equal(events[1]?.outcome, 'changed')

    // A write method is not accepted on the event stream path.
    const postStatus = await new Promise<number>((resolve, reject) => {
      const post = http.request({
        host: '127.0.0.1',
        port: address.port,
        path: '/api/host/action-events',
        method: 'POST',
      }, (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      post.on('error', reject)
      post.end()
    })
    // State-changing requests are rejected by the write-auth guard before any route runs.
    assert.notEqual(postStatus, 200)
    assert.ok(postStatus >= 400 && postStatus < 500)

    client.destroy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Publishing after the overlay disconnected must not throw or block.
    hostComputerLocalActionHub.publish({ computerId: 'computer-1', kind: 'control_lost', stopReason: 'takeover' })
  } finally {
    client.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    hostComputerLocalActionHub.reset()
  }
})
