import assert from 'node:assert/strict'
import test from 'node:test'

import { AGENT_CURSOR_PROTOCOL_VERSION, parseAgentCursorEvent } from './protocol.mjs'

const now = 1_800_000_000_000

const nativeEvent = (overrides = {}) => {
  const { point: pointOverrides, actor: actorOverrides, ...rest } = overrides
  return {
    v: AGENT_CURSOR_PROTOCOL_VERSION,
    kind: 'cursor',
    origin: 'native-action',
    authoritative: true,
    sessionId: 'session-1',
    seq: 1,
    emittedAt: now,
    actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux', ...actorOverrides },
    point: {
      space: 'window-screenshot',
      windowId: 'window-1',
      windowRevision: 'rev-1',
      x: 40,
      y: 60,
      screenshotWidth: 200,
      screenshotHeight: 150,
      window: {
        bounds: { x: -100, y: 50, width: 400, height: 300 },
        observedAt: now,
      },
      ...pointOverrides,
    },
    ...rest,
  }
}

test('accepts a fully-shaped authoritative native event and strips unknown fields', () => {
  const parsed = parseAgentCursorEvent({ ...nativeEvent(), secret: 'do-not-forward' }, { now })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.event.kind, 'cursor')
  assert.equal(parsed.event.sessionId, 'session-1')
  assert.equal(parsed.event.actor.actorType, 'bot')
  assert.equal(parsed.event.point.window.bounds.x, -100)
  assert.equal('secret' in parsed.event, false)
  assert.equal('secret' in parsed.event.point, false)

  const label = parseAgentCursorEvent(nativeEvent({ actor: { name: `  We${'\n'}mux\u0000  ` } }), { now })
  assert.equal(label.ok, true)
  assert.equal(label.event.actor.name, 'We mux')
})

test('accepts desktop-logical points and sanitizes click metadata', () => {
  const event = nativeEvent({
    kind: 'click',
    point: { space: 'desktop-logical', x: -500, y: 120, displayId: '2' },
  })
  delete event.point.window
  const parsed = parseAgentCursorEvent({ ...event, click: { button: 'right', count: 2 } }, { now })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.event.point, { space: 'desktop-logical', x: -500, y: 120, displayId: '2' })
  assert.deepEqual(parsed.event.click, { button: 'right', count: 2 })

  const simple = parseAgentCursorEvent(nativeEvent({ kind: 'click' }), { now })
  assert.equal(simple.ok, true)
  assert.deepEqual(simple.event.click, { button: 'left', count: 1 })
})

test('rejects demo, synthetic, unauthorised and human events so simulations never masquerade as real actions', () => {
  for (const overrides of [
    { origin: 'demo' },
    { origin: 'synthetic' },
    { authoritative: false },
    { demo: true },
    { origin: 'native-action', authorized: false, authoritative: undefined },
  ]) {
    const parsed = parseAgentCursorEvent(nativeEvent(overrides), { now })
    assert.equal(parsed.ok, false)
    assert.equal(parsed.reason, 'not-authoritative')
    assert.equal(parsed.failClosed, true)
  }
  const human = parseAgentCursorEvent(nativeEvent({ actor: { actorType: 'human' } }), { now })
  assert.equal(human.ok, false)
  assert.equal(human.reason, 'invalid-actor')
})

test('rejects malformed envelopes, coordinates, window snapshots and click values', () => {
  const cases = [
    [null, 'not-an-object'],
    [[], 'not-an-object'],
    [{ ...nativeEvent(), v: 2 }, 'unsupported-version'],
    [{ ...nativeEvent(), kind: 'teleport' }, 'unknown-kind'],
    [{ ...nativeEvent(), sessionId: '' }, 'invalid-session'],
    [{ ...nativeEvent(), seq: 0 }, 'invalid-seq'],
    [{ ...nativeEvent(), seq: 1.5 }, 'invalid-seq'],
    [{ ...nativeEvent(), emittedAt: 'now' }, 'invalid-emitted-at'],
    [{ ...nativeEvent(), point: null }, 'missing-point'],
    [nativeEvent({ point: { x: -1 } }), 'point-outside-screenshot'],
    [nativeEvent({ point: { x: Number.NaN } }), 'invalid-coordinates'],
    [nativeEvent({ point: { screenshotWidth: 0 } }), 'invalid-screenshot-size'],
    [nativeEvent({ point: { y: 151 } }), 'point-outside-screenshot'],
    [nativeEvent({ point: { windowId: '' } }), 'invalid-window-reference'],
    [nativeEvent({ point: { window: null } }), 'invalid-window-snapshot'],
    [nativeEvent({ point: { window: { bounds: { x: 0, y: 0, width: 0, height: 10 }, observedAt: now } } }), 'invalid-window-snapshot'],
    [{ ...nativeEvent(), kind: 'click', point: { ...nativeEvent().point, space: 'unknown' } }, 'unknown-coordinate-space'],
    [{ ...nativeEvent(), kind: 'click', click: { button: 'laser', count: 1 } }, 'invalid-click'],
    [{ ...nativeEvent(), kind: 'click', click: { button: 'left', count: 4 } }, 'invalid-click'],
    [{ ...nativeEvent(), kind: 'window', windowId: 'w', present: true, bounds: { x: 0, y: 0, width: 1, height: 1 } }, 'invalid-window'],
  ]
  for (const [raw, reason] of cases) {
    const parsed = parseAgentCursorEvent(raw, { now })
    assert.equal(parsed.ok, false, JSON.stringify(raw))
    assert.equal(parsed.reason, reason)
  }
})

test('drops stale replay without fail-closed, and rejects events from the future', () => {
  const stale = parseAgentCursorEvent(nativeEvent({ emittedAt: now - 2_001 }), { now })
  assert.equal(stale.ok, false)
  assert.equal(stale.reason, 'event-stale')
  assert.equal(stale.failClosed, false)

  const future = parseAgentCursorEvent(nativeEvent({ emittedAt: now + 501 }), { now })
  assert.equal(future.ok, false)
  assert.equal(future.reason, 'event-from-future')
  assert.equal(future.failClosed, true)
})

test('validates lifecycle/window events without requiring coordinates', () => {
  for (const kind of ['heartbeat', 'idle', 'stop', 'disconnect']) {
    const raw = nativeEvent({ kind })
    delete raw.actor
    delete raw.point
    const parsed = parseAgentCursorEvent(raw, { now })
    assert.equal(parsed.ok, true, kind)
    assert.equal(parsed.event.kind, kind)
  }
  const upsert = nativeEvent({
    kind: 'window',
    windowId: 'w-1',
    present: true,
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    revision: 7,
    observedAt: now,
  })
  delete upsert.actor
  delete upsert.point
  const parsedUpsert = parseAgentCursorEvent(upsert, { now })
  assert.equal(parsedUpsert.ok, true)
  assert.equal(parsedUpsert.event.revision, '7')

  const removed = nativeEvent({ kind: 'window', windowId: 'w-1', present: false })
  delete removed.actor
  delete removed.point
  const parsedRemoved = parseAgentCursorEvent(removed, { now })
  assert.equal(parsedRemoved.ok, true)
  assert.equal(parsedRemoved.event.present, false)
})
