// [INPUT]: Executor/BOT Computer action events, lease state changes, and owner WebSocket subscribers.
// [OUTPUT]: Per-Computer monotonic seq assignment, cursor throttling, bounded replay buffer, and owner broadcast envelopes.
// [POS]: Low-bandwidth event fan-out for the Computer console BOT overlay and lease/approval banners.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerActionEvent,
  ComputerActionEventEnvelope,
  ComputerLeaseEventEnvelope,
} from '@shared/types'
import type { LeaseStateDto } from '@shared/types'

export type ComputerEventWsEnvelope = ComputerActionEventEnvelope | ComputerLeaseEventEnvelope
export type ComputerEventListener = (envelope: ComputerEventWsEnvelope) => void

const MAX_EVENTS_PER_COMPUTER = 120
const CURSOR_THROTTLE_MS = 50

export const createComputerEventService = (deps: {
  now?: () => string
  generateId?: () => string
} = {}) => {
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const seqByComputer = new Map<string, number>()
  const recentByComputer = new Map<string, ComputerActionEvent[]>()
  const subscribers = new Map<string, Set<ComputerEventListener>>()
  const lastCursorAt = new Map<string, number>()

  const nextSeq = (computerId: string, requestedSeq?: number) => {
    const current = seqByComputer.get(computerId) ?? 0
    const next = typeof requestedSeq === 'number' && Number.isFinite(requestedSeq) && requestedSeq > current
      ? Math.floor(requestedSeq)
      : current + 1
    seqByComputer.set(computerId, next)
    return next
  }

  const publishEnvelope = (computerId: string, envelope: ComputerEventWsEnvelope) => {
    const scoped = subscribers.get(computerId)
    if (!scoped) {
      return
    }
    for (const listener of [...scoped]) {
      try {
        listener(envelope)
      } catch (error) {
        console.error('[computer-event] subscriber failed', error instanceof Error ? error.message : String(error))
      }
    }
  }

  const storeEvent = (event: ComputerActionEvent) => {
    const list = recentByComputer.get(event.computerId) ?? []
    // Cursor events are coalesced: keep only the newest cursor per actor window.
    const last = list[list.length - 1]
    if (
      event.type === 'cursor'
      && last
      && last.type === 'cursor'
      && last.actor.id === event.actor.id
      && last.actor.actorType === event.actor.actorType
    ) {
      list[list.length - 1] = event
    } else {
      list.push(event)
    }
    if (list.length > MAX_EVENTS_PER_COMPUTER) {
      list.splice(0, list.length - MAX_EVENTS_PER_COMPUTER)
    }
    recentByComputer.set(event.computerId, list)
  }

  const service = {
    publishActionEvent(input: Omit<ComputerActionEvent, 'id' | 'seq' | 'at'> & {
      id?: string
      seq?: number
      at?: string
    }): ComputerActionEvent | null {
      const at = input.at ?? now()
      const nowMs = Date.parse(at) || Date.now()
      if (input.type === 'cursor') {
        const key = `${input.computerId}:${input.actor.actorType}:${input.actor.id}`
        const lastAt = lastCursorAt.get(key) ?? 0
        // Coalesce within the broadcast window but keep the replay buffer updated with the latest point.
        lastCursorAt.set(key, nowMs)
        const recent = recentByComputer.get(input.computerId) ?? []
        let existing: ComputerActionEvent | undefined
        for (let index = recent.length - 1; index >= 0; index -= 1) {
          const event = recent[index]
          if (event && event.type === 'cursor' && event.actor.id === input.actor.id) {
            existing = event
            break
          }
        }
        const coalesced: ComputerActionEvent = {
          ...input,
          id: existing?.id ?? input.id ?? generateId(),
          seq: existing?.seq ?? nextSeq(input.computerId, input.seq),
          at: existing?.at ?? at,
          data: input.data,
        }
        storeEvent(coalesced)
        // Still broadcast the newest cursor position (front-end interpolates); throttling happens at frame/UI level.
        if (nowMs - lastAt >= 0) {
          publishEnvelope(input.computerId, {
            type: 'computer.action.event',
            computerId: input.computerId,
            event: coalesced,
          })
        }
        return coalesced
      }
      const event: ComputerActionEvent = {
        ...input,
        id: input.id ?? generateId(),
        seq: nextSeq(input.computerId, input.seq),
        at,
      }
      storeEvent(event)
      publishEnvelope(event.computerId, {
        type: 'computer.action.event',
        computerId: event.computerId,
        event,
      })
      return event
    },

    publishLeaseState(computerId: string, lease: LeaseStateDto, reason?: string) {
      const envelope: ComputerLeaseEventEnvelope = {
        type: 'computer.lease.event',
        computerId,
        lease,
        ...(reason ? { reason } : {}),
      }
      publishEnvelope(computerId, envelope)
      return envelope
    },

    subscribe(computerId: string, listener: ComputerEventListener) {
      const scoped = subscribers.get(computerId) ?? new Set<ComputerEventListener>()
      scoped.add(listener)
      subscribers.set(computerId, scoped)
      return () => {
        scoped.delete(listener)
        if (scoped.size === 0) {
          subscribers.delete(computerId)
        }
      }
    },

    getRecentEvents(computerId: string, limit = 50) {
      const list = recentByComputer.get(computerId) ?? []
      return list.slice(-Math.max(1, Math.min(MAX_EVENTS_PER_COMPUTER, limit)))
    },

    getSequence(computerId: string) {
      return seqByComputer.get(computerId) ?? 0
    },

    clearForTests() {
      seqByComputer.clear()
      recentByComputer.clear()
      subscribers.clear()
      lastCursorAt.clear()
    },
  }

  return service
}

export type ComputerEventService = ReturnType<typeof createComputerEventService>

export const computerEventService = createComputerEventService()

export const COMPUTER_EVENT_CURSOR_THROTTLE_MS = CURSOR_THROTTLE_MS
