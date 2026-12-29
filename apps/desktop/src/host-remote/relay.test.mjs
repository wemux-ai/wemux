import assert from 'node:assert/strict'
import test from 'node:test'
import { WebSocket } from 'ws'
import { encodeFrameEnvelope } from './protocol.mjs'
import { createHostRemoteRelayServer } from './relay-server.mjs'

const createClient = (wsUrl, { role, sessionId, token }) => new Promise((resolve, reject) => {
  const socket = new WebSocket(`${wsUrl}?role=${role}&session=${encodeURIComponent(sessionId)}&token=${encodeURIComponent(token)}`)
  const messages = []
  const waiters = []
  let cursor = 0
  let opened = false

  const tryResolveWaiters = () => {
    for (let index = 0; index < waiters.length; index += 1) {
      const waiter = waiters[index]
      const matchIndex = messages.findIndex((entry, messageIndex) => messageIndex >= cursor && waiter.predicate(entry))
      if (matchIndex === -1) {
        continue
      }
      cursor = matchIndex + 1
      waiters.splice(index, 1)
      index -= 1
      clearTimeout(waiter.timer)
      waiter.resolve(messages[matchIndex])
    }
  }

  socket.on('message', (data, isBinary) => {
    const entry = isBinary
      ? { binary: true, buffer: Buffer.from(data), parsed: null }
      : { binary: false, text: String(data), parsed: JSON.parse(String(data)) }
    messages.push(entry)
    tryResolveWaiters()
  })

  socket.on('open', () => {
    opened = true
    resolve({
      socket,
      messages,
      sendJson(payload) {
        socket.send(JSON.stringify(payload))
      },
      sendBinary(payload) {
        socket.send(Buffer.from(payload), { binary: true })
      },
      waitFor(predicate, timeoutMs = 2000) {
        const existingIndex = messages.findIndex((entry, index) => index >= cursor && predicate(entry))
        if (existingIndex !== -1) {
          cursor = existingIndex + 1
          return Promise.resolve(messages[existingIndex])
        }
        return new Promise((resolveWait, rejectWait) => {
          const waiter = {
            predicate,
            resolve: resolveWait,
            timer: setTimeout(() => {
              const waiterIndex = waiters.indexOf(waiter)
              if (waiterIndex !== -1) {
                waiters.splice(waiterIndex, 1)
              }
              rejectWait(new Error(`timed out waiting for relay message; seen=${messages.map((entry) => entry.binary ? 'binary' : entry.parsed?.type).join(',')}`))
            }, timeoutMs),
          }
          waiters.push(waiter)
        })
      },
      close() {
        socket.close()
      },
    })
  })

  socket.on('error', (error) => {
    if (!opened) {
      reject(error)
    }
  })
})

const expectUpgradeRejected = (url) => new Promise((resolve, reject) => {
  const socket = new WebSocket(url)
  let settled = false
  const finish = (fn, value) => {
    if (settled) {
      return
    }
    settled = true
    fn(value)
  }
  socket.once('unexpected-response', (_request, response) => {
    response.resume()
    finish(resolve, response.statusCode)
  })
  socket.once('open', () => {
    socket.close()
    finish(reject, new Error('expected websocket upgrade to be rejected'))
  })
  socket.once('error', () => {
    // The client may emit an error after the HTTP upgrade rejection.
  })
})

const closeClient = async (client) => {
  if (client.socket.readyState === WebSocket.CLOSED) {
    return
  }
  await new Promise((resolve) => {
    client.socket.once('close', resolve)
    client.socket.close()
  })
}

test('relay rejects invalid session/token upgrades', async () => {
  const relay = await createHostRemoteRelayServer({
    sessionId: 'session-auth',
    hostToken: 'host-token',
    viewerToken: 'viewer-token',
  })
  try {
    assert.equal(
      await expectUpgradeRejected(`${relay.wsUrl}?role=viewer&session=session-auth&token=wrong`),
      401,
    )
    assert.equal(
      await expectUpgradeRejected(`${relay.wsUrl}?role=viewer&session=other&token=viewer-token`),
      401,
    )
    assert.equal(
      await expectUpgradeRejected(`${relay.wsUrl}?role=host&session=session-auth&token=viewer-token`),
      401,
    )
  } finally {
    await relay.close()
  }
})

test('relay forwards frames outbound and gates input through a single-controller lease', async () => {
  const relay = await createHostRemoteRelayServer({
    sessionId: 'session-1',
    hostToken: 'host-token',
    viewerToken: 'viewer-token',
    leaseTtlMs: 1000,
  })
  const clients = []
  try {
    const host = await createClient(relay.wsUrl, { role: 'host', sessionId: 'session-1', token: 'host-token' })
    const viewer1 = await createClient(relay.wsUrl, { role: 'viewer', sessionId: 'session-1', token: 'viewer-token' })
    const viewer2 = await createClient(relay.wsUrl, { role: 'viewer', sessionId: 'session-1', token: 'viewer-token' })
    clients.push(host, viewer1, viewer2)

    const hostWelcome = await host.waitFor((entry) => entry.parsed?.type === 'session.welcome')
    const viewer1Welcome = await viewer1.waitFor((entry) => entry.parsed?.type === 'session.welcome')
    const viewer2Welcome = await viewer2.waitFor((entry) => entry.parsed?.type === 'session.welcome')
    assert.equal(hostWelcome.parsed.role, 'host')
    assert.equal(viewer1Welcome.parsed.role, 'viewer')
    assert.match(viewer1Welcome.parsed.viewerId, /^viewer-/)
    assert.notEqual(viewer1Welcome.parsed.viewerId, viewer2Welcome.parsed.viewerId)
    const viewer1Id = viewer1Welcome.parsed.viewerId

    host.sendJson({
      type: 'video.config',
      sessionId: 'session-1',
      codec: 'jpeg',
      width: 1280,
      height: 720,
      fps: 15,
      quality: 0.62,
    })
    const config = await viewer1.waitFor((entry) => entry.parsed?.type === 'video.config')
    assert.equal(config.parsed.width, 1280)
    assert.equal(config.parsed.codec, 'jpeg')

    const header = {
      type: 'video.frame',
      sessionId: 'session-1',
      seq: 0,
      codec: 'jpeg',
      width: 1280,
      height: 720,
      capturedAtMs: Date.now(),
      encodeMs: 3.5,
    }
    const payload = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0x03, 0xff, 0xd9])
    const envelope = encodeFrameEnvelope(header, payload)
    host.sendBinary(envelope)
    const frameOnViewer = await viewer1.waitFor((entry) => entry.binary)
    assert.equal(frameOnViewer.buffer.equals(Buffer.from(envelope)), true)
    const frameOnViewer2 = await viewer2.waitFor((entry) => entry.binary)
    assert.equal(frameOnViewer2.buffer.equals(Buffer.from(envelope)), true)

    host.sendBinary(Buffer.from([0, 0, 0, 1, 0xff]))
    viewer1.sendJson({ type: 'input.event', event: { kind: 'pointer.move', x: 0.5, y: 0.5 } })
    const rejectedBeforeLease = await viewer1.waitFor((entry) => entry.parsed?.type === 'input.rejected')
    assert.equal(rejectedBeforeLease.parsed.reason, 'no_control_lease')

    viewer1.sendJson({ type: 'control.request' })
    const granted = await viewer1.waitFor((entry) => (
      entry.parsed?.type === 'control.result' && entry.parsed.action === 'request' && entry.parsed.granted === true
    ))
    assert.equal(granted.parsed.state.controllerId, viewer1Id)
    await host.waitFor((entry) => (
      entry.parsed?.type === 'lease.state' && entry.parsed.controllerId === viewer1Id
    ))

    viewer2.sendJson({ type: 'control.request' })
    const denied = await viewer2.waitFor((entry) => (
      entry.parsed?.type === 'control.result' && entry.parsed.action === 'request'
    ))
    assert.equal(denied.parsed.granted, false)
    assert.equal(denied.parsed.reason, 'held_by_other')

    viewer2.sendJson({ type: 'input.event', event: { kind: 'pointer.move', x: 0.1, y: 0.1 } })
    const rejectedSecondViewer = await viewer2.waitFor((entry) => entry.parsed?.type === 'input.rejected')
    assert.equal(rejectedSecondViewer.parsed.reason, 'no_control_lease')

    viewer1.sendJson({ type: 'input.event', event: { kind: 'pointer.move', x: 2, y: 0 } })
    const rejectedInvalidInput = await viewer1.waitFor((entry) => entry.parsed?.type === 'input.rejected')
    assert.equal(rejectedInvalidInput.parsed.reason, 'invalid_input_event')

    viewer1.sendJson({
      type: 'input.event',
      event: { kind: 'pointer.move', x: 0.25, y: 0.75, extra: 'stripped' },
    })
    const inputOnHost = await host.waitFor((entry) => (
      entry.parsed?.type === 'input.event' && entry.parsed.viewerId === viewer1Id
    ))
    assert.deepEqual(inputOnHost.parsed.event, { kind: 'pointer.move', x: 0.25, y: 0.75 })
    assert.equal(host.messages.some((entry) => (
      entry.parsed?.type === 'input.event' && entry.parsed.viewerId === viewer2Welcome.parsed.viewerId
    )), false)

    viewer1.sendJson({ type: 'latency.ping', pingId: 'ping-1' })
    const pingOnHost = await host.waitFor((entry) => (
      entry.parsed?.type === 'latency.ping' && entry.parsed.pingId === 'ping-1'
    ))
    assert.equal(pingOnHost.parsed.viewerId, viewer1Id)
    host.sendJson({ type: 'latency.pong', sessionId: 'session-1', pingId: 'ping-1', viewerId: viewer1Id })
    const pongOnViewer = await viewer1.waitFor((entry) => (
      entry.parsed?.type === 'latency.pong' && entry.parsed.pingId === 'ping-1'
    ))
    assert.equal(pongOnViewer.parsed.viewerId, viewer1Id)
    assert.equal(viewer2.messages.some((entry) => entry.parsed?.type === 'latency.pong'), false)

    host.sendJson({ type: 'control.revoke', reason: 'host_revoked' })
    const revoked = await viewer1.waitFor((entry) => (
      entry.parsed?.type === 'lease.state' && entry.parsed.controllerId === null
    ))
    assert.equal(revoked.parsed.reason, 'host_revoked')

    viewer1.sendJson({ type: 'input.event', event: { kind: 'wheel', deltaX: 0, deltaY: 10, x: 0.5, y: 0.5 } })
    const rejectedAfterRevoke = await viewer1.waitFor((entry) => entry.parsed?.type === 'input.rejected')
    assert.equal(rejectedAfterRevoke.parsed.reason, 'no_control_lease')
    assert.equal(relay.stats.framesInvalid, 1)
    assert.ok(relay.stats.framesForwarded >= 2)
    assert.ok(relay.stats.inputRejected >= 4)
    assert.ok(relay.stats.inputAccepted >= 1)
  } finally {
    for (const client of clients) {
      await closeClient(client)
    }
    await relay.close()
  }
})

test('lease expires in the relay and blocks further input', async () => {
  const relay = await createHostRemoteRelayServer({
    sessionId: 'session-expiry',
    hostToken: 'host-token',
    viewerToken: 'viewer-token',
    leaseTtlMs: 80,
  })
  const clients = []
  try {
    const host = await createClient(relay.wsUrl, { role: 'host', sessionId: 'session-expiry', token: 'host-token' })
    const viewer = await createClient(relay.wsUrl, { role: 'viewer', sessionId: 'session-expiry', token: 'viewer-token' })
    clients.push(host, viewer)
    const welcome = await viewer.waitFor((entry) => entry.parsed?.type === 'session.welcome')
    const viewerId = welcome.parsed.viewerId
    await host.waitFor((entry) => entry.parsed?.type === 'session.welcome')

    viewer.sendJson({ type: 'control.request' })
    await viewer.waitFor((entry) => (
      entry.parsed?.type === 'control.result' && entry.parsed.granted === true
    ))
    await host.waitFor((entry) => (
      entry.parsed?.type === 'lease.state' && entry.parsed.controllerId === viewerId
    ))

    const expired = await host.waitFor((entry) => (
      entry.parsed?.type === 'lease.state' && entry.parsed.controllerId === null && entry.parsed.reason === 'expired'
    ), 2000)
    assert.equal(expired.parsed.controllerId, null)

    viewer.sendJson({ type: 'input.event', event: { kind: 'pointer.move', x: 0.5, y: 0.5 } })
    const rejected = await viewer.waitFor((entry) => entry.parsed?.type === 'input.rejected')
    assert.equal(rejected.parsed.reason, 'no_control_lease')
  } finally {
    for (const client of clients) {
      await closeClient(client)
    }
    await relay.close()
  }
})
