// T-87 phase 0 prototype/verification server: Hono + node-ws + Hocuspocus + base/sheet HTTP API.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/proto-server.ts
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { createNodeWebSocket } from '@hono/node-ws'
import { registerCollabDocWsRoute } from '../../apps/server/src/routes/collab-doc-ws-route'
import { registerBaseRoutes } from '../../apps/server/src/routes/base-routes'
import { createCollabDocHocuspocus } from '../../apps/server/src/services/collab-doc-service'

export const createProtoApp = (options: { compactEvery?: number } = {}) => {
  const app = new Hono()
  const webSocket = createNodeWebSocket({ app })
  const { hocuspocus } = createCollabDocHocuspocus({ compactEvery: options.compactEvery ?? 20, debounceMs: 120, maxDebounceMs: 400 })
  registerCollabDocWsRoute(app, webSocket.upgradeWebSocket, hocuspocus)
  registerBaseRoutes(app)
  app.get('/api/health', (c) => c.json({ ok: true, service: 'wemux-t87-proto' }))
  return { app, webSocket, hocuspocus }
}

export const startProtoServer = async (options: { compactEvery?: number; port?: number } = {}) => {
  const { app, webSocket, hocuspocus } = createProtoApp(options)
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: options.port ?? 0 }, () => resolve(s))
  })
  webSocket.injectWebSocket(server)
  const address = server.address()
  if (!address || typeof address !== 'object') throw new Error('proto server address unavailable')
  return { app, server, hocuspocus, port: address.port, url: `http://127.0.0.1:${address.port}` }
}

const isMain = process.argv[1] && /proto-server\.ts$/.test(process.argv[1].replace(/\\/g, '/'))
if (isMain) {
  const start = await startProtoServer({ port: Number(process.env.T87_PROTO_PORT || 0) })
  console.log(`[t87-proto] listening on ${start.url}`)
}
