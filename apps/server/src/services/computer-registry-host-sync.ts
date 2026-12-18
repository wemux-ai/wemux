// [INPUT]: Executor host heartbeat/capability/offline reports and desktop session status messages.
// [OUTPUT]: Computer lastSeen/capability mirror methods with throttled audit and session host-state transitions.
// [POS]: Host-sync methods composed into the Computer registry service (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerHostCapabilities } from '@shared/types'
import type { ComputerAuditDraft, ComputerStore } from '../storage/postgres/computer-store'
import type { ComputerExecutorAdapter } from './computer-registry-support'
import { normalizeHostCapabilitySnapshot } from './computer-registry-support'

export interface ComputerHostSyncParams {
  store: ComputerStore
  executors: ComputerExecutorAdapter
  now: () => string
  lastSeenMirrorThrottleMs: number
  capabilityAuditThrottleMs: number
  createAuditDraft: (input: {
    computerId: string
    actorType: 'system'
    actorId?: string
    eventType: string
    metadata?: Record<string, unknown>
    createdAt?: string
  }) => ComputerAuditDraft
  publishEvent: (event: {
    type: 'computer_executor_offline'
    executorId: string
    computerId: string
    reason: string
    at: string
  }) => Promise<void>
}

export const createComputerHostSyncMethods = (params: ComputerHostSyncParams) => {
  const {
    store,
    executors,
    now,
    lastSeenMirrorThrottleMs,
    capabilityAuditThrottleMs,
    createAuditDraft,
    publishEvent,
  } = params
  const lastSeenMirrorAt = new Map<string, number>()
  const lastCapabilityAuditAt = new Map<string, number>()

  return {
    async recordExecutorHeartbeat(input: {
      executorId: string
      hostCapabilities?: ComputerHostCapabilities
      at: string
      computerId?: string
    }) {
      const computer = await store.getComputer(input.executorId)
      if (!computer) {
        return
      }
      if (input.computerId && input.computerId !== computer.id) {
        return
      }
      const executor = executors.getExecutor(input.executorId)
      if (executor && executor.ownerUserId !== computer.ownerUserId) {
        return
      }
      const currentMs = Date.parse(input.at) || Date.now()
      const lastSeenAtMs = lastSeenMirrorAt.get(computer.id) ?? 0
      const shouldMirrorLastSeen = currentMs - lastSeenAtMs >= lastSeenMirrorThrottleMs
      if (input.hostCapabilities) {
        const normalized = normalizeHostCapabilitySnapshot(input.hostCapabilities)
        const changed = JSON.stringify(computer.hostCapabilities ?? null) !== JSON.stringify(normalized)
        if (changed) {
          const updated = await store.updateComputerFields(computer.id, {
            hostCapabilities: normalized,
            platform: normalized.os.family || computer.platform,
            osVersion: normalized.os.version,
            arch: normalized.os.arch,
            lastSeenAt: input.at,
            updatedAt: input.at,
          })
          lastSeenMirrorAt.set(computer.id, currentMs)
          const lastAuditAtMs = lastCapabilityAuditAt.get(computer.id) ?? 0
          if (!computer.hostCapabilities || currentMs - lastAuditAtMs >= capabilityAuditThrottleMs) {
            lastCapabilityAuditAt.set(computer.id, currentMs)
            await store.appendAuditLog(createAuditDraft({
              computerId: computer.id,
              actorType: 'system',
              actorId: input.executorId,
              eventType: 'computer.capabilities.changed',
              metadata: {
                platform: updated?.platform ?? normalized.os.family,
                osVersion: normalized.os.version,
                arch: normalized.os.arch,
                screenAvailable: normalized.screen.available,
                screenPermission: normalized.screen.permission,
                encoders: normalized.screen.encoders,
                inputAvailable: normalized.input.available,
                inputPermission: normalized.input.permission,
              },
              createdAt: input.at,
            }))
          }
        } else if (shouldMirrorLastSeen) {
          await store.updateComputerFields(computer.id, { lastSeenAt: input.at })
          lastSeenMirrorAt.set(computer.id, currentMs)
        }
        return
      }
      if (shouldMirrorLastSeen) {
        await store.updateComputerFields(computer.id, { lastSeenAt: input.at })
        lastSeenMirrorAt.set(computer.id, currentMs)
      }
    },

    async handleExecutorOffline(executorId: string, reason: string) {
      const computer = await store.getComputer(executorId)
      if (!computer) {
        return
      }
      const at = now()
      const changed = await store.markActiveDesktopSessionsHostDisconnected({
        computerId: computer.id,
        at,
      })
      if (changed.length > 0) {
        await publishEvent({
          type: 'computer_executor_offline',
          executorId,
          computerId: computer.id,
          reason,
          at,
        })
      }
    },

    async handleDesktopSessionStatus(input: {
      executorId: string
      sessionId: string
      status: 'connecting' | 'open' | 'closed' | 'error'
      message?: string
      at: string
    }) {
      const session = await store.getDesktopSession(input.sessionId)
      if (!session || session.computerId !== input.executorId) {
        return
      }
      if (input.status === 'connecting') {
        await store.updateDesktopSession(session.id, {
          status: 'waiting_host',
          updatedAt: input.at,
        })
        return
      }
      if (input.status === 'open') {
        await store.updateDesktopSession(session.id, {
          status: 'active',
          hostConnectedAt: input.at,
          updatedAt: input.at,
        })
        return
      }
      if (input.status === 'closed') {
        await store.closeDesktopSession({
          sessionId: session.id,
          closedAt: input.at,
          reason: input.message || 'host_closed',
        })
        return
      }
      await store.updateDesktopSession(session.id, {
        status: 'error',
        updatedAt: input.at,
      })
    },
  }
}
