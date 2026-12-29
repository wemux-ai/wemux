// [INPUT]: Control-plane executor.host-control.lease.state messages and per-action lease fencing tokens.
// [OUTPUT]: Fail-closed local lease guard with expiry, generation fencing, control_lost callbacks, and abort hooks.
// [POS]: Worker-side second line of defense for Computer input injection (server remains authoritative).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerToolName } from '@shared/types'
import { COMPUTER_LEASE_EXEMPT_TOOLS } from '@shared/computer-policy'

export type LocalLeaseState = {
  status: 'free' | 'controlled' | 'yielded'
  leaseId?: string
  generation?: number
  epoch?: number
  holderActorType?: 'human' | 'bot'
  holderActorId?: string
  expiresAt?: string
  reason?: string
}

export type LeaseGuardInput = {
  leaseId?: string
  leaseGeneration?: number
  leaseEpoch?: number
}

export type LeaseGuardValidation =
  | { ok: true }
  | { ok: false; code: 'control_busy' | 'control_lost'; message: string }

export const createHostComputerLeaseGuard = (deps: {
  now?: () => number
  onControlLost?: (reason: string) => void | Promise<void>
} = {}) => {
  const now = deps.now ?? (() => Date.now())
  let lease: LocalLeaseState = { status: 'free' }
  let lastBotLease: { leaseId?: string; generation?: number; epoch?: number } | null = null
  const listeners = new Set<(reason: string) => void | Promise<void>>()
  if (deps.onControlLost) {
    listeners.add(deps.onControlLost)
  }

  const notifyLost = async (reason: string) => {
    for (const listener of [...listeners]) {
      try {
        await listener(reason)
      } catch (error) {
        console.error('[host-computer][lease-guard] listener failed', error instanceof Error ? error.message : String(error))
      }
    }
  }

  const isExpired = () => {
    if (!lease.expiresAt) {
      return false
    }
    const expiresAtMs = Date.parse(lease.expiresAt)
    return Number.isFinite(expiresAtMs) && expiresAtMs <= now()
  }

  const guard = {
    onControlLost(listener: (reason: string) => void | Promise<void>) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    getState(): LocalLeaseState {
      return { ...lease }
    },

    applyLeaseState(message: LocalLeaseState) {
      const previousBotLeaseActive = lease.status === 'controlled' && lease.holderActorType === 'bot'
      const next: LocalLeaseState = {
        status: message.status,
        leaseId: message.leaseId,
        generation: message.generation ?? message.epoch,
        epoch: message.epoch ?? message.generation,
        holderActorType: message.holderActorType,
        holderActorId: message.holderActorId,
        expiresAt: message.expiresAt,
        reason: message.reason,
      }
      lease = next
      if (next.status === 'controlled' && next.holderActorType === 'bot') {
        if (previousBotLeaseActive && (
          lastBotLease?.leaseId !== next.leaseId
          || (lastBotLease?.generation ?? lastBotLease?.epoch) !== next.generation
        )) {
          // Replaced by a new bot lease without explicit control_lost: still fence old action.
          void notifyLost('lease_replaced')
        }
        lastBotLease = {
          leaseId: next.leaseId,
          generation: next.generation,
          epoch: next.epoch,
        }
        return
      }
      if (previousBotLeaseActive) {
        void notifyLost(next.reason || (next.holderActorType === 'human' ? 'takeover' : next.status === 'yielded' ? 'control_lost' : 'released'))
      }
      if (next.status === 'free') {
        lastBotLease = null
      }
    },

    validateInputLease(input: LeaseGuardInput): LeaseGuardValidation {
      if (lease.status === 'controlled' && lease.holderActorType !== 'bot') {
        return { ok: false, code: 'control_busy', message: '控制权由人类持有，BOT 输入已拒绝。' }
      }
      if (lease.status === 'free' || lease.status === 'yielded') {
        return { ok: false, code: 'control_lost', message: '当前没有有效的 BOT 控制租约。' }
      }
      if (isExpired()) {
        const expiredLease = lease
        lease = { status: 'free' }
        void notifyLost('lease_expired')
        void expiredLease
        return { ok: false, code: 'control_lost', message: '本地控制租约已过期。' }
      }
      const requestedEpoch = input.leaseEpoch ?? input.leaseGeneration
      if (
        !input.leaseId
        || input.leaseId !== lease.leaseId
        || (requestedEpoch !== undefined && requestedEpoch !== (lease.epoch ?? lease.generation))
      ) {
        return { ok: false, code: 'control_lost', message: '控制租约 fencing token 不匹配。' }
      }
      return { ok: true }
    },

    isInputLeaseRequiredTool(tool: string) {
      // Shared policy list is the single source of truth: computer.read_window is read-only,
      // computer.act_window requires a live BOT lease like every other input tool.
      return !COMPUTER_LEASE_EXEMPT_TOOLS.has(tool as ComputerToolName)
    },

    reset() {
      lease = { status: 'free' }
      lastBotLease = null
    },
  }

  return guard
}

export type HostComputerLeaseGuard = ReturnType<typeof createHostComputerLeaseGuard>
