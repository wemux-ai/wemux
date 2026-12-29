import assert from 'node:assert/strict'
import test from 'node:test'

import { createAgentCursorState } from './state.mjs'

const DISPLAYS = [
  { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 },
  { id: 2, bounds: { x: -1280, y: -300, width: 1280, height: 800 }, scaleFactor: 1.5 },
]
const LEFT_WINDOW = { x: -1100, y: -100, width: 700, height: 500 }
const SCREENSHOT = { width: 1050, height: 750 }

const setup = (options = {}) => {
  let now = 100_000
  const state = createAgentCursorState({ displays: DISPLAYS, ...options })
  const advance = (ms) => {
    now += ms
    return now
  }
  const base = (kind, seq, extra = {}) => {
    const { sessionId = 's1', actor = { actorType: 'bot', id: 'bot-1', name: 'Wemux' }, ...rest } = extra
    return { kind, sessionId, seq, emittedAt: now, ...(kind === 'cursor' || kind === 'click' ? { actor } : {}), ...rest }
  }
  return {
    state,
    now: () => now,
    advance,
    cursor: (seq, extra = {}) => base('cursor', seq, extra),
    click: (seq, extra = {}) => base('click', seq, extra),
    window: (seq, extra = {}) => base('window', seq, { windowId: 'w-left', present: true, bounds: LEFT_WINDOW, revision: 'rev-1', observedAt: now, ...extra }),
    simple: (kind, seq, extra = {}) => base(kind, seq, extra),
    windowPoint: (x, y, extra = {}) => ({
      space: 'window-screenshot',
      x,
      y,
      screenshotWidth: SCREENSHOT.width,
      screenshotHeight: SCREENSHOT.height,
      windowId: 'w-left',
      windowRevision: 'rev-1',
      window: { bounds: LEFT_WINDOW, observedAt: now },
      ...extra,
    }),
  }
}

test('maps a Retina/fractional-scaled window screenshot point onto the negative-origin second display', () => {
  const t = setup()
  const inlineWindow = { bounds: LEFT_WINDOW, observedAt: t.now() }
  const first = t.state.ingest(t.cursor(1, {
    point: { space: 'window-screenshot', x: 300, y: 200, screenshotWidth: 1050, screenshotHeight: 750, windowId: 'w-left', windowRevision: 'rev-1', window: inlineWindow },
  }), t.now())
  assert.equal(first.accepted, true)
  assert.equal(first.displayId, 2)
  const frames = t.state.getFrames(t.now())
  assert.equal(frames.length, 1)
  assert.equal(frames[0].displayId, 2)
  assert.equal(frames[0].width, 1280)
  assert.equal(frames[0].height, 800)
  assert.equal(frames[0].phase, 'moving')
  assert.equal(frames[0].cursor.label, 'Wemux')
  assert.equal(frames[0].cursor.snap, false)
  assert.ok(Math.abs(frames[0].cursor.x - 380) < 1e-9)
  assert.ok(Math.abs(frames[0].cursor.y - (100 / 3 + 300)) < 1e-9)
  assert.deepEqual(frames[0].ripples, [])
  assert.equal('demo' in frames[0], false)
  assert.equal(frames[0].ripples.some((ripple) => ripple.id.includes('w-left')), false)

  t.advance(100)
  assert.equal(t.state.tick(t.now()).changed, false)
  t.advance(60)
  assert.equal(t.state.tick(t.now()).changed, true)
  assert.equal(t.state.getFrames(t.now())[0].phase, 'resting')
  assert.equal(t.state.tick(t.now()).changed, false)
  assert.equal(t.state.getFrames(t.now()).length, 1)
})

test('click lands exactly on the click point, shows a ripple, and expires after rippleMs', () => {
  const t = setup()
  t.state.ingest(t.cursor(1, { point: { space: 'desktop-logical', x: 100, y: 100 } }), t.now())
  t.advance(20)
  const clicked = t.state.ingest(t.click(2, {
    point: { space: 'window-screenshot', x: 525, y: 375, screenshotWidth: 1050, screenshotHeight: 750, windowId: 'w-left', windowRevision: 'rev-1', window: { bounds: LEFT_WINDOW, observedAt: t.now() } },
    actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux 助理' },
  }), t.now())
  assert.equal(clicked.accepted, true)
  const frames = t.state.getFrames(t.now())
  assert.equal(frames.length, 1)
  const frame = frames[0]
  assert.equal(frame.displayId, 2)
  assert.equal(frame.phase, 'clicking')
  assert.equal(frame.cursor.snap, true)
  assert.equal(frame.cursor.label, 'Wemux 助理')
  assert.ok(Math.abs(frame.cursor.x - 530) < 1e-9)
  assert.ok(Math.abs(frame.cursor.y - 450) < 1e-9)
  assert.deepEqual(frame.ripples.map(({ id, x, y, elapsed }) => ({ id, x, y, elapsed })), [
    { id: 's1:2', x: 530, y: 450, elapsed: 0 },
  ])

  t.advance(100)
  t.state.tick(t.now())
  assert.equal(t.state.getFrames(t.now())[0].phase, 'clicking')
  assert.equal(t.state.getFrames(t.now())[0].ripples.length, 1)
  t.advance(40)
  t.state.tick(t.now())
  assert.equal(t.state.getFrames(t.now())[0].phase, 'resting')
  assert.equal(t.state.getFrames(t.now())[0].ripples.length, 1)
  t.advance(380)
  t.state.tick(t.now())
  const after = t.state.getFrames(t.now())
  assert.equal(after.length, 1)
  assert.equal(after[0].ripples.length, 0)
  assert.equal(after[0].cursor.label, 'Wemux 助理')
})

test('unknown, stale, removed or revision-mismatched windows are never drawn', () => {
  const t = setup()
  const unknown = t.state.ingest(t.cursor(1, {
    point: { space: 'window-screenshot', x: 300, y: 200, screenshotWidth: 1050, screenshotHeight: 750, windowId: 'w-left', windowRevision: 'rev-1' },
  }), t.now())
  assert.equal(unknown.accepted, false)
  assert.equal(unknown.outcome, 'window-unknown')
  assert.equal(t.state.getFrames(t.now()).length, 0)

  // Window snapshot inline registers it, cursor appears.
  t.state.ingest(t.cursor(2, { point: t.windowPoint(300, 200) }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 1)
  // A re-registration under a new revision invalidates the cursor tied to the old geometry.
  t.state.ingest(t.window(3, { revision: 'rev-2', bounds: { ...LEFT_WINDOW, x: -1000 }, observedAt: t.now() }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)
  // Event still referencing rev-1 is rejected when the live window is rev-2.
  const mismatch = t.state.ingest(t.cursor(4, {
    point: { space: 'window-screenshot', x: 300, y: 200, screenshotWidth: 1050, screenshotHeight: 750, windowId: 'w-left', windowRevision: 'rev-1' },
  }), t.now())
  assert.equal(mismatch.accepted, false)
  assert.equal(mismatch.outcome, 'window-revision-mismatch')
  assert.equal(t.state.getFrames(t.now()).length, 0)

  // New click against rev-2 with the inline fresh snapshot works, then removal clears it.
  t.state.ingest(t.click(5, { point: t.windowPoint(300, 200, { windowRevision: 'rev-2', window: { bounds: { ...LEFT_WINDOW, x: -1000 }, observedAt: t.now() } }) }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 1)
  t.state.ingest(t.window(6, { present: false }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)

  // Fresh window snapshot expires after windowTtlMs without refresh.
  t.advance(500)
  t.state.ingest(t.cursor(7, { point: t.windowPoint(300, 200) }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 1)
  t.advance(1501)
  const expired = t.state.tick(t.now())
  assert.equal(expired.changed, true)
  assert.equal(t.state.getFrames(t.now()).length, 0)
  const late = t.state.ingest(t.cursor(8, { point: t.windowPoint(300, 200, { window: undefined }) }), t.now())
  assert.equal(late.accepted, false)
  assert.equal(late.outcome, 'window-unknown')
})

test('desktop-logical points use DIP directly, reject unknown displays/gaps, and follow display changes', () => {
  const t = setup()
  const placed = t.state.ingest(t.cursor(1, { point: { space: 'desktop-logical', x: -100, y: -50, displayId: '2' } }), t.now())
  assert.equal(placed.accepted, true)
  assert.equal(placed.displayId, 2)
  assert.deepEqual(t.state.getFrames(t.now())[0].cursor, { x: 1180, y: 250, label: 'Wemux', snap: false })

  const unknownDisplay = t.state.ingest(t.cursor(2, { point: { space: 'desktop-logical', x: 10, y: 10, displayId: '999' } }), t.now())
  assert.equal(unknownDisplay.outcome, 'display-unknown')
  assert.equal(t.state.getFrames(t.now()).length, 0)

  t.state.ingest(t.cursor(3, { point: { space: 'desktop-logical', x: -2000, y: 100 } }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)
  const gap = t.state.ingest(t.cursor(4, { point: { space: 'desktop-logical', x: 1500, y: 2000 } }), t.now())
  assert.equal(gap.outcome, 'outside-display')
  assert.equal(t.state.getFrames(t.now()).length, 0)

  // Display layout change: display 2 moves right of main; cursor still inside it -> remapped local coords.
  t.state.ingest(t.cursor(5, { point: { space: 'desktop-logical', x: -100, y: 50, displayId: '2' } }), t.now())
  const moved = [
    DISPLAYS[0],
    { id: 2, bounds: { x: 1440, y: 0, width: 1280, height: 800 }, scaleFactor: 1.5 },
  ]
  assert.equal(t.state.setDisplays(moved), true)
  // Point -100,50 is now outside every display -> no cursor/frames until a new real event arrives.
  assert.equal(t.state.getFrames(t.now()).length, 0)
  t.state.ingest(t.cursor(6, { point: { space: 'desktop-logical', x: 1500, y: 100 } }), t.now())
  assert.deepEqual(t.state.getFrames(t.now())[0].cursor, { x: 60, y: 100, label: 'Wemux', snap: false })

  // Removing all displays drops the frame entirely.
  t.state.setDisplays([moved[0]])
  assert.equal(t.state.getFrames(t.now()).length, 0)
})

test('sessions, sequence numbers, stop and disconnect fail closed as specified', () => {
  const t = setup()
  t.state.ingest(t.cursor(1, { point: { space: 'desktop-logical', x: 100, y: 100 } }), t.now())
  assert.equal(t.state.ingest(t.cursor(1, { point: { space: 'desktop-logical', x: 200, y: 200 } }), t.now()).outcome, 'stale-seq')
  assert.equal(t.state.getFrames(t.now())[0].cursor.x, 100)

  t.state.ingest(t.simple('stop', 2), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)
  assert.equal(t.state.getDiagnostics(t.now()).terminal, true)
  assert.equal(t.state.ingest(t.cursor(3, { point: { space: 'desktop-logical', x: 100, y: 100 } }), t.now()).outcome, 'session-terminal')

  // A fresh session may draw again; the stopped session is retired.
  const next = t.state.ingest(t.cursor(1, { sessionId: 's2', point: { space: 'desktop-logical', x: 150, y: 120 } }), t.now())
  assert.equal(next.accepted, true)
  assert.equal(t.state.getFrames(t.now())[0].cursor.x, 150)
  assert.equal(t.state.ingest(t.cursor(9, { sessionId: 's1', point: { space: 'desktop-logical', x: 10, y: 10 } }), t.now()).outcome, 'retired-session')

  t.state.ingest(t.simple('disconnect', 2, { sessionId: 's2' }), t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)
  assert.equal(t.state.getDiagnostics(t.now()).disconnected, true)
  assert.equal(t.state.ingest(t.cursor(1, { sessionId: 's3', point: { space: 'desktop-logical', x: 100, y: 100 } }), t.now()).outcome, 'disconnected')

  t.state.resetConnection()
  const resumed = t.state.ingest(t.cursor(1, { sessionId: 's4', point: { space: 'desktop-logical', x: 200, y: 200 } }), t.now())
  assert.equal(resumed.accepted, true)
  assert.equal(t.state.getFrames(t.now()).length, 1)

  t.state.failClosed('invalid-event')
  assert.equal(t.state.getFrames(t.now()).length, 0)
  assert.equal(t.state.ingest(t.cursor(2, { sessionId: 's4', point: { space: 'desktop-logical', x: 100, y: 100 } }), t.now()).outcome, 'session-terminal')
  assert.equal(t.state.ingest(t.cursor(1, { sessionId: 's5', point: { space: 'desktop-logical', x: 120, y: 130 } }), t.now()).accepted, true)
  t.state.forceStop('app-quit')
  assert.equal(t.state.getFrames(t.now()).length, 0)
})

test('heartbeats keep a resting cursor alive; silence retracts without latching the session', () => {
  const t = setup()
  const at = (seq, x = 100, y = 100, sessionId = 's1') => t.cursor(seq, { sessionId, point: { space: 'desktop-logical', x, y } })
  t.state.ingest(at(1), t.now())
  t.advance(200)
  assert.equal(t.state.tick(t.now()).changed, true)
  assert.equal(t.state.getFrames(t.now())[0].phase, 'resting')
  t.advance(1800)
  t.state.ingest(t.simple('heartbeat', 2), t.now())
  t.advance(2000)
  assert.equal(t.state.tick(t.now()).changed, false)
  assert.equal(t.state.getFrames(t.now()).length, 1)
  t.advance(1001)
  assert.equal(t.state.tick(t.now()).outcome, 'liveness-lost')
  assert.equal(t.state.getFrames(t.now()).length, 0)
  assert.equal(t.state.getDiagnostics(t.now()).terminal, false)
  // A fresh real event proves the source is back and may draw in the same session.
  assert.equal(t.state.ingest(at(3, 300, 200), t.now()).accepted, true)
  assert.equal(t.state.getFrames(t.now())[0].cursor.x, 300)
})

test('caps ripples, keeps ripples on their original display, and shows both displays concurrently', () => {
  const t = setup()
  for (let seq = 1; seq <= 10; seq += 1) {
    t.state.ingest(t.click(seq, { point: t.windowPoint(100 + seq, 100) }), t.now())
  }
  let frame = t.state.getFrames(t.now())[0]
  assert.equal(frame.ripples.length, 8)
  assert.equal(frame.ripples[0].id, 's1:3')
  assert.equal(frame.ripples.at(-1).id, 's1:10')

  t.advance(50)
  // Move cursor to main display and click there while the second display's ripples are still finishing.
  t.state.ingest(t.click(11, { point: { space: 'desktop-logical', x: 200, y: 300, displayId: '1' } }), t.now())
  const frames = t.state.getFrames(t.now())
  assert.equal(frames.length, 2)
  const onMain = frames.find((entry) => entry.displayId === 1)
  const onLeft = frames.find((entry) => entry.displayId === 2)
  assert.equal(onMain.cursor.x, 200)
  assert.equal(onMain.cursor.y, 300)
  assert.equal(onMain.ripples.length, 1)
  assert.equal(onMain.ripples[0].x, 200)
  assert.equal(onLeft.cursor, null)
  assert.equal(onLeft.ripples.length, 7)
  assert.equal(onLeft.ripples[0].id, 's1:4')
  assert.equal(onLeft.phase, 'idle')

  t.advance(470)
  t.state.tick(t.now())
  const remaining = t.state.getFrames(t.now())
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].displayId, 1)
  assert.equal(remaining[0].ripples.length, 1)
  assert.equal(remaining[0].ripples[0].id, 's1:11')
  assert.equal(remaining[0].cursor.x, 200)

  t.advance(3001)
  t.state.tick(t.now())
  assert.equal(t.state.getFrames(t.now()).length, 0)
  assert.equal(t.state.getDiagnostics(t.now()).nextTickAt, null)
})

test('idle ends the moving phase, missing actor name falls back to Wemux, and demo frames are labelled', () => {
  const t = setup({ demo: true })
  const noName = { actorType: 'bot', id: 'bot-1' }
  t.state.ingest(t.cursor(1, { actor: noName, point: { space: 'desktop-logical', x: 50, y: 60 } }), t.now())
  let frame = t.state.getFrames(t.now())[0]
  assert.equal(frame.cursor.label, 'Wemux')
  assert.equal(frame.phase, 'moving')
  assert.equal(frame.demo, true)
  t.advance(50)
  t.state.ingest(t.simple('idle', 2), t.now())
  frame = t.state.getFrames(t.now())[0]
  assert.equal(frame.phase, 'resting')
  assert.equal(frame.cursor.x, 50)
  t.state.ingest(t.cursor(3, { actor: { actorType: 'human', id: 'user' }, point: { space: 'desktop-logical', x: 1, y: 1 } }), t.now())
  assert.equal(t.state.getFrames(t.now())[0].cursor.x, 50)
})
