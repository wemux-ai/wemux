// [INPUT]: Viewer/host WebSocket query auth, Hono upgrade hooks, and optional session/relay services for tests.
// [OUTPUT]: /api/computer-desktop/viewers/ws and /api/computer-desktop/tunnels/ws WebSocket routes with auth/close-code handling.
// [POS]: HTTP upgrade/protocol boundary for Computer remote desktop WebSockets (P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import type { ComputerDesktopSessionService } from '../services/computer-desktop-session-service'
import { computerDesktopSessionService } from '../services/computer-desktop-session-service'
import type { ComputerDesktopRelayService } from '../services/computer-desktop-relay-service'
import {
  COMPUTER_DESKTOP_CLOSE_NORMAL,
  COMPUTER_DESKTOP_CLOSE_NOT_FOUND,
  COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED,
  computerDesktopRelayService,
} from '../services/computer-desktop-relay-service'

export interface ComputerDesktopWsRouteOptions {
  sessionService?: ComputerDesktopSessionService
  relayService?: ComputerDesktopRelayService
  now?: () => string
}

const getClientContext = (c: Parameters<MiddlewareHandler>[0]) => {
  const forwardedFor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  return {
    ip: forwardedFor || c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-real-ip')?.trim() || undefined,
    userAgent: c.req.header('user-agent')?.trim() || undefined,
  }
}

const viewerAttachFailureCloseCode = (reason: string) => {
  if (reason === 'session_not_found' || reason === 'viewer_not_found') {
    return COMPUTER_DESKTOP_CLOSE_NOT_FOUND
  }
  if (reason === 'session_closed') {
    return COMPUTER_DESKTOP_CLOSE_NORMAL
  }
  return COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
}

const hostAttachFailureCloseCode = (reason: string) => {
  if (reason === 'session_not_found') {
    return COMPUTER_DESKTOP_CLOSE_NOT_FOUND
  }
  if (reason === 'session_closed') {
    return COMPUTER_DESKTOP_CLOSE_NORMAL
  }
  return COMPUTER_DESKTOP_CLOSE_UNAUTHORIZED
}

export const registerComputerDesktopViewerWsRoute = (
  app: Hono,
  upgradeWebSocket: any,
  options: ComputerDesktopWsRouteOptions = {},
) => {
  const sessionService = options.sessionService ?? computerDesktopSessionService
  const relayService = options.relayService ?? computerDesktopRelayService
  const now = options.now ?? (() => new Date().toISOString())

  app.get(
    '/api/computer-desktop/viewers/ws',
    async (c, next) => {
      const sessionId = c.req.query('session_id')?.trim() || ''
      const viewerId = c.req.query('viewer_id')?.trim() || ''
      const token = c.req.query('token')?.trim() || ''
      if (!sessionId || !viewerId || !token) {
        return c.json({ code: 'unauthorized', message: '缺少远程桌面鉴权参数。' }, 401)
      }
      const auth = await sessionService.validateViewerConnection({
        sessionId,
        viewerId,
        token,
        at: now(),
      })
      if (!auth.ok) {
        return c.json({ code: 'unauthorized', message: '远程桌面鉴权失败。' }, 401)
      }
      ;(c as any).set('computerDesktopViewerSessionId', sessionId)
      ;(c as any).set('computerDesktopViewerId', viewerId)
      await next()
    },
    upgradeWebSocket((c: any) => {
      const sessionId = c.get('computerDesktopViewerSessionId') as string
      const viewerId = c.get('computerDesktopViewerId') as string
      const context = getClientContext(c)
      let connectionId = ''
      let attachPromise: Promise<void> | null = null

      return {
        async onOpen(_: Event, ws: any) {
          attachPromise = (async () => {
            const attached = await relayService.attachViewerConnection({
              sessionId,
              viewerId,
              socket: ws,
              context,
            })
            if (!attached.ok) {
              try {
                ws.close(viewerAttachFailureCloseCode(attached.reason), attached.reason)
              } catch {
                // Ignore already closed sockets.
              }
              return
            }
            connectionId = attached.connectionId
          })()
          await attachPromise
        },
        async onMessage(event: MessageEvent<unknown>, ws: any) {
          if (!connectionId) {
            const attached = await relayService.attachViewerConnection({
              sessionId,
              viewerId,
              socket: ws,
              context,
            })
            if (!attached.ok) {
              try {
                ws.close(viewerAttachFailureCloseCode(attached.reason), attached.reason)
              } catch {
                // Ignore already closed sockets.
              }
              return
            }
            connectionId = attached.connectionId
            attachPromise = Promise.resolve()
          }
          await relayService.handleViewerMessage({
            sessionId,
            viewerId,
            connectionId,
            data: event.data,
          })
        },
        async onClose() {
          if (attachPromise) {
            await attachPromise
          }
          if (!connectionId) {
            return
          }
          await relayService.handleViewerDisconnected({
            sessionId,
            viewerId,
            connectionId,
          })
        },
      }
    }),
  )
}

export const registerComputerDesktopTunnelWsRoute = (
  app: Hono,
  upgradeWebSocket: any,
  options: ComputerDesktopWsRouteOptions = {},
) => {
  const sessionService = options.sessionService ?? computerDesktopSessionService
  const relayService = options.relayService ?? computerDesktopRelayService
  const now = options.now ?? (() => new Date().toISOString())

  app.get(
    '/api/computer-desktop/tunnels/ws',
    async (c, next) => {
      const sessionId = c.req.query('session_id')?.trim() || ''
      const token = c.req.query('token')?.trim() || ''
      if (!sessionId || !token) {
        return c.json({ code: 'unauthorized', message: '缺少宿主隧道鉴权参数。' }, 401)
      }
      const auth = await sessionService.validateHostTunnelToken({
        sessionId,
        token,
        at: now(),
      })
      if (!auth.ok) {
        return c.json({ code: 'unauthorized', message: '宿主隧道鉴权失败。' }, 401)
      }
      ;(c as any).set('computerDesktopTunnelSessionId', sessionId)
      await next()
    },
    upgradeWebSocket((c: any) => {
      const sessionId = c.get('computerDesktopTunnelSessionId') as string
      const context = getClientContext(c)
      let connectionId = ''
      let attachPromise: Promise<void> | null = null

      return {
        async onOpen(_: Event, ws: any) {
          attachPromise = (async () => {
            const attached = await relayService.attachHostConnection({
              sessionId,
              socket: ws,
              context,
            })
            if (!attached.ok) {
              try {
                ws.close(hostAttachFailureCloseCode(attached.reason), attached.reason)
              } catch {
                // Ignore already closed sockets.
              }
              return
            }
            connectionId = attached.connectionId
          })()
          await attachPromise
        },
        async onMessage(event: MessageEvent<unknown>, ws: any) {
          if (!connectionId) {
            const attached = await relayService.attachHostConnection({
              sessionId,
              socket: ws,
              context,
            })
            if (!attached.ok) {
              try {
                ws.close(hostAttachFailureCloseCode(attached.reason), attached.reason)
              } catch {
                // Ignore already closed sockets.
              }
              return
            }
            connectionId = attached.connectionId
            attachPromise = Promise.resolve()
          }
          await relayService.handleHostMessage({
            sessionId,
            connectionId,
            data: event.data,
          })
        },
        async onClose() {
          if (attachPromise) {
            await attachPromise
          }
          if (!connectionId) {
            return
          }
          await relayService.handleHostDisconnected({
            sessionId,
            connectionId,
          })
        },
      }
    }),
  )
}

export const registerComputerDesktopWsRoutes = (
  app: Hono,
  upgradeWebSocket: any,
  options: ComputerDesktopWsRouteOptions = {},
) => {
  registerComputerDesktopViewerWsRoute(app, upgradeWebSocket, options)
  registerComputerDesktopTunnelWsRoute(app, upgradeWebSocket, options)
}
