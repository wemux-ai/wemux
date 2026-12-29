import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerActionEvent } from '@shared/types'
import { applyComputerActionEventToOverlay } from './use-computer-events'

const botActor = { actorType: 'bot' as const, id: 'bot-a', name: '狸猫' }

const event = (overrides: Partial<ComputerActionEvent>): ComputerActionEvent => ({
  id: 'event-1',
  computerId: 'computer-1',
  seq: 1,
  at: '2026-12-18T00:00:00.000Z',
  type: 'state',
  actor: botActor,
  ...overrides,
})

test('overlay reducer tracks BOT cursor, click ripples, typing and approval states', () => {
  const initial = {
    cursor: null,
    ripples: [],
    typing: null,
    state: 'idle' as const,
    activeActor: null,
  }
  const moved = applyComputerActionEventToOverlay(initial, event({
    type: 'cursor',
    data: { x: 400, y: 300, coordinateSpace: 'logical' },
    displayId: 'main',
  }))
  assert.deepEqual(moved.cursor, {
    x: 400,
    y: 300,
    displayId: 'main',
    actor: botActor,
  })

  const clicked = applyComputerActionEventToOverlay(moved, event({
    id: 'event-click',
    type: 'click',
    data: { x: 500, y: 350, button: 'left', clickCount: 1, coordinateSpace: 'logical' },
  }))
  assert.equal(clicked.ripples.length, 1)
  assert.equal(clicked.ripples[0]?.x, 500)
  assert.equal(clicked.cursor?.x, 500)

  const typed = applyComputerActionEventToOverlay(clicked, event({
    id: 'event-type',
    type: 'type',
    data: { chars: 6, redacted: true, typing: true },
  }))
  assert.equal(typed.state, 'acting')
  assert.equal(typed.typing?.chars, 6)
  assert.equal(typed.typing?.actor.name, '狸猫')

  const waiting = applyComputerActionEventToOverlay(typed, event({
    id: 'event-approval',
    type: 'approval',
    data: { state: 'waiting_approval', approvalId: 'approval-1' },
  }))
  assert.equal(waiting.state, 'waiting_approval')
  assert.equal(waiting.lastApprovalEventId, 'event-approval')

  const lost = applyComputerActionEventToOverlay(waiting, event({
    id: 'event-lost',
    type: 'control_lost',
    data: { reason: 'takeover' },
  }))
  assert.equal(lost.state, 'idle')
  assert.equal(lost.typing, null)
  assert.equal(lost.ripples.length, 0)
})
