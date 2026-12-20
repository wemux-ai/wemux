// [INPUT]: Owner query token, Computer id, and live Computer action/lease event subscriptions.
// [OUTPUT]: /api/computers/:id/events/ws owner-only WebSocket stream with snapshot + live action/lease envelopes.
// [POS]: Browser overlay event transport for the Computer console (P2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono } from 'hono'
import type { ComputerEventWsServerMessage } from '@shared/types'
import { parseTokenUserId } from '../repositories/auth'
import { computerRegistryService, type ComputerRegistryService } from '../services/computer-registry-service'
import { computerEventService, type ComputerEventService } from '../services/computer-event-service'
import { computerControlLeaseService, type ComputerControlLeaseService } from '../services/computer-control-lease-service'

export interface ComputerEventsWsRouteOptions {
  registryService?: ComputerRegistryService
  eventService?: ComputerEventService
  leaseService?: ComputerControlLeaseService
  now?: () => string
}

const safeClose = (ws: any, code: number, reason: string) => {
  try {
    ws.close(code, reason)
  } catch {
    // Ignore already closed sockets.
  }
}

export const registerComputerEventsWsRoute = (
  app: Hono,
  upgradeWebSocket: any,
  options: ComputerEventsWsRouteOptions = {},
) => {
  const registryService = options.registryService ?? computerRegistryService
  const eventService = options.eventService ?? computerEventService
  const leaseService = options.leaseService ?? computerControlLeaseService
  const now = options.now ?? (() => new Date().toISOString())

  app.get(
    '/api/computers/:id/events/ws',
    async (c, next) => {
      const token = c.req.query('token') || c.req.header('Authorization')?.replace(/^Bearer\s+/, '')
      const userId = token ? parseTokenUserId(token) : null
      if (!userId) {
        return c.json({ code: 'unauthorized', message: '未登录' }, 401)
      }
      const computerId = c.req.param('id')?.trim() || ''
      const owned = await registryService.getComputer(userId, computerId)
      if (!owned.ok) {
        return c.json({ code: 'forbidden', message: '电脑不存在或无权访问。' }, owned.status as 403)
      }
      ;(c as any).set('computerEventsUserId', userId)
      ;(c as any).set('computerEventsComputerId', computerId)
      await next()
    },
    upgradeWebSocket((c: any) => {
      const computerId = c.get('computerEventsComputerId') as string
      let unsubscribe: (() => void) | null = null

      const sendMessage = (ws: any, message: ComputerEventWsServerMessage) => {
        try {
          ws.send(JSON.stringify(message))
        } catch {
          // Socket closed between checks.
        }
      }

      return {
        async onOpen(_: Event, ws: any) {
          try {
            const lease = await leaseService.getLeaseState({ computerId })
            sendMessage(ws, {
              type: 'computer.snapshot',
              computerId,
              events: eventService.getRecentEvents(computerId, 60),
              lease,
            })
            unsubscribe = eventService.subscribe(computerId, (envelope) => {
              sendMessage(ws, envelope)
            })
          } catch (error) {
            safeClose(ws, 1011, error instanceof Error ? error.message : 'subscribe failed')
          }
        },
        onMessage(event: MessageEvent<string>, ws: any) {
          const raw = String(event.data ?? '').trim()
          if (raw === 'ping') {
            try {
              ws.send(JSON.stringify({ type: 'computer.pong', at: now() }))
            } catch {
              // Ignore.
            }
          }
        },
        onClose() {
          unsubscribe?.()
          unsubscribe = null
        },
      }
    }),
  )
}
