import assert from 'node:assert/strict'
import test from 'node:test'

import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import {
  createComputerControlLeaseService,
  translateDesktopInputEvent,
  type ComputerControlLeaseEvent,
  type ComputerControlLeaseServiceDependencies,
} from './computer-control-lease-service'

let clockValue = '2026-12-18T00:00:00.000Z'
let idSequence = 0

const advanceClock = (ms: number) => {
  clockValue = new Date(Date.parse(clockValue) + ms).toISOString()
}

const humanRequester = (connectionId = 'viewer-a', userId = 'user-a') => ({
  kind: 'human' as const,
  userId,
  connectionId,
  label: connectionId === 'viewer-a' ? 'MacBook' : 'iPad',
})

const agentRequester = (connectionId = 'agent-call-1', agentId = 'agent-1') => ({
  kind: 'agent' as const,
  agentId,
  connectionId,
  label: 'Ops Bot',
})

const createLeaseHarness = async (
  overrides: Partial<ComputerControlLeaseServiceDependencies> = {},
) => {
  clockValue = '2026-12-18T00:00:00.000Z'
  idSequence = 0
  const { store, state } = createInMemoryComputerStore()
  await store.createOrUpdateComputer({
    id: 'computer-1',
    ownerUserId: 'user-a',
    name: 'Studio Mac',
    platform: 'macos',
    approvalStatus: 'approved',
    approvalAttempts: 0,
    accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
    leaseEpoch: 0,
    createdAt: clockValue,
    updatedAt: clockValue,
  })
  const events: ComputerControlLeaseEvent[] = []
  const service = createComputerControlLeaseService({
    store,
    now: () => clockValue,
    generateId: () => `lease-${++idSequence}`,
    leaseTtlMs: 5_000,
    ...overrides,
  })
  service.subscribe((event) => {
    events.push(event)
  })
  return { store, state, service, events }
}

test('acquire grants a controlled lease, is idempotent per holder, and writes audit metadata without secrets', async () => {
  const { service, events, state } = await createLeaseHarness()
  const initial = await service.getLeaseState({ computerId: 'computer-1' })
  assert.deepEqual(initial, { status: 'free', surface: 'pointer' })

  const acquired = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester(),
  })
  assert.equal(acquired.ok, true)
  if (!acquired.ok) {
    return
  }
  assert.equal(acquired.idempotent, false)
  assert.equal(acquired.lease.id, 'lease-1')
  assert.equal(acquired.lease.epoch, 1)
  assert.equal(acquired.state.status, 'controlled')
  assert.equal(acquired.state.surface, 'pointer')
  assert.equal(acquired.state.epoch, 1)
  assert.deepEqual(acquired.state.holder, { kind: 'human', id: 'user-a', name: 'MacBook' })
  assert.equal(acquired.state.acquiredAt, clockValue)
  assert.equal(acquired.state.expiresAt, '2026-12-18T00:00:05.000Z')
  assert.equal(events.some((event) => event.type === 'lease_state' && event.reason === 'acquired'), true)

  advanceClock(1_000)
  const repeated = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester(),
  })
  assert.equal(repeated.ok, true)
  if (!repeated.ok) {
    return
  }
  assert.equal(repeated.idempotent, true)
  assert.equal(repeated.lease.id, 'lease-1')
  assert.equal(repeated.lease.epoch, 1)
  assert.equal(repeated.lease.expiresAt, '2026-12-18T00:00:05.000Z')

  const stateAfter = await service.getLeaseState({ computerId: 'computer-1' })
  assert.equal(stateAfter.status, 'controlled')
  assert.equal(stateAfter.leaseId, 'lease-1')
  assert.equal((await state.computers.get('computer-1'))?.leaseEpoch, 1)

  const audits = await state.audits
  const acquiredAudit = audits.find((event) => event.eventType === 'lease.acquired')
  assert.ok(acquiredAudit)
  assert.equal(acquiredAudit?.actorType, 'user')
  assert.equal(acquiredAudit?.actorId, 'user-a')
  assert.equal(acquiredAudit?.viewerId, 'viewer-a')
  assert.equal(acquiredAudit?.surface, 'pointer')
  assert.equal(acquiredAudit?.metadata?.epoch, 1)
  assert.equal(acquiredAudit?.metadata?.holderKind, 'human')
  assert.equal(audits.filter((event) => event.eventType === 'lease.acquired').length, 1)
  assert.equal(JSON.stringify(audits).includes('MacBook'), true)
  assert.equal(await service.isViewerHoldingControl({ computerId: 'computer-1', viewerId: 'viewer-a' }), true)
  assert.equal(await service.isViewerHoldingControl({ computerId: 'computer-1', viewerId: 'viewer-b' }), false)
})

test('concurrent acquire allows only one controller and returns control_busy for the loser', async () => {
  const { service, state } = await createLeaseHarness()
  const results = await Promise.all([
    service.acquire({ computerId: 'computer-1', requester: humanRequester('viewer-a') }),
    service.acquire({ computerId: 'computer-1', requester: humanRequester('viewer-b') }),
  ])
  assert.equal(results.filter((result) => result.ok).length, 1)
  const loser = results.find((result) => !result.ok)
  assert.ok(loser && !loser.ok)
  if (loser && !loser.ok) {
    assert.equal(loser.reason, 'control_busy')
    assert.ok(loser.holder)
  }
  assert.equal((await state.computers.get('computer-1'))?.leaseEpoch, 1)
  assert.equal((await state.leases.size), 1)
})

test('human takeover preempts any holder with control_lost while agent cannot preempt human or agent', async () => {
  const { service, events, state } = await createLeaseHarness()
  const first = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(first.ok, true)

  const agentAcquire = await service.acquire({
    computerId: 'computer-1',
    requester: agentRequester(),
  })
  assert.equal(agentAcquire.ok, false)
  if (!agentAcquire.ok) {
    assert.equal(agentAcquire.reason, 'control_busy')
    assert.equal(agentAcquire.humanHasPriority, true)
    assert.equal(agentAcquire.holder?.kind, 'human')
  }

  const agentTakeover = await service.takeover({
    computerId: 'computer-1',
    requester: agentRequester(),
  })
  assert.equal(agentTakeover.ok, false)
  if (!agentTakeover.ok) {
    assert.equal(agentTakeover.reason, 'control_busy')
  }

  const takeover = await service.takeover({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester('viewer-b'),
  })
  assert.equal(takeover.ok, true)
  if (!takeover.ok) {
    return
  }
  assert.equal(takeover.lease.epoch, 2)
  assert.equal(takeover.previousLease?.id, 'lease-1')
  assert.equal(takeover.previousLease?.releaseReason, 'takeover')
  const lostEvent = events.find((event) => event.type === 'control_lost')
  assert.ok(lostEvent)
  if (lostEvent?.type === 'control_lost') {
    assert.equal(lostEvent.reason, 'takeover')
    assert.equal(lostEvent.leaseId, 'lease-1')
    assert.equal(lostEvent.epoch, 1)
    assert.equal(lostEvent.holderConnectionId, 'viewer-a')
    assert.equal(lostEvent.newHolder?.kind, 'human')
  }

  const staleHeartbeat = await service.heartbeat({
    computerId: 'computer-1',
    leaseId: 'lease-1',
    epoch: 1,
    holderConnectionId: 'viewer-a',
  })
  assert.equal(staleHeartbeat.ok, false)
  if (!staleHeartbeat.ok) {
    assert.equal(staleHeartbeat.reason, 'control_lost')
  }

  const staleInput = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
    leaseId: 'lease-1',
    epoch: 1,
    seq: 0,
    event: { kind: 'pointer.move', x: 10, y: 20 },
  })
  assert.equal(staleInput.ok, false)
  if (!staleInput.ok) {
    assert.equal(staleInput.protocolReason, 'control_lost')
  }

  const wrongEpochInput = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-b',
    leaseId: takeover.lease.id,
    epoch: 1,
    seq: 0,
    event: { kind: 'pointer.move', x: 10, y: 20 },
  })
  assert.equal(wrongEpochInput.ok, false)
  if (!wrongEpochInput.ok) {
    assert.equal(wrongEpochInput.reason, 'control_lost')
    assert.equal(wrongEpochInput.protocolReason, 'control_lost')
  }

  const released = await service.release({
    computerId: 'computer-1',
    holderKind: 'human',
    holderUserId: 'user-a',
    holderConnectionId: 'viewer-b',
  })
  assert.equal(released.ok, true)

  const agentLease = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: agentRequester(),
  })
  assert.equal(agentLease.ok, true)
  if (agentLease.ok) {
    assert.equal(agentLease.lease.holderKind, 'agent')
    assert.equal(agentLease.lease.holderAgentId, 'agent-1')
    assert.equal(agentLease.lease.epoch, 3)
  }

  const agentBusy = await service.acquire({
    computerId: 'computer-1',
    requester: agentRequester('agent-call-2', 'agent-2'),
  })
  assert.equal(agentBusy.ok, false)
  if (!agentBusy.ok) {
    assert.equal(agentBusy.reason, 'control_busy')
  }
  const humanTakeoverAgent = await service.takeover({
    computerId: 'computer-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(humanTakeoverAgent.ok, true)
  if (humanTakeoverAgent.ok) {
    assert.equal(humanTakeoverAgent.lease.epoch, 4)
    assert.equal(humanTakeoverAgent.previousLease?.holderKind, 'agent')
  }
  const agentControlLost = events.filter((event) => event.type === 'control_lost').at(-1)
  assert.ok(agentControlLost && agentControlLost.type === 'control_lost')
  if (agentControlLost?.type === 'control_lost') {
    assert.equal(agentControlLost.holderKind, 'agent')
    assert.equal(agentControlLost.holderConnectionId, 'agent-call-1')
  }

  const audits = await state.audits
  assert.ok(audits.some((event) => event.eventType === 'lease.takeover'))
  assert.ok(audits.some((event) => event.eventType === 'lease.control_lost' && event.metadata?.reason === 'takeover'))
  assert.equal(JSON.stringify(audits).includes('pointer.move'), false)
})

test('heartbeat refreshes the lease, wrong holder/epoch is rejected, and sweeper expires idle leases', async () => {
  const { service, events, state } = await createLeaseHarness()
  const acquired = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester(),
  })
  assert.equal(acquired.ok, true)
  if (!acquired.ok) {
    return
  }

  const wrongHolderHeartbeat = await service.heartbeat({
    computerId: 'computer-1',
    leaseId: acquired.lease.id,
    epoch: 1,
    holderConnectionId: 'viewer-b',
  })
  assert.equal(wrongHolderHeartbeat.ok, false)
  if (!wrongHolderHeartbeat.ok) {
    assert.equal(wrongHolderHeartbeat.reason, 'not_controller')
  }

  advanceClock(3_000)
  const heartbeat = await service.heartbeat({
    computerId: 'computer-1',
    leaseId: acquired.lease.id,
    epoch: 717,
    holderConnectionId: 'viewer-a',
  })
  assert.equal(heartbeat.ok, false)
  if (!heartbeat.ok) {
    assert.equal(heartbeat.reason, 'control_lost')
  }
  const refreshed = await service.heartbeat({
    computerId: 'computer-1',
    leaseId: acquired.lease.id,
    epoch: 1,
    holderConnectionId: 'viewer-a',
  })
  assert.equal(refreshed.ok, true)
  if (refreshed.ok) {
    assert.equal(refreshed.lease.expiresAt, '2026-12-18T00:00:08.000Z')
  }

  const wrongRelease = await service.release({
    computerId: 'computer-1',
    holderKind: 'human',
    holderConnectionId: 'viewer-b',
  })
  assert.equal(wrongRelease.ok, false)
  if (!wrongRelease.ok) {
    assert.equal(wrongRelease.reason, 'not_controller')
  }

  advanceClock(6_000)
  const expired = await service.reapExpiredLeases()
  assert.equal(expired.length, 1)
  assert.equal(expired[0].id, acquired.lease.id)
  assert.equal(expired[0].releaseReason, 'heartbeat_timeout')
  assert.equal((await service.getLeaseState({ computerId: 'computer-1' })).status, 'free')
  assert.equal(events.some((event) => event.type === 'control_lost' && event.reason === 'heartbeat_timeout'), true)
  const stateEvent = events.filter((event) => event.type === 'lease_state').at(-1)
  assert.ok(stateEvent && stateEvent.type === 'lease_state')
  if (stateEvent?.type === 'lease_state') {
    assert.equal(stateEvent.reason, 'heartbeat_timeout')
    assert.equal(stateEvent.lease.status, 'free')
  }
  const audits = await state.audits
  assert.ok(audits.some((event) => event.eventType === 'lease.expired' && event.metadata?.reason === 'heartbeat_timeout'))

  const next = await service.acquire({
    computerId: 'computer-1',
    requester: humanRequester('viewer-c'),
  })
  assert.equal(next.ok, true)
  if (next.ok) {
    assert.equal(next.lease.epoch, 2)
  }
  const released = await service.release({
    computerId: 'computer-1',
    holderKind: 'human',
    holderConnectionId: 'viewer-c',
  })
  assert.equal(released.ok, true)
  if (released.ok) {
    assert.equal(released.reason, 'released')
    assert.equal(released.state.status, 'free')
  }
})

test('viewer/host disconnect and session close release the lease with matching reasons', async () => {
  const { service, events, state } = await createLeaseHarness()
  const first = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(first.ok, true)

  const wrongViewer = await service.handleViewerDisconnected({
    computerId: 'computer-1',
    viewerId: 'viewer-b',
  })
  assert.equal(wrongViewer, null)
  assert.equal((await service.getLeaseState({ computerId: 'computer-1' })).status, 'controlled')

  const viewerReleased = await service.handleViewerDisconnected({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
  })
  assert.equal(viewerReleased?.releaseReason, 'disconnected')
  assert.equal((await service.getLeaseState({ computerId: 'computer-1' })).status, 'free')
  assert.equal(events.at(-1)?.type, 'lease_state')

  const second = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(second.ok, true)
  const hostReleased = await service.handleHostDisconnected({
    computerId: 'computer-1',
    sessionId: 'session-1',
  })
  assert.equal(hostReleased?.releaseReason, 'host_disconnected')
  const hostLost = events.filter((event) => event.type === 'control_lost').at(-1)
  assert.ok(hostLost && hostLost.type === 'control_lost')
  if (hostLost?.type === 'control_lost') {
    assert.equal(hostLost.reason, 'host_disconnected')
  }

  const third = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(third.ok, true)
  const sessionReleased = await service.handleSessionClosed({
    computerId: 'computer-1',
    sessionId: 'session-1',
    reason: 'computer_revoked',
  })
  assert.equal(sessionReleased?.releaseReason, 'computer_revoked')
  const sessionLost = events.filter((event) => event.type === 'control_lost').at(-1)
  assert.ok(sessionLost && sessionLost.type === 'control_lost')
  if (sessionLost?.type === 'control_lost') {
    assert.equal(sessionLost.reason, 'computer_revoked')
  }
  assert.equal((await state.leases.get(sessionReleased?.id ?? ''))?.releaseReason, 'computer_revoked')
  assert.equal(events.filter((event) => event.type === 'lease_state').at(-1)?.type, 'lease_state')

  const fourth = await service.acquire({
    computerId: 'computer-1',
    requester: humanRequester('viewer-a'),
  })
  assert.equal(fourth.ok, true)
  const recovered = await service.recoverServerRestart()
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].releaseReason, 'server_restart')
  assert.equal((await service.getLeaseState({ computerId: 'computer-1' })).status, 'free')
  const audits = await state.audits
  assert.ok(audits.some((event) => event.eventType === 'lease.released' && event.metadata?.reason === 'server_restart'))
})

test('input validation enforces holder/epoch/expiry/monotonic seq/bounds and translates events without auditing key contents', async () => {
  const { service, state } = await createLeaseHarness()
  const acquired = await service.acquire({
    computerId: 'computer-1',
    sessionId: 'session-1',
    requester: humanRequester(),
  })
  assert.equal(acquired.ok, true)
  if (!acquired.ok) {
    return
  }

  const move = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    sessionId: 'session-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 0,
    event: { kind: 'pointer.move', x: 120, y: 240, displayId: 'display-1', extra: 'ignored' },
  })
  assert.equal(move.ok, true)
  if (move.ok) {
    assert.deepEqual(move.event, {
      kind: 'pointer.move',
      x: 120,
      y: 240,
      displayId: 'display-1',
    })
  }

  const duplicateSeq = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 0,
    event: { kind: 'pointer.move', x: 1, y: 1 },
  })
  assert.equal(duplicateSeq.ok, false)
  if (!duplicateSeq.ok) {
    assert.equal(duplicateSeq.reason, 'invalid_event')
  }

  const nonHolder = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-b',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 1,
    event: { kind: 'pointer.move', x: 1, y: 1 },
  })
  assert.equal(nonHolder.ok, false)
  if (!nonHolder.ok) {
    assert.equal(nonHolder.reason, 'not_controller')
    assert.equal(nonHolder.protocolReason, 'not_controller')
  }

  const textAccepted = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 1,
    event: { kind: 'text', text: 'hello 世界' },
  })
  assert.equal(textAccepted.ok, true)
  if (textAccepted.ok) {
    assert.deepEqual(textAccepted.event, { kind: 'text', text: 'hello 世界' })
  }

  const secret = `super-secret-${'x'.repeat(3_000)}`
  const oversizedText = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    sessionId: 'session-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 2,
    event: { kind: 'text', text: secret },
  })
  assert.equal(oversizedText.ok, false)
  if (!oversizedText.ok) {
    assert.equal(oversizedText.reason, 'invalid_event')
    assert.equal(oversizedText.protocolReason, 'not_controller')
  }

  const invalidEvents = [
    { kind: 'pointer.move', x: Number.NaN, y: 1 },
    { kind: 'pointer.move', x: -1, y: 1 },
    { kind: 'pointer.move', x: 20_000_000, y: 1 },
    { kind: 'pointer.button', x: 1, y: 1, button: 'back', action: 'down' },
    { kind: 'pointer.wheel', x: 1, y: 1, deltaX: Number.POSITIVE_INFINITY, deltaY: 0 },
    { kind: 'key.down', code: '   ' },
    { kind: 'key.up', code: 'KeyA', modifiers: ['Shift', ''] },
    { kind: 'text', text: '' },
  ]
  for (let index = 0; index < invalidEvents.length; index += 1) {
    const result = await service.validateAndTranslateInput({
      computerId: 'computer-1',
      viewerId: 'viewer-a',
      leaseId: acquired.lease.id,
      epoch: 1,
      seq: 10 + index,
      event: invalidEvents[index],
    })
    assert.equal(result.ok, false)
  }

  const keyEvent = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 100,
    event: { kind: 'key.down', code: ' KeyA ', key: ' a ', modifiers: [' Shift '] },
  })
  assert.equal(keyEvent.ok, true)
  if (keyEvent.ok) {
    assert.deepEqual(keyEvent.event, {
      kind: 'key.down',
      code: 'KeyA',
      key: 'a',
      modifiers: ['Shift'],
    })
  }

  const audits = await state.audits
  const rejectedAudits = audits.filter((event) => event.eventType === 'input.rejected')
  assert.ok(rejectedAudits.length > 0)
  assert.ok(rejectedAudits.every((event) => event.metadata?.reason !== undefined))
  const serialized = JSON.stringify(rejectedAudits)
  assert.equal(serialized.includes('super-secret'), false)
  assert.equal(serialized.includes('KeyA'), false)
  assert.equal(serialized.includes('Shift'), false)

  advanceClock(6_000)
  const expiredInput = await service.validateAndTranslateInput({
    computerId: 'computer-1',
    viewerId: 'viewer-a',
    leaseId: acquired.lease.id,
    epoch: 1,
    seq: 101,
    event: { kind: 'pointer.move', x: 1, y: 1 },
  })
  assert.equal(expiredInput.ok, false)
  if (!expiredInput.ok) {
    assert.equal(expiredInput.reason, 'lease_expired')
    assert.equal(expiredInput.protocolReason, 'lease_expired')
  }
  assert.equal((await service.getLeaseState({ computerId: 'computer-1' })).status, 'free')
})

test('translateDesktopInputEvent preserves optional displayId on button and wheel events', () => {
  assert.deepEqual(translateDesktopInputEvent({
    kind: 'pointer.button',
    x: 0.5,
    y: 0.25,
    button: 'left',
    action: 'down',
    displayId: ' display-2 ',
  }), {
    kind: 'pointer.button',
    x: 0.5,
    y: 0.25,
    button: 'left',
    action: 'down',
    displayId: 'display-2',
  })
  assert.deepEqual(translateDesktopInputEvent({
    kind: 'pointer.wheel',
    x: 0.5,
    y: 0.25,
    deltaX: 10,
    deltaY: -20,
    displayId: 'display-2',
  }), {
    kind: 'pointer.wheel',
    x: 0.5,
    y: 0.25,
    deltaX: 10,
    deltaY: -20,
    displayId: 'display-2',
  })
  assert.equal(translateDesktopInputEvent({
    kind: 'pointer.button',
    x: 0.5,
    y: 0.25,
    button: 'left',
    action: 'down',
    displayId: '   ',
  }), null)
})
