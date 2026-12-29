import assert from 'node:assert/strict'
import test from 'node:test'
import type { LeaseStateDto } from '@shared/types'
import { createHostInputGate } from './host-input-gate'

const controlledLease = (
  overrides: Partial<LeaseStateDto> = {},
): LeaseStateDto & { leaseId: string; epoch: number } => ({
  status: 'controlled',
  surface: 'pointer',
  leaseId: 'lease-1',
  epoch: 1,
  holder: { kind: 'human', id: 'user-1', name: 'Owner' },
  acquiredAt: '2026-12-18T00:00:00.000Z',
  expiresAt: '2026-12-18T00:00:05.000Z',
  ...overrides,
}) as LeaseStateDto & { leaseId: string; epoch: number }

test('input gate admits matching current lease and fails closed without one', async () => {
  let clock = Date.parse('2026-12-18T00:00:00.000Z')
  let releases = 0
  const gate = createHostInputGate({
    now: () => clock,
    onReleaseInputs: () => {
      releases += 1
    },
  })

  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, seq: 1 }),
    { ok: false, reason: 'stale_lease' },
  )
  assert.equal(gate.applyLease(controlledLease()).controlled, true)
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, seq: 2 }),
    { ok: true },
  )
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 2, seq: 3 }),
    { ok: false, reason: 'lease_mismatch' },
  )
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-2', epoch: 1, seq: 4 }),
    { ok: false, reason: 'lease_mismatch' },
  )
  assert.equal(releases, 0)
})

test('input gate releases held inputs on control_lost, takeover, free lease, and reset', async () => {
  let clock = Date.parse('2026-12-18T00:00:00.000Z')
  const releases: string[] = []
  const gate = createHostInputGate({
    now: () => clock,
    onReleaseInputs: () => {
      releases.push(`release-${releases.length + 1}`)
    },
  })

  gate.applyLease(controlledLease())
  assert.equal(gate.handleControlLost({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, reason: 'takeover' }).released, true)
  await gate.flush()
  assert.equal(releases.length, 1)
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, seq: 1 }),
    { ok: false, reason: 'stale_lease' },
  )

  // A later control_lost for an older lease must not clear a newer lease.
  gate.applyLease(controlledLease({ leaseId: 'lease-2', epoch: 2 }))
  assert.equal(gate.handleControlLost({ surface: 'pointer', leaseId: 'lease-1', epoch: 1 }).released, false)
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-2', epoch: 2, seq: 2 }),
    { ok: true },
  )

  // Takeover / new epoch releases the old holder's held inputs immediately.
  gate.applyLease(controlledLease({ leaseId: 'lease-3', epoch: 3 }))
  await gate.flush()
  assert.equal(releases.length, 2)
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-2', epoch: 2, seq: 3 }),
    { ok: false, reason: 'lease_mismatch' },
  )

  gate.applyLease({ status: 'free', surface: 'pointer' })
  await gate.flush()
  assert.equal(releases.length, 3)
  assert.equal(gate.getState().lease, null)

  gate.applyLease(controlledLease({ leaseId: 'lease-4', epoch: 4 }))
  gate.reset({ rejectReason: 'stale_lease' })
  await gate.flush()
  assert.equal(releases.length, 4)
  assert.equal(gate.getState().lastRejectionReason, 'stale_lease')
})

test('input gate expires stale leases after local grace and rejects invalid surfaces', async () => {
  let clock = Date.parse('2026-12-18T00:00:00.000Z')
  let releases = 0
  const gate = createHostInputGate({
    now: () => clock,
    leaseGraceMs: 1_000,
    onReleaseInputs: () => {
      releases += 1
    },
  })
  gate.applyLease(controlledLease({
    expiresAt: new Date(clock + 4_000).toISOString(),
  }))

  clock += 4_500
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, seq: 1 }),
    { ok: true },
  )
  clock += 600
  assert.deepEqual(
    gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-1', epoch: 1, seq: 2 }),
    { ok: false, reason: 'stale_lease' },
  )
  await gate.flush()
  assert.equal(releases, 1)
  assert.equal(gate.getState().lease, null)

  gate.applyLease(controlledLease({ leaseId: 'lease-2', epoch: 2, expiresAt: undefined }))
  assert.equal(gate.evaluateInput({ surface: 'pointer', leaseId: 'lease-2', epoch: 2, seq: 3 }).ok, true)
  assert.deepEqual(
    gate.evaluateInput({ surface: 'browser' as never, leaseId: 'lease-2', epoch: 2, seq: 4 }),
    { ok: false, reason: 'lease_mismatch' },
  )
})

test('input gate treats malformed controlled leases as free', () => {
  const gate = createHostInputGate()
  const result = gate.applyLease({ status: 'controlled', surface: 'pointer' })
  assert.equal(result.controlled, false)
  assert.equal(gate.getState().lease, null)
})
