import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createWorkerAgentCursorBridge } from './worker-bridge.mjs'
import { createTestOverlay, delay, waitFor } from './test-harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixturePath = path.join(here, 'fixtures', 'fake-worker-sse.mjs')
const visibleWindows = (windows) => windows().filter((win) => !win.destroyed && win.visible)

const startFixture = () => {
  const child = spawn(process.execPath, [fixturePath], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  let buffer = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline === -1) break
      lines.push(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
    }
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const waitLine = async (prefix, index = 0) => {
    const match = await waitFor(() => lines.filter((line) => line.startsWith(prefix))[index], { label: `fixture output ${prefix} #${index + 1}` })
    return match
  }
  return { child, lines, send, waitLine, get stderr() { return stderr } }
}

test('isolated fake worker process over real loopback SSE drives the real overlay bridge across multi-display, disconnect and reconnect', async () => {
  const fixture = startFixture()
  const { overlay, windows } = createTestOverlay()
  const bridge = createWorkerAgentCursorBridge({
    overlay,
    retryDelayMs: 15,
    maxRetryDelayMs: 30,
    logger: { warn() {} },
  })
  let childExited = false
  fixture.child.once('exit', () => {
    childExited = true
  })
  try {
    const portLine = await fixture.waitLine('PORT ')
    const port = Number(portLine.slice('PORT '.length))
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
    assert.notEqual(fixture.child.pid, process.pid, 'worker fixture runs in a separate OS process')

    assert.equal(bridge.setPort(port), true)
    await fixture.waitLine('CONNECTIONS ')
    await waitFor(() => bridge.getStatus().connected && bridge.getStatus().attached, { label: 'attached to isolated worker process' })
    assert.equal(overlay.getFrames().length, 0, 'ready does not draw or replay')

    fixture.send({
      type: 'publish',
      draft: {
        kind: 'cursor',
        sessionId: 'proc-left',
        point: { space: 'desktop-logical', x: -400, y: 20, displayId: '2' },
        target: { windowId: 'fixture-window', bounds: { x: -200, y: -100, width: 100, height: 100 } },
        windowPoint: { x: 5, y: 6 },
        input: 'press',
        chars: 3,
        text: 'fixture-secret',
        windowTitle: 'Fixture Window Title',
      },
    })
    const left = await waitFor(() => {
      const frame = overlay.getFrames().find((item) => item.displayId === 2)
      return frame?.cursor?.x === 500 && frame?.cursor?.y === 140 ? frame : null
    }, { label: 'left display local DIP from worker process' })
    assert.equal(left.phase, 'moving')
    assert.equal(JSON.stringify(left).includes('fixture-secret'), false)
    assert.equal(JSON.stringify(left).includes('Fixture Window Title'), false)
    assert.equal(visibleWindows(windows).length, 1)

    fixture.send({
      type: 'publish',
      draft: {
        kind: 'click',
        sessionId: 'proc-main',
        point: { space: 'desktop-logical', x: 250, y: 155, displayId: '1' },
        click: { button: 'left', count: 1 },
      },
    })
    const main = await waitFor(() => {
      const frame = overlay.getFrames().find((item) => item.displayId === 1)
      return frame?.phase === 'clicking' && frame.ripples.length === 1 ? frame : null
    }, { label: 'main display click from worker process' })
    assert.deepEqual({ x: main.cursor.x, y: main.cursor.y }, { x: 250, y: 155 })
    assert.deepEqual({ x: main.ripples[0].x, y: main.ripples[0].y }, { x: 250, y: 155 })
    assert.deepEqual(overlay.getFrames().map((frame) => frame.displayId), [1])

    fixture.send({ type: 'drop-clients' })
    await fixture.waitLine('DROPPED ')
    await waitFor(() => !bridge.getStatus().attached && overlay.getStatus().attached === false && overlay.getFrames().length === 0, {
      label: 'immediate hide after worker process drops SSE clients',
    })
    assert.equal(visibleWindows(windows).length, 0)

    await fixture.waitLine('CONNECTIONS ', 1)
    await waitFor(() => bridge.getStatus().connected && bridge.getStatus().attached, { label: 'auto reconnect to worker process' })
    assert.equal(overlay.getFrames().length, 0, 'reconnect ready baseline never replays old clicks')
    await delay(40)
    assert.equal(overlay.getFrames().length, 0)

    fixture.send({
      type: 'publish',
      draft: {
        kind: 'cursor',
        sessionId: 'proc-after-reconnect',
        point: { space: 'desktop-logical', x: 260, y: 170, displayId: '1' },
      },
    })
    await waitFor(() => overlay.getFrames().find((frame) => frame.displayId === 1)?.cursor?.x === 260, { label: 'fresh event after reconnect' })

    fixture.child.kill('SIGTERM')
    await waitFor(() => childExited, { label: 'fixture process exit' })
    await waitFor(() => overlay.getFrames().length === 0 && bridge.getStatus().attached === false, { label: 'hide after worker process exit' })
    assert.equal(fixture.stderr, '')

    assert.equal(fixture.lines.some((line) => line.startsWith('REJECTED ')), false, 'fixture worker trusted-subscriber gate accepted every request')
    bridge.setPort(null)
    const connectionsAfterStop = bridge.getStatus().connections
    await delay(60)
    assert.equal(bridge.getStatus().connections, connectionsAfterStop, 'offline worker cancels reconnect attempts')
    assert.equal(overlay.getFrames().length, 0)
  } finally {
    bridge.dispose()
    overlay.dispose?.()
    if (!childExited) fixture.child.kill('SIGKILL')
  }
})
