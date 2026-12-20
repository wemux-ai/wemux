// [INPUT]: Authoritative control-lease snapshots, control_lost messages, and host-tunnel input frames.
// [OUTPUT]: Fail-closed input admission plus immediate held-input release on control loss, lease change, or expiry.
// [POS]: Worker-side secondary fencing layer for Computer remote desktop input injection (P1.2/P1.3).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { DesktopSurface, LeaseStateDto } from '@shared/types'

export type HostInputRejectionReason = 'stale_lease' | 'lease_mismatch' | 'input_unavailable'

export interface HostInputGateState {
  lease: LeaseStateDto | null
  receivedAtMs: number | null
  localExpiresAtMs: number | null
  lastRejectionReason: HostInputRejectionReason | null
  releaseCount: number
}

export interface HostInputGateOptions {
  now?: () => number
  /** Extra local grace after the server-provided lease expiry before failing closed. */
  leaseGraceMs?: number
  /** Local fallback TTL when a controlled lease snapshot omits expiresAt. */
  defaultLeaseTtlMs?: number
  /** Called whenever previously granted input must stop (control_lost, takeover, release, expiry, reset). */
  onReleaseInputs?: () => Promise<void> | void
  onError?: (error: unknown) => void
}

export interface HostInputEvaluationInput {
  surface: DesktopSurface
  leaseId: string
  epoch: number
  seq: number
}

export type HostInputGateEvaluation =
  | { ok: true }
  | { ok: false; reason: HostInputRejectionReason }

const DEFAULT_LEASE_TTL_MS = 5_000
const DEFAULT_LEASE_GRACE_MS = 2_000

const isControlledLease = (
  lease: LeaseStateDto | null | undefined,
): lease is LeaseStateDto & { status: 'controlled'; leaseId: string; epoch: number } => (
  Boolean(
    lease
    && lease.status === 'controlled'
    && lease.surface === 'pointer'
    && typeof lease.leaseId === 'string'
    && lease.leaseId.trim().length > 0
    && typeof lease.epoch === 'number'
    && Number.isInteger(lease.epoch)
    && lease.epoch >= 0,
  )
)

export const createHostInputGate = (options: HostInputGateOptions = {}) => {
  const now = options.now ?? (() => Date.now())
  const leaseGraceMs = Math.max(0, Math.floor(options.leaseGraceMs ?? DEFAULT_LEASE_GRACE_MS))
  const defaultLeaseTtlMs = Math.max(1, Math.floor(options.defaultLeaseTtlMs ?? DEFAULT_LEASE_TTL_MS))

  let lease: LeaseStateDto | null = null
  let receivedAtMs: number | null = null
  let localExpiresAtMs: number | null = null
  let lastRejectionReason: HostInputRejectionReason | null = null
  let releaseCount = 0
  let pendingRelease: Promise<void> = Promise.resolve()

  const triggerReleaseInputs = () => {
    releaseCount += 1
    if (!options.onReleaseInputs) {
      return
    }
    const current = Promise.resolve()
      .then(() => options.onReleaseInputs?.())
      .then(() => undefined)
      .catch((error: unknown) => {
        options.onError?.(error)
      })
    pendingRelease = Promise.all([pendingRelease, current]).then(() => undefined)
  }

  const clearLease = (options_: { release: boolean }) => {
    const hadControlledLease = isControlledLease(lease)
    lease = null
    receivedAtMs = null
    localExpiresAtMs = null
    if (options_.release && hadControlledLease) {
      triggerReleaseInputs()
    }
  }

  const resolveLocalExpiry = (nextLease: LeaseStateDto & { leaseId: string; epoch: number }, atMs: number) => {
    const serverExpiresAtMs = typeof nextLease.expiresAt === 'string' ? Date.parse(nextLease.expiresAt) : Number.NaN
    const baseExpiry = Number.isFinite(serverExpiresAtMs)
      ? serverExpiresAtMs
      : atMs + defaultLeaseTtlMs
    return baseExpiry + leaseGraceMs
  }

  const applyLease = (nextLease: LeaseStateDto | null | undefined) => {
    const atMs = now()
    if (!isControlledLease(nextLease)) {
      clearLease({ release: true })
      return { controlled: false, released: false }
    }

    const previousLease = isControlledLease(lease) ? lease : null
    const isLeaseChange = Boolean(
      previousLease
      && (previousLease.leaseId !== nextLease.leaseId || previousLease.epoch !== nextLease.epoch),
    )
    if (isLeaseChange) {
      // New holder / new epoch (including takeover): stop injecting under the old lease immediately.
      triggerReleaseInputs()
    }
    lease = {
      status: 'controlled',
      surface: 'pointer',
      leaseId: nextLease.leaseId,
      epoch: nextLease.epoch,
      ...(nextLease.holder ? { holder: { ...nextLease.holder } } : {}),
      ...(nextLease.acquiredAt ? { acquiredAt: nextLease.acquiredAt } : {}),
      ...(nextLease.expiresAt ? { expiresAt: nextLease.expiresAt } : {}),
    }
    receivedAtMs = atMs
    localExpiresAtMs = resolveLocalExpiry(nextLease, atMs)
    lastRejectionReason = null
    return { controlled: true, released: isLeaseChange }
  }

  const handleControlLost = (params: {
    surface?: DesktopSurface
    leaseId: string
    epoch: number
    reason?: string
  }) => {
    if (params.surface && params.surface !== 'pointer') {
      return { released: false }
    }
    const current = isControlledLease(lease) ? lease : null
    if (!current) {
      return { released: false }
    }
    const matches = current.leaseId === params.leaseId && current.epoch === params.epoch
    const isStaleOrCurrent = current.epoch <= params.epoch
    if (!matches && !isStaleOrCurrent) {
      return { released: false }
    }
    clearLease({ release: true })
    return { released: true }
  }

  const expireIfNeeded = (atMs: number) => {
    if (!isControlledLease(lease) || localExpiresAtMs === null) {
      return false
    }
    if (atMs <= localExpiresAtMs) {
      return false
    }
    clearLease({ release: true })
    lastRejectionReason = 'stale_lease'
    return true
  }

  const evaluateInput = (input: HostInputEvaluationInput): HostInputGateEvaluation => {
    const atMs = now()
    if (input.surface !== 'pointer') {
      lastRejectionReason = 'lease_mismatch'
      return { ok: false, reason: 'lease_mismatch' }
    }
    if (expireIfNeeded(atMs)) {
      return { ok: false, reason: 'stale_lease' }
    }
    const current = isControlledLease(lease) ? lease : null
    if (!current) {
      lastRejectionReason = 'stale_lease'
      return { ok: false, reason: 'stale_lease' }
    }
    if (current.leaseId !== input.leaseId || current.epoch !== input.epoch) {
      lastRejectionReason = 'lease_mismatch'
      return { ok: false, reason: 'lease_mismatch' }
    }
    lastRejectionReason = null
    return { ok: true }
  }

  const reset = (params: { rejectReason?: HostInputRejectionReason } = {}) => {
    clearLease({ release: true })
    if (params.rejectReason) {
      lastRejectionReason = params.rejectReason
    }
  }

  const getState = (): HostInputGateState => ({
    lease: lease ? { ...lease, ...(lease.holder ? { holder: { ...lease.holder } } : {}) } : null,
    receivedAtMs,
    localExpiresAtMs,
    lastRejectionReason,
    releaseCount,
  })

  const flush = async () => {
    await pendingRelease
  }

  return {
    applyLease,
    handleControlLost,
    evaluateInput,
    expireIfNeeded: () => expireIfNeeded(now()),
    reset,
    getState,
    flush,
  }
}

export type HostInputGate = ReturnType<typeof createHostInputGate>
