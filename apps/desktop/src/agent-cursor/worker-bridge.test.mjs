import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { createWorkerAgentCursorBridge } from './worker-bridge.mjs'
import {
  createTestOverlay,
  delay,
  startWorkerSseServer,
  waitFor,
} from './test-harness.mjs'

const createManualScheduler = () => {
  const tasks = new Set()
  return {
    schedule(callback, delayMs) {
      const task = { callback, delayMs, cancelled: false }
      tasks.add(task)
      return task
    },
    cancel(task) {
      tasks.delete(task)
    },
    runDue() {
      const pending = [...tasks]
      tasks.clear()
      for (const task of pending) task.callback()
      return pending.length
    },
    get size() {
      return tasks.size
    },
  }
}

const createBridge = (overlay, options = {}) => {
  const scheduler = options.scheduler ?? createManualScheduler()
  const warnings = []
  const bridge = createWorkerAgentCursorBridge({
    overlay,
    schedule: scheduler.schedule,
    cancelSchedule: scheduler.cancel,
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
    ...options.bridge,
  })
  return { bridge, scheduler, warnings }
}

const visibleWindows = (windows) => windows().filter((win) => !win.destroyed && win.visible)

test('worker SSE drives desktop-logical overlays without rescaling, strips text, and hides on stop/synthetic', async () => {
  const { overlay, windows } = createTestOverlay()
  const { bridge, scheduler } = createBridge(overlay)
  const server = await startWorkerSseServer()
  try {
    overlay.start()
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(windows().length, 0)

    assert.equal(bridge.setPort(server.port), true)
    await waitFor(() => bridge.getStatus().connected && bridge.getStatus().attached, { label: 'bridge attached after ready' })
    assert.equal(server.clientCount, 1)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].method, 'GET')
    assert.equal(server.requests[0].url, '/api/host/action-events')
    assert.equal(server.requests[0].auth, 'accepted', 'trusted-subscriber fixture accepted the request shape')
    assert.equal(server.requests[0].headers.host, `127.0.0.1:${server.port}`)
    assert.equal(server.requests[0].headers.accept, 'text/event-stream')
    assert.ok([undefined, 'cors'].includes(server.requests[0].headers['sec-fetch-mode']), 'only Node fetch default cors mode is allowed')
    assert.equal(server.requests[0].headers.origin, undefined, 'main process must not send a web Origin')
    assert.equal(server.requests[0].headers.referer, undefined)
    assert.equal(server.requests[0].headers['sec-fetch-site'], undefined)
    assert.equal(server.requests[0].headers['sec-fetch-dest'], undefined)
    assert.equal(server.requests[0].headers['sec-fetch-user'], undefined)
    assert.equal(server.requests[0].headers.cookie, undefined)
    assert.equal(server.requests[0].headers.authorization, undefined)
    assert.equal(overlay.getFrames().length, 0, 'ready must not draw or replay clicks')
    assert.equal(windows().length, 0)

    server.publish({
      kind: 'cursor',
      sessionId: 'run-left',
      point: { space: 'desktop-logical', x: -625, y: 15, displayId: '2' },
      input: 'press',
      chars: 7,
      text: 'hunter2 typed text',
      windowTitle: 'Secret Window Title',
      target: { windowId: 'window-secret', bounds: { x: -740, y: -60, width: 460, height: 300 }, title: 'Secret Window Title' },
      windowPoint: { x: 10, y: 20 },
      outcome: 'ok',
      stopReason: 'takeover',
    })
    const moving = await waitFor(() => {
      const frames = overlay.getFrames()
      const frame = frames.find((item) => item.displayId === 2)
      return frame?.cursor?.x === 275 && frame?.cursor?.y === 135 ? frame : null
    }, { label: 'left display DIP cursor' })
    assert.equal(moving.phase, 'moving')
    assert.equal(moving.cursor.label, 'Wemux')
    assert.equal(moving.ripples.length, 0)
    const serializedFrame = JSON.stringify(overlay.getFrames())
    for (const secret of ['hunter2', 'Secret Window Title', 'window-secret', 'press']) {
      assert.equal(serializedFrame.includes(secret), false, `frame must not contain ${secret}`)
    }
    assert.equal(overlay.getFrames().length, 1, 'only the left display is active')
    assert.equal(visibleWindows(windows).length, 1)
    assert.equal(visibleWindows(windows)[0].options.x, -900, 'overlay covers negative-origin display in DIP')

    const resting = await waitFor(() => {
      const frame = overlay.getFrames().find((item) => item.displayId === 2)
      return frame?.phase === 'resting' ? frame : null
    }, { timeoutMs: 600, label: 'moving settles into resting' })
    assert.equal(resting.cursor.x, 275)

    server.publish({
      kind: 'click',
      sessionId: 'run-left',
      point: { space: 'desktop-logical', x: -395, y: 165, displayId: '2' },
      click: { button: 'left', count: 1 },
    })
    const clickingLeft = await waitFor(() => {
      const frame = overlay.getFrames().find((item) => item.displayId === 2)
      return frame?.phase === 'clicking' && frame.ripples.length > 0 ? frame : null
    }, { label: 'left click ripple' })
    assert.deepEqual({ x: clickingLeft.cursor.x, y: clickingLeft.cursor.y }, { x: 505, y: 285 })
    assert.deepEqual({ x: clickingLeft.ripples[0].x, y: clickingLeft.ripples[0].y }, { x: 505, y: 285 })
    assert.equal(clickingLeft.cursor.snap, true)

    // A new request session on the main display clears the previous session's left ripple.
    server.publish({
      kind: 'click',
      sessionId: 'run-main',
      point: { space: 'desktop-logical', x: 250, y: 155, displayId: '1' },
      click: { button: 'left', count: 1 },
    })
    const clickingMain = await waitFor(() => {
      const frame = overlay.getFrames().find((item) => item.displayId === 1)
      return frame?.phase === 'clicking' && frame.ripples.length > 0 ? frame : null
    }, { label: 'main display click' })
    assert.deepEqual({ x: clickingMain.cursor.x, y: clickingMain.cursor.y }, { x: 250, y: 155 }, 'DIP point is not scaled by Retina 2x')
    assert.deepEqual({ x: clickingMain.ripples[0].x, y: clickingMain.ripples[0].y }, { x: 250, y: 155 })
    assert.deepEqual(overlay.getFrames().map((frame) => frame.displayId), [1])

    // Out-of-order/duplicate sequence numbers are dropped by the bridge and never move the cursor.
    server.publish({
      seq: 2,
      kind: 'cursor',
      sessionId: 'run-stale',
      point: { space: 'desktop-logical', x: 10, y: 10, displayId: '1' },
    })
    await waitFor(() => bridge.getStatus().staleDropped >= 1, { label: 'stale seq dropped' })
    assert.deepEqual(overlay.getFrames().map((frame) => frame.displayId), [1])
    assert.equal(overlay.getFrames()[0].cursor.x, 250)

    // Synthetic/demo events fail the production authority gate and hide immediately.
    server.publish({
      kind: 'click',
      sessionId: 'run-synthetic',
      origin: 'synthetic',
      authoritative: false,
      demo: true,
      point: { space: 'desktop-logical', x: 12, y: 12, displayId: '1' },
      click: { button: 'left', count: 1 },
    })
    await waitFor(() => overlay.getFrames().length === 0 && visibleWindows(windows).length === 0, { label: 'synthetic hides overlay' })
    assert.equal(bridge.getStatus().attached, true, 'stream remains open after a rejected event')

    server.publish({
      kind: 'cursor',
      sessionId: 'run-recover',
      point: { space: 'desktop-logical', x: 100, y: 100, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 100, { label: 'fresh authorized session recovers' })

    // Human takeover: immediate hide, same session retired, next authorized request draws again.
    const hideCountBeforeStop = windows().reduce((sum, win) => sum + win.hideCount, 0)
    server.publish({ kind: 'stop', sessionId: 'run-recover', stopReason: 'takeover' })
    await waitFor(() => {
      const status = overlay.getStatus()
      return status.frames.length === 0 && status.state.outcome === 'stopped' && visibleWindows(windows).length === 0
    }, { label: 'takeover hides immediately' })
    assert.ok(windows().reduce((sum, win) => sum + win.hideCount, 0) > hideCountBeforeStop)

    server.publish({
      kind: 'cursor',
      sessionId: 'run-recover',
      point: { space: 'desktop-logical', x: 120, y: 120, displayId: '1' },
    })
    await delay(30)
    assert.equal(overlay.getFrames().length, 0, 'retired session cannot draw after stop')

    server.publish({
      kind: 'cursor',
      sessionId: 'run-after-takeover',
      point: { space: 'desktop-logical', x: 130, y: 130, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 130, { label: 'new session draws after takeover' })

    // Approval revoke and lease release also hide immediately.
    server.publish({ kind: 'stop', sessionId: 'run-after-takeover', stopReason: 'approval_revoked' })
    await waitFor(() => overlay.getFrames().length === 0, { label: 'approval revoke hides' })
    server.publish({
      kind: 'cursor',
      sessionId: 'run-released',
      point: { space: 'desktop-logical', x: 140, y: 140, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 140, { label: 'draws before release' })
    server.publish({ kind: 'stop', sessionId: 'run-released', stopReason: 'released' })
    await waitFor(() => overlay.getFrames().length === 0, { label: 'released hides' })

    // Stale-by-time events are rejected without drawing; a fresh event still works.
    server.publish({
      kind: 'cursor',
      sessionId: 'run-expired',
      emittedAt: Date.now() - 10_000,
      point: { space: 'desktop-logical', x: 200, y: 200, displayId: '1' },
    })
    await delay(30)
    assert.equal(overlay.getFrames().length, 0, 'expired event must not draw')
    server.publish({
      kind: 'cursor',
      sessionId: 'run-expired',
      point: { space: 'desktop-logical', x: 210, y: 210, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 210, { label: 'fresh event after expired one' })

    bridge.dispose()
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(scheduler.size, 0)
  } finally {
    bridge.dispose()
    await server.close()
  }
})

test('stream loss hides immediately, reconnect uses a fresh ready baseline without replay, and port changes detach old state', async () => {
  const { overlay, windows } = createTestOverlay()
  const { bridge, scheduler } = createBridge(overlay)
  const serverA = await startWorkerSseServer()
  const serverB = await startWorkerSseServer()
  try {
    bridge.setPort(serverA.port)
    await waitFor(() => bridge.getStatus().attached, { label: 'attached to server A' })
    serverA.publish({
      kind: 'click',
      sessionId: 'run-a',
      point: { space: 'desktop-logical', x: 80, y: 90, displayId: '1' },
      click: { button: 'left', count: 1 },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 80, { label: 'cursor on A' })

    serverA.dropClients()
    await waitFor(() => !bridge.getStatus().attached && overlay.getStatus().attached === false, { label: 'detach after stream loss' })
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(visibleWindows(windows).length, 0, 'overlay hides immediately on disconnect')
    assert.equal(bridge.getStatus().connected, false)
    assert.ok(['stream-lost', 'stream-ended'].includes(bridge.getStatus().lastError))
    assert.equal(scheduler.size, 1, 'one reconnect scheduled')
    assert.equal(serverA.connections, 1, 'no reconnect before the backoff fires')

    scheduler.runDue()
    await waitFor(() => bridge.getStatus().attached && serverA.connections === 2, { label: 'reconnected to A' })
    assert.equal(overlay.getFrames().length, 0, 'ready baseline must not replay prior clicks')
    await delay(30)
    assert.equal(overlay.getFrames().length, 0)

    serverA.publish({
      kind: 'cursor',
      sessionId: 'run-a2',
      point: { space: 'desktop-logical', x: 90, y: 90, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 90, { label: 'new event after reconnect' })

    // Port change: immediately hide, abort old stream, connect only to the new worker port.
    assert.equal(bridge.setPort(serverB.port), true)
    await waitFor(() => overlay.getStatus().attached === false, { label: 'detaches on port change' })
    assert.equal(overlay.getFrames().length, 0)
    await waitFor(() => bridge.getStatus().attached && serverB.connections === 1, { label: 'connected to B' })
    await waitFor(() => serverA.clientCount === 0, { label: 'old worker connection closed' })
    assert.equal(overlay.getFrames().length, 0, 'ready on B does not replay')
    serverB.publish({
      kind: 'click',
      sessionId: 'run-b',
      point: { space: 'desktop-logical', x: 300, y: 200, displayId: '1' },
      click: { button: 'left', count: 1 },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 300, { label: 'cursor on B' })

    // Worker offline: detach/hide, cancel retries, ignore invalid ports.
    assert.equal(bridge.setPort(null), false)
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(bridge.getStatus().attached, false)
    await waitFor(() => serverB.clientCount === 0, { label: 'server B connection closed when offline' })
    assert.equal(scheduler.size, 0)
    assert.equal(bridge.setPort('48121'), false)
    assert.equal(bridge.getStatus().desiredPort, null)
    assert.equal(serverA.connections, 2)
    assert.equal(serverB.connections, 1)
  } finally {
    bridge.dispose()
    await serverA.close()
    await serverB.close()
  }
})

test('redirects, non-SSE responses, protocol gaps and legacy workers fail closed without following or drawing', async () => {
  const target = await startWorkerSseServer()
  let redirectHits = 0
  const redirectServer = http.createServer((request, response) => {
    redirectHits += 1
    response.writeHead(302, { Location: `http://127.0.0.1:${target.port}/api/host/action-events` })
    response.end('redirect')
  })
  await new Promise((resolve) => redirectServer.listen(0, '127.0.0.1', resolve))

  const jsonServer = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ v: 1, seq: 0 }))
  })
  await new Promise((resolve) => jsonServer.listen(0, '127.0.0.1', resolve))

  // Legacy worker contract (`version` + no origin/authority) must fail closed, never draw.
  const legacy = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    response.write('event: ready\ndata: {"version":1,"seq":0}\n\n')
    response.write('event: computer.action\ndata: {"version":1,"kind":"cursor","seq":1,"sessionId":"run-old","coordinateSpace":"desktop-logical","point":{"x":10,"y":10}}\n\n')
  })
  await new Promise((resolve) => legacy.listen(0, '127.0.0.1', resolve))

  const { overlay, windows } = createTestOverlay()
  const { bridge, scheduler } = createBridge(overlay)
  try {
    assert.equal(bridge.setPort(redirectServer.address().port), true)
    await waitFor(() => bridge.getStatus().lastError === 'redirect-refused', { label: 'redirect refused' })
    assert.equal(redirectHits, 1)
    assert.equal(bridge.getStatus().attached, false)
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(windows().length, 0)
    assert.equal(target.requests.length, 0, 'redirect target must never be contacted')
    assert.equal(scheduler.size, 1, 'retry scheduled without drawing')

    assert.equal(bridge.setPort(jsonServer.address().port), true)
    await waitFor(() => bridge.getStatus().lastError === 'invalid-content-type', { label: 'non-SSE refused' })
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(windows().length, 0)

    scheduler.runDue()
    assert.equal(bridge.setPort(legacy.address().port), true)
    await waitFor(() => bridge.getStatus().lastError === 'invalid-ready', { label: 'legacy ready refused' })
    assert.equal(bridge.getStatus().attached, false)
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(windows().length, 0, 'legacy unauthenticated events never draw')
  } finally {
    bridge.dispose()
    await new Promise((resolve) => legacy.close(resolve))
    await new Promise((resolve) => jsonServer.close(resolve))
    await new Promise((resolve) => redirectServer.close(resolve))
    await target.close()
  }
})

test('a sequence gap fails closed and schedules reconnect; unsupported platforms never open a connection', async () => {
  const server = await startWorkerSseServer()
  const { overlay, windows } = createTestOverlay()
  const { bridge, scheduler } = createBridge(overlay)
  try {
    bridge.setPort(server.port)
    await waitFor(() => bridge.getStatus().attached, { label: 'attached' })
    server.publish({
      kind: 'cursor',
      sessionId: 'run-gap',
      point: { space: 'desktop-logical', x: 50, y: 60, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 50, { label: 'drawn before gap' })

    server.writeRaw(`event: computer.action\ndata: ${JSON.stringify({
      v: 1,
      kind: 'cursor',
      origin: 'native-action',
      authoritative: true,
      sessionId: 'run-gap',
      seq: server.seq + 2,
      emittedAt: Date.now(),
      actor: { actorType: 'bot', id: 'bot-1' },
      point: { space: 'desktop-logical', x: 70, y: 70, displayId: '1' },
    })}\n\n`)
    await waitFor(() => bridge.getStatus().lastError === 'seq-gap', { label: 'seq gap detected' })
    assert.equal(bridge.getStatus().attached, false)
    assert.equal(overlay.getFrames().length, 0, 'gap hides existing overlay immediately')
    assert.equal(visibleWindows(windows).length, 0)
    assert.equal(scheduler.size, 1, 'reconnect scheduled instead of skipping the missing event')
  } finally {
    bridge.dispose()
    await server.close()
  }

  const unsupportedServer = await startWorkerSseServer()
  try {
    const unsupported = createTestOverlay({ platform: 'win32' }).overlay
    const { bridge: unsupportedBridge, scheduler: unsupportedScheduler } = createBridge(unsupported)
    assert.equal(unsupportedBridge.setPort(unsupportedServer.port), false)
    await delay(30)
    assert.equal(unsupportedServer.connections, 0, 'non-darwin never connects to the worker stream')
    assert.equal(unsupportedScheduler.size, 0)
    unsupportedBridge.dispose()
  } finally {
    await unsupportedServer.close()
  }
})

test('a silent worker stream retracts the resting cursor after liveness timeout while a live stream stays connected', async () => {
  const { overlay, windows } = createTestOverlay({ stateOptions: { livenessTimeoutMs: 70 } })
  const { bridge } = createBridge(overlay)
  const server = await startWorkerSseServer()
  try {
    bridge.setPort(server.port)
    await waitFor(() => bridge.getStatus().attached, { label: 'attached for liveness test' })
    server.publish({
      kind: 'cursor',
      sessionId: 'run-live',
      point: { space: 'desktop-logical', x: 60, y: 70, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 60, { label: 'drawn before liveness expiry' })
    await waitFor(() => overlay.getFrames().length === 0 && visibleWindows(windows).length === 0, { label: 'liveness retract' })
    assert.equal(bridge.getStatus().attached, true, 'stream stays connected after liveness retract')
    server.publish({
      kind: 'cursor',
      sessionId: 'run-live',
      point: { space: 'desktop-logical', x: 65, y: 75, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 65, { label: 'fresh event after liveness retract' })
  } finally {
    bridge.dispose()
    await server.close()
  }
})

test('worker auth rejection hides, never downgrades or auto-retries, and only resumes on a fresh trusted probe', async () => {
  const { overlay, windows } = createTestOverlay()
  const { bridge, scheduler } = createBridge(overlay)
  const server = await startWorkerSseServer({ authRejected: true, authRejectedStatus: 403 })
  try {
    assert.equal(bridge.setPort(server.port), true)
    await waitFor(() => bridge.getStatus().lastError === 'auth-rejected', { label: '403 auth rejection classified' })
    assert.equal(bridge.getStatus().attached, false)
    assert.equal(bridge.getStatus().connected, false)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].auth, 'accepted', 'bridge request shape itself matched the worker gate')
    assert.equal(server.connections, 0)
    assert.equal(overlay.getFrames().length, 0)
    assert.equal(windows().length, 0)
    assert.equal(scheduler.size, 0, 'auth rejection must not schedule an automatic retry')
    await delay(40)
    assert.equal(server.requests.length, 1, 'no silent fallback request or downgrade attempt')

    // 406 Accept rejection behaves the same way: stay hidden, no automatic retry.
    server.setAuthRejected(true, 406)
    assert.equal(bridge.setPort(server.port), true, 'a fresh trusted probe may attempt again')
    await waitFor(() => bridge.getStatus().lastError === 'auth-rejected' && server.requests.length === 2, { label: '406 auth rejection classified' })
    assert.equal(scheduler.size, 0)
    assert.equal(server.connections, 0)
    assert.equal(overlay.getFrames().length, 0)
    await delay(40)
    assert.equal(server.requests.length, 2)

    // Once the worker accepts the exact same trusted request again, events draw normally.
    server.setAuthRejected(false)
    assert.equal(bridge.setPort(server.port), true)
    await waitFor(() => bridge.getStatus().connected && bridge.getStatus().attached && server.connections === 1, { label: 'recovered after auth restored' })
    assert.equal(server.requests.length, 3)
    for (const request of server.requests) {
      assert.equal(request.method, 'GET')
      assert.equal(request.url, '/api/host/action-events')
      assert.equal(request.headers.host, `127.0.0.1:${server.port}`)
      assert.equal(request.headers.accept, 'text/event-stream')
      assert.equal(request.headers.origin, undefined)
      assert.equal(request.headers.referer, undefined)
      assert.equal(request.headers.cookie, undefined)
      assert.equal(request.headers.authorization, undefined)
      assert.equal(request.auth, 'accepted')
    }
    server.publish({
      kind: 'cursor',
      sessionId: 'run-auth-recovered',
      point: { space: 'desktop-logical', x: 88, y: 99, displayId: '1' },
    })
    await waitFor(() => overlay.getFrames()[0]?.cursor?.x === 88, { label: 'draws after auth restored' })
  } finally {
    bridge.dispose()
    await server.close()
  }
})
