import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerRecord } from './computer-store'
import { createInMemoryComputerStore } from './computer-store-memory.test-helper'

const createComputerRecord = (overrides: Partial<ComputerRecord> = {}): ComputerRecord => ({
  id: 'computer-1',
  ownerUserId: 'user-1',
  name: 'Mac Mini',
  platform: 'macos',
  approvalStatus: 'approved',
  approvalAttempts: 0,
  accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
  leaseEpoch: 0,
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

const createLeaseInput = (overrides: Partial<Parameters<ReturnType<typeof createInMemoryComputerStore>['store']['acquireControlLease']>[0]> = {}) => ({
  leaseId: 'lease-1',
  computerId: 'computer-1',
  surface: 'pointer',
  holderKind: 'human' as const,
  holderUserId: 'user-1',
  holderConnectionId: 'viewer-1',
  acquiredAt: '2026-12-18T00:00:10.000Z',
  expiresAt: '2026-12-18T00:00:25.000Z',
  ...overrides,
})

test('enrollment store consumes codes once and rejects expired codes', async () => {
  const { store } = createInMemoryComputerStore()
  await store.createEnrollment({
    id: 'enroll-1',
    ownerUserId: 'user-1',
    codeHash: 'hash-1',
    expiresAt: '2026-12-18T00:10:00.000Z',
    createdAt: '2026-12-18T00:00:00.000Z',
  })
  await store.createEnrollment({
    id: 'enroll-2',
    ownerUserId: 'user-1',
    codeHash: 'hash-2',
    expiresAt: '2026-12-18T00:05:00.000Z',
    createdAt: '2026-12-18T00:00:00.000Z',
  })

  const first = await store.consumeEnrollment('hash-1', '2026-12-18T00:01:00.000Z')
  assert.equal(first.status, 'consumed')
  const second = await store.consumeEnrollment('hash-1', '2026-12-18T00:02:00.000Z')
  assert.equal(second.status, 'used')
  const missing = await store.consumeEnrollment('missing', '2026-12-18T00:02:00.000Z')
  assert.equal(missing.status, 'missing')
  const expired = await store.consumeEnrollment('hash-2', '2026-12-18T00:06:00.000Z')
  assert.equal(expired.status, 'expired')
})

test('control lease acquire is atomic, idempotent per holder, and enforces single controller', async () => {
  const { store } = createInMemoryComputerStore()
  await store.createOrUpdateComputer(createComputerRecord())

  const [first, concurrent] = await Promise.all([
    store.acquireControlLease(createLeaseInput({ leaseId: 'lease-a', holderConnectionId: 'viewer-a' })),
    store.acquireControlLease(createLeaseInput({ leaseId: 'lease-b', holderConnectionId: 'viewer-b' })),
  ])
  const results = [first, concurrent]
  assert.equal(results.filter((result) => result.ok).length, 1)
  const winner = results.find((result) => result.ok)
  const loser = results.find((result) => !result.ok)
  assert.ok(winner && winner.ok)
  assert.ok(loser && !loser.ok)
  if (loser && !loser.ok && loser.reason === 'control_busy') {
    assert.equal(loser.holder.id, winner?.ok ? winner.lease.id : '')
  }
  assert.equal(winner?.ok ? winner.lease.epoch : 0, 1)

  const winnerInput = createLeaseInput({
    leaseId: winner?.ok ? winner.lease.id : '',
    holderConnectionId: winner?.ok ? winner.lease.holderConnectionId : '',
  })
  const idempotent = await store.acquireControlLease(winnerInput)
  assert.equal(idempotent.ok, true)
  if (idempotent.ok) {
    assert.equal(idempotent.idempotent, true)
    assert.equal(idempotent.lease.epoch, 1)
  }

  const busy = await store.acquireControlLease(createLeaseInput({
    leaseId: 'lease-c',
    holderConnectionId: 'viewer-c',
  }))
  assert.equal(busy.ok, false)
  if (!busy.ok) {
    assert.equal(busy.reason, 'control_busy')
  }

  const computer = await store.getComputer('computer-1')
  assert.equal(computer?.leaseEpoch, 1)
})

test('takeover fences the previous lease with a higher epoch and release requires holder match', async () => {
  const { store } = createInMemoryComputerStore()
  await store.createOrUpdateComputer(createComputerRecord())
  const first = await store.acquireControlLease(createLeaseInput())
  assert.equal(first.ok, true)

  const takeover = await store.takeoverControlLease({
    leaseId: 'lease-2',
    computerId: 'computer-1',
    surface: 'pointer',
    holderKind: 'human',
    holderUserId: 'user-1',
    holderConnectionId: 'viewer-2',
    acquiredAt: '2026-12-18T00:00:12.000Z',
    expiresAt: '2026-12-18T00:00:27.000Z',
  })
  assert.equal(takeover.ok, true)
  if (!takeover.ok) {
    return
  }
  assert.equal(takeover.lease.epoch, 2)
  assert.equal(takeover.previousLease?.id, 'lease-1')
  assert.equal(takeover.previousLease?.releasedAt, '2026-12-18T00:00:12.000Z')
  assert.equal(takeover.previousLease?.releaseReason, 'takeover')

  const staleHeartbeat = await store.heartbeatControlLease({
    computerId: 'computer-1',
    surface: 'pointer',
    leaseId: 'lease-1',
    epoch: 1,
    heartbeatAt: '2026-12-18T00:00:13.000Z',
    expiresAt: '2026-12-18T00:00:28.000Z',
  })
  assert.equal(staleHeartbeat, null)
  const heartbeat = await store.heartbeatControlLease({
    computerId: 'computer-1',
    surface: 'pointer',
    leaseId: 'lease-2',
    epoch: 2,
    heartbeatAt: '2026-12-18T00:00:13.000Z',
    expiresAt: '2026-12-18T00:00:28.000Z',
  })
  assert.equal(heartbeat?.expiresAt, '2026-12-18T00:00:28.000Z')

  const wrongHolderRelease = await store.releaseControlLease({
    computerId: 'computer-1',
    surface: 'pointer',
    holderConnectionId: 'viewer-1',
    releasedAt: '2026-12-18T00:00:14.000Z',
    reason: 'released',
  })
  assert.equal(wrongHolderRelease, null)
  const released = await store.releaseControlLease({
    computerId: 'computer-1',
    surface: 'pointer',
    leaseId: 'lease-2',
    holderConnectionId: 'viewer-2',
    releasedAt: '2026-12-18T00:00:14.000Z',
    reason: 'released',
  })
  assert.equal(released?.releaseReason, 'released')

  const next = await store.acquireControlLease(createLeaseInput({
    leaseId: 'lease-3',
    holderConnectionId: 'viewer-3',
    acquiredAt: '2026-12-18T00:00:20.000Z',
  }))
  assert.equal(next.ok, true)
  if (next.ok) {
    assert.equal(next.lease.epoch, 3)
  }
})

test('desktop session active uniqueness, viewer lifecycle, and session close cascade', async () => {
  const { store, state } = createInMemoryComputerStore()
  await store.createOrUpdateComputer(createComputerRecord())
  await store.acquireControlLease(createLeaseInput())

  const sessionRecord = {
    id: 'session-1',
    computerId: 'computer-1',
    ownerUserId: 'user-1',
    createdByUserId: 'user-1',
    status: 'active' as const,
    transport: 'ws-relay' as const,
    codec: 'h264' as const,
    hostTunnelTokenHash: 'tunnel-hash',
    config: { codec: 'h264' as const, maxFps: 30, maxBitrateKbps: 3000, maxWidth: 1920, maxHeight: 1080 },
    createdAt: '2026-12-18T00:00:01.000Z',
    updatedAt: '2026-12-18T00:00:01.000Z',
  }
  assert.ok(await store.createDesktopSession(sessionRecord))
  assert.equal(await store.createDesktopSession({ ...sessionRecord, id: 'session-2' }), null)

  const viewer = await store.createViewer({
    id: 'viewer-1',
    sessionId: 'session-1',
    ownerUserId: 'user-1',
    status: 'connected',
    viewerTokenHash: 'viewer-hash',
    joinedAt: '2026-12-18T00:00:02.000Z',
  })
  assert.equal(viewer.id, 'viewer-1')
  const updatedViewer = await store.updateViewer('viewer-1', {
    lastHeartbeatAt: '2026-12-18T00:00:03.000Z',
  })
  assert.equal(updatedViewer?.lastHeartbeatAt, '2026-12-18T00:00:03.000Z')
  assert.equal((await store.listViewersForSession('session-1')).length, 1)

  const closed = await store.closeDesktopSession({
    sessionId: 'session-1',
    closedAt: '2026-12-18T00:00:04.000Z',
    reason: 'owner_closed',
  })
  assert.equal(closed?.status, 'closed')
  assert.equal((await store.getViewer('viewer-1'))?.status, 'revoked')
  assert.equal(await store.getActiveControlLease('computer-1'), null)
  assert.equal(state.leases.get('lease-1')?.releaseReason, 'session_closed')
  assert.ok(await store.createDesktopSession({ ...sessionRecord, id: 'session-2' }))
})

test('revokeComputer cascades sessions/viewers/leases and returns a paginated audit trail', async () => {
  const { store } = createInMemoryComputerStore()
  await store.createOrUpdateComputer(createComputerRecord({
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  }))
  await store.createDesktopSession({
    id: 'session-1',
    computerId: 'computer-1',
    ownerUserId: 'user-1',
    createdByUserId: 'user-1',
    status: 'active',
    transport: 'ws-relay',
    codec: 'h264',
    hostTunnelTokenHash: 'tunnel-hash',
    config: { codec: 'h264', maxFps: 30, maxBitrateKbps: 3000, maxWidth: 1920, maxHeight: 1080 },
    createdAt: '2026-12-18T00:00:01.000Z',
    updatedAt: '2026-12-18T00:00:01.000Z',
  })
  await store.createViewer({
    id: 'viewer-1',
    sessionId: 'session-1',
    ownerUserId: 'user-1',
    status: 'connected',
    viewerTokenHash: 'viewer-hash',
    joinedAt: '2026-12-18T00:00:02.000Z',
  })
  await store.acquireControlLease(createLeaseInput())

  const revoked = await store.revokeComputer({
    computerId: 'computer-1',
    ownerUserId: 'user-1',
    revokedAt: '2026-12-18T00:00:05.000Z',
    revokedByUserId: 'user-1',
    reason: 'lost',
    audit: {
      id: 'audit-1',
      computerId: 'computer-1',
      actorType: 'user',
      actorId: 'user-1',
      eventType: 'computer.revoked',
      metadata: { reason: 'lost' },
      createdAt: '2026-12-18T00:00:05.000Z',
    },
  })
  assert.equal(revoked?.approvalStatus, 'revoked')
  assert.equal((await store.getActiveDesktopSession('computer-1')), null)
  assert.equal((await store.getViewer('viewer-1'))?.status, 'revoked')
  assert.equal((await store.getActiveControlLease('computer-1')), null)

  // Cross-owner revoke fails and leaves state unchanged.
  const crossOwner = await store.revokeComputer({
    computerId: 'computer-1',
    ownerUserId: 'user-2',
    revokedAt: '2026-12-18T00:00:06.000Z',
  })
  assert.equal(crossOwner, null)

  for (let index = 0; index < 4; index += 1) {
    await store.appendAuditLog({
      id: `audit-page-${index}`,
      computerId: 'computer-1',
      actorType: 'system',
      eventType: 'test.event',
      createdAt: `2026-12-18T00:00:0${index + 1}.000Z`,
    })
  }
  const page1 = await store.listAuditLogs({ computerId: 'computer-1', limit: 2 })
  assert.equal(page1.items.length, 2)
  assert.ok(page1.nextCursor)
  const [createdAt, id] = `${page1.nextCursor}`.split('|')
  const page2 = await store.listAuditLogs({
    computerId: 'computer-1',
    limit: 2,
    cursor: { createdAt, id },
  })
  assert.equal(page2.items.length, 2)
  assert.notEqual(page2.items[0]?.id, page1.items[0]?.id)
})
