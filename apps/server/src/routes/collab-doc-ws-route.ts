// [INPUT]: Hono app + WS upgrade bridge + Hocuspocus instance.
// [OUTPUT]: GET /api/collab/docs/:fileId/ws WebSocket route bridging Hono/node-ws into Hocuspocus sync protocol.
// [POS]: Hono WS adapter for T-87 collaborative documents; all auth happens in Hocuspocus onAuthenticate via Drive ACL.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Hocuspocus } from '@hocuspocus/server'
import type { Hono } from 'hono'

type ClientConnection = ReturnType<Hocuspocus['handleConnection']>

export const registerCollabDocWsRoute = (app: Hono, upgradeWebSocket: any, hocuspocus: Hocuspocus<any>) => {
  app.get('/api/collab/docs/:fileId/ws', upgradeWebSocket((c: any) => {
    const request = c.req.raw as Request
    let connection: ClientConnection | null = null
    return {
      onOpen(_event: Event, ws: any) {
        connection = hocuspocus.handleConnection(ws, request)
      },
      onMessage(event: MessageEvent, _ws: any) {
        if (!connection) return
        const data = event.data
        const bytes = typeof data === 'string'
          ? new TextEncoder().encode(data)
          : new Uint8Array(data as ArrayBuffer)
        connection.handleMessage(bytes)
      },
      onClose(event: any, _ws: any) {
        connection?.handleClose(event)
        connection = null
      },
      onError() {
        connection?.handleClose()
        connection = null
      },
    }
  }))
}
