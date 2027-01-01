/**
 * [INPUT]: Local mock Composio MCP + OAuth 2.1 server (DCR/PKCE/token refresh) and in-memory encrypted connection store.
 * [OUTPUT]: End-to-end verification of OAuth connect, encrypted storage, meta-tool proxy, app auth link passthrough, refresh, disconnect, user isolation, and token non-leakage.
 * [POS]: Composio Connect integration regression guard; no real Composio account or external network required.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'

import { COMPOSIO_META_TOOL_NAMES } from '@shared/composio'
import { createToken } from '../../repositories/auth'
import { registerComposioRoutes } from '../../routes/composio-routes'
import { decryptSecret } from '../secret-crypto'
import { createComposioService } from './composio-connection-service'
import { createInMemoryComposioConnectionStore } from './composio-connection-store'
import { parseUpstreamMcpResponse, selectComposioExposedTools } from './composio-mcp-proxy'

type MockState = {
  baseUrl: string
  clients: Map<string, { redirectUri: string }>
  codes: Map<string, { clientId: string; redirectUri: string; codeChallenge: string; scopes: string }>
  activeAccessTokens: Map<string, string>
  activeRefreshTokens: Map<string, string>
  tokenRequests: Array<{ grantType: string }>
  mcpCalls: Array<{ accessToken: string; method?: string; params?: Record<string, unknown> }>
  appAuthorized: boolean
  sequence: number
}

const readBody = (req: http.IncomingMessage) => new Promise<string>((resolve, reject) => {
  const chunks: Buffer[] = []
  req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  req.on('error', reject)
})

const writeJson = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const metaTools = COMPOSIO_META_TOOL_NAMES.map((name) => ({
  name,
  description: `Upstream ${name} description`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
}))

const startMockComposioServer = async () => {
  let baseUrl = ''
  const state: MockState = {
    baseUrl: '',
    clients: new Map(),
    codes: new Map(),
    activeAccessTokens: new Map(),
    activeRefreshTokens: new Map(),
    tokenRequests: [],
    mcpCalls: [],
    appAuthorized: false,
    sequence: 0,
  }

  const issueTokenPair = (clientId: string, scopes: string) => {
    state.sequence += 1
    const accessToken = `mock-access-token-${state.sequence}`
    const refreshToken = `mock-refresh-token-${state.sequence}`
    state.activeAccessTokens.set(accessToken, clientId)
    state.activeRefreshTokens.set(refreshToken, clientId)
    return { accessToken, refreshToken, scopes }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', baseUrl)
    const pathname = url.pathname

    if (pathname === '/.well-known/oauth-protected-resource' && req.method === 'GET') {
      writeJson(res, 200, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [baseUrl],
        bearer_methods_supported: ['header'],
      })
      return
    }

    if (pathname === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
      writeJson(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/oauth/authorize`,
        token_endpoint: `${baseUrl}/oauth/token`,
        registration_endpoint: `${baseUrl}/oauth/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
      })
      return
    }

    if (pathname === '/oauth/register' && req.method === 'POST') {
      const payload = JSON.parse(await readBody(req)) as {
        redirect_uris?: string[]
        token_endpoint_auth_method?: string
      }
      const redirectUri = payload.redirect_uris?.[0]
      if (!redirectUri || payload.token_endpoint_auth_method !== 'none') {
        writeJson(res, 400, { error: 'invalid_client_metadata' })
        return
      }
      state.sequence += 1
      const clientId = `mock-client-${state.sequence}`
      state.clients.set(clientId, { redirectUri })
      writeJson(res, 201, {
        client_id: clientId,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      })
      return
    }

    if (pathname === '/oauth/authorize' && req.method === 'GET') {
      const clientId = url.searchParams.get('client_id') ?? ''
      const redirectUri = url.searchParams.get('redirect_uri') ?? ''
      const codeChallenge = url.searchParams.get('code_challenge') ?? ''
      const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? ''
      const client = state.clients.get(clientId)
      if (!client || client.redirectUri !== redirectUri || !codeChallenge || codeChallengeMethod !== 'S256') {
        writeJson(res, 400, { error: 'invalid_request' })
        return
      }
      state.sequence += 1
      const code = `mock-code-${state.sequence}`
      state.codes.set(code, {
        clientId,
        redirectUri,
        codeChallenge,
        scopes: url.searchParams.get('scope') ?? 'offline_access',
      })
      const location = new URL(redirectUri)
      location.searchParams.set('code', code)
      location.searchParams.set('state', url.searchParams.get('state') ?? '')
      res.writeHead(302, { location: location.toString() })
      res.end()
      return
    }

    if (pathname === '/oauth/token' && req.method === 'POST') {
      const params = new URLSearchParams(await readBody(req))
      const grantType = params.get('grant_type') ?? ''
      state.tokenRequests.push({ grantType })
      if (grantType === 'authorization_code') {
        const code = params.get('code') ?? ''
        const entry = state.codes.get(code)
        const verifier = params.get('code_verifier') ?? ''
        if (
          !entry
          || entry.clientId !== params.get('client_id')
          || entry.redirectUri !== params.get('redirect_uri')
          || createHash('sha256').update(verifier).digest('base64url') !== entry.codeChallenge
        ) {
          writeJson(res, 400, { error: 'invalid_grant' })
          return
        }
        state.codes.delete(code)
        const tokens = issueTokenPair(entry.clientId, entry.scopes)
        writeJson(res, 200, {
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: tokens.scopes,
        })
        return
      }
      if (grantType === 'refresh_token') {
        const refreshToken = params.get('refresh_token') ?? ''
        const clientId = state.activeRefreshTokens.get(refreshToken)
        if (!clientId || clientId !== params.get('client_id')) {
          writeJson(res, 400, { error: 'invalid_grant' })
          return
        }
        state.activeRefreshTokens.delete(refreshToken)
        const tokens = issueTokenPair(clientId, 'openid profile email offline_access')
        writeJson(res, 200, {
          access_token: tokens.accessToken,
          refresh_token: tokens.refreshToken,
          token_type: 'Bearer',
          expires_in: 3600,
          scope: tokens.scopes,
        })
        return
      }
      writeJson(res, 400, { error: 'unsupported_grant_type' })
      return
    }

    if (pathname === '/app-authorize' && req.method === 'GET') {
      state.appAuthorized = true
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('mock app authorized')
      return
    }

    if (pathname === '/mcp' && req.method === 'POST') {
      const header = req.headers.authorization ?? ''
      const accessToken = header.replace(/^Bearer\s+/i, '').trim()
      if (!accessToken || !state.activeAccessTokens.has(accessToken)) {
        writeJson(res, 401, { error: 'unauthorized' }, {
          'www-authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
        })
        return
      }
      const payload = JSON.parse(await readBody(req)) as {
        id?: string | number | null
        method?: string
        params?: Record<string, unknown>
      }
      state.mcpCalls.push({ accessToken, method: payload.method, params: payload.params })
      if (payload.method === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (payload.method === 'initialize') {
        writeJson(res, 200, {
          jsonrpc: '2.0',
          id: payload.id ?? null,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'mock-composio', version: '1.0.0' },
            instructions: 'Upstream mock Composio instructions.',
          },
        }, { 'mcp-session-id': 'mock-session-1' })
        return
      }
      if (payload.method === 'tools/list') {
        writeJson(res, 200, {
          jsonrpc: '2.0',
          id: payload.id ?? null,
          result: {
            tools: [
              ...metaTools,
              { name: 'GMAIL_SEND_EMAIL', description: 'Send email', inputSchema: { type: 'object' } },
              { name: 'NOTION_CREATE_PAGE', description: 'Create page', inputSchema: { type: 'object' } },
            ],
          },
        })
        return
      }
      if (payload.method === 'tools/call') {
        const name = typeof payload.params?.name === 'string' ? payload.params.name : ''
        const args = (payload.params?.arguments ?? {}) as Record<string, unknown>
        if (name === 'COMPOSIO_SEARCH_TOOLS') {
          writeJson(res, 200, {
            jsonrpc: '2.0',
            id: payload.id ?? null,
            result: {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  query: args.query ?? '',
                  tools: [{ slug: 'GMAIL_SEND_EMAIL', toolkit: 'gmail', description: 'Send an email' }],
                  plan: ['Search Gmail tools', 'Execute GMAIL_SEND_EMAIL'],
                }),
              }],
            },
          })
          return
        }
        if (name === 'COMPOSIO_MULTI_EXECUTE_TOOL') {
          const serializedArgs = JSON.stringify(args)
          if (serializedArgs.includes('GMAIL') && !state.appAuthorized) {
            const authLink = `${baseUrl}/app-authorize?app=gmail&state=app-state-1`
            writeJson(res, 200, {
              jsonrpc: '2.0',
              id: payload.id ?? null,
              result: {
                content: [{
                  type: 'text',
                  text: `Gmail is not connected yet. Open this link to authorize in your browser: ${authLink}`,
                }],
                structuredContent: {
                  status: 'requires_auth',
                  redirect_url: authLink,
                },
              },
            })
            return
          }
          writeJson(res, 200, {
            jsonrpc: '2.0',
            id: payload.id ?? null,
            result: {
              content: [{ type: 'text', text: 'Email sent successfully' }],
            },
          })
          return
        }
        writeJson(res, 200, {
          jsonrpc: '2.0',
          id: payload.id ?? null,
          result: { content: [{ type: 'text', text: `executed ${name}` }] },
        })
        return
      }
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id: payload.id ?? null,
        error: { code: -32601, message: 'Method not found' },
      })
      return
    }

    writeJson(res, 404, { error: 'not_found' })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('mock server listen failed')
  }
  baseUrl = `http://127.0.0.1:${address.port}`
  state.baseUrl = baseUrl
  return {
    state,
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const requireTestAuth: MiddlewareHandler = async (c, next) => {
  const userId = c.req.header('x-test-user')?.trim()
  if (userId) {
    c.set('userId', userId)
  } else {
    return c.json({ message: '未登录' }, 401)
  }
  await next()
}

const browserAuthorize = async (authorizeUrl: string) => {
  const response = await fetch(authorizeUrl, { redirect: 'manual' })
  assert.equal(response.status, 302)
  const location = response.headers.get('location')
  assert.ok(location, 'mock authorize must redirect back')
  return new URL(location)
}

const mcpRequest = async (
  app: Hono,
  userId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) => {
  const response = await app.request('/api/composio/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${createToken(userId)}`,
      ...headers,
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  let json: Record<string, unknown> | null = null
  try {
    json = text.trim() ? JSON.parse(text) as Record<string, unknown> : null
  } catch {
    json = null
  }
  return { response, text, json }
}

test('Composio Connect OAuth 2.1 DCR + PKCE, encrypted store, meta-tool proxy, refresh, disconnect, isolation, and no token leakage', async () => {
  const mock = await startMockComposioServer()
  const previousEncryptionKey = process.env.SECRET_ENCRYPTION_KEY
  const previousPublicBaseUrl = process.env.WEMUX_PUBLIC_BASE_URL
  const previousViteBaseUrl = process.env.VITE_APP_BASE_URL
  const previousPublicAppUrl = process.env.PUBLIC_APP_URL
  const previousAppBaseUrl = process.env.APP_BASE_URL
  process.env.SECRET_ENCRYPTION_KEY = '11'.repeat(32)
  delete process.env.WEMUX_PUBLIC_BASE_URL
  delete process.env.VITE_APP_BASE_URL
  delete process.env.PUBLIC_APP_URL
  delete process.env.APP_BASE_URL

  const logs: string[] = []
  const originalLog = console.log
  const originalWarn = console.warn
  const originalError = console.error
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }

  try {
    const { store, records } = createInMemoryComposioConnectionStore()
    const service = createComposioService({
      store,
      config: {
        mcpUrl: `${mock.baseUrl}/mcp`,
      },
    })
    const app = new Hono()
    registerComposioRoutes(app, requireTestAuth, { service })

    const connectFlow = async (userId: string) => {
      const connectResponse = await app.request('/api/composio/connect', {
        method: 'POST',
        headers: { 'x-test-user': userId, 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo: '/integrations' }),
      })
      assert.equal(connectResponse.status, 200)
      const connectBody = await connectResponse.json() as { ok: boolean; url: string }
      assert.equal(connectBody.ok, true)
      const authorizeUrl = new URL(connectBody.url)
      assert.equal(authorizeUrl.origin, mock.baseUrl)
      assert.equal(authorizeUrl.pathname, '/oauth/authorize')
      assert.equal(authorizeUrl.searchParams.get('response_type'), 'code')
      assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
      assert.ok(authorizeUrl.searchParams.get('code_challenge'))
      assert.ok(authorizeUrl.searchParams.get('state'))
      assert.match(authorizeUrl.searchParams.get('scope') ?? '', /offline_access/)
      const redirectUri = authorizeUrl.searchParams.get('redirect_uri') ?? ''
      assert.equal(redirectUri, 'http://localhost/api/composio/oauth/callback')

      const callbackLocation = await browserAuthorize(authorizeUrl.toString())
      assert.equal(callbackLocation.origin, 'http://localhost')
      assert.equal(callbackLocation.pathname, '/api/composio/oauth/callback')
      assert.ok(callbackLocation.searchParams.get('code'))
      assert.ok(callbackLocation.searchParams.get('state'))

      const callbackResponse = await app.request(`${callbackLocation.pathname}${callbackLocation.search}`, { method: 'GET' })
      assert.equal(callbackResponse.status, 302)
      const finalLocation = callbackResponse.headers.get('location') ?? ''
      assert.match(finalLocation, /\/integrations\?composio=connected/)
      assert.doesNotMatch(finalLocation, /mock-access|mock-refresh/)
      return { authorizeUrl, redirectUri }
    }

    // 1) User A: discovery -> DCR -> PKCE authorize -> callback exchange -> encrypted storage.
    await connectFlow('user-a')
    assert.equal(mock.state.clients.size >= 1, true)
    const rawRecordA = records.get('user-a')
    assert.ok(rawRecordA)
    assert.notEqual(rawRecordA.accessTokenEncrypted, '')
    assert.notEqual(rawRecordA.accessTokenEncrypted, rawRecordA.refreshTokenEncrypted)
    assert.match(decryptSecret(rawRecordA.accessTokenEncrypted), /^mock-access-token-/)
    assert.match(decryptSecret(rawRecordA.refreshTokenEncrypted!), /^mock-refresh-token-/)
    assert.doesNotMatch(JSON.stringify(rawRecordA), /mock-access-token-|mock-refresh-token-/)

    const statusResponseA = await app.request('/api/composio/status', { headers: { 'x-test-user': 'user-a' } })
    assert.equal(statusResponseA.status, 200)
    const statusTextA = await statusResponseA.text()
    assert.doesNotMatch(statusTextA, /mock-access-token-|mock-refresh-token-/)
    const statusA = JSON.parse(statusTextA) as { status: { connected: boolean; scopes: string[] } }
    assert.equal(statusA.status.connected, true)
    assert.ok(statusA.status.scopes.includes('offline_access'))

    // 2) Proxy initialize injects usage instructions and passes session header.
    const init = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    })
    assert.equal(init.response.status, 200)
    assert.equal(init.response.headers.get('mcp-session-id'), 'mock-session-1')
    const initResult = (init.json?.result ?? {}) as { instructions?: string; serverInfo?: { name?: string } }
    assert.match(initResult.instructions ?? '', /COMPOSIO_SEARCH_TOOLS/)
    assert.match(initResult.instructions ?? '', /authorization.*link/i)
    assert.equal(initResult.serverInfo?.name, 'mock-composio')

    // 3) tools/list exposes only Composio meta-tools (upstream leaked app tools are filtered out).
    const list = await mcpRequest(app, 'user-a', { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    assert.equal(list.response.status, 200)
    const tools = ((list.json?.result ?? {}) as { tools?: Array<{ name: string; description: string }> }).tools ?? []
    assert.equal(tools.length, COMPOSIO_META_TOOL_NAMES.length)
    assert.deepEqual(new Set(tools.map((tool) => tool.name)), new Set(COMPOSIO_META_TOOL_NAMES))
    assert.equal(tools.some((tool) => tool.name.startsWith('GMAIL_') || tool.name.startsWith('NOTION_')), false)
    assert.equal(tools.every((tool) => tool.description.includes('Wemux Composio usage:')), true)

    // 4) tools/call search works through the server-attached per-user token.
    const search = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'COMPOSIO_SEARCH_TOOLS', arguments: { query: 'send an email' } },
    })
    assert.equal(search.response.status, 200)
    const searchText = ((search.json?.result ?? {}) as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? ''
    assert.match(searchText, /GMAIL_SEND_EMAIL/)
    const userAAccessToken = mock.state.mcpCalls.at(-1)?.accessToken ?? ''
    assert.match(userAAccessToken, /^mock-access-token-/)

    // 5) Unauthorized app returns an authorization link; proxy must preserve the exact URL.
    const firstExecute = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        arguments: { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: { to: 'user@example.com' } }] },
      },
    })
    assert.equal(firstExecute.response.status, 200)
    const toolResult = (firstExecute.json?.result ?? {}) as {
      content?: Array<{ text?: string }>
      structuredContent?: { redirect_url?: string }
    }
    const authLink = toolResult.structuredContent?.redirect_url ?? ''
    assert.match(authLink, /\/app-authorize\?app=gmail/)
    assert.ok(toolResult.content?.[0]?.text?.includes(authLink), 'authorization link must remain visible in tool result text')
    assert.ok(firstExecute.text.includes(authLink), 'authorization link must not be swallowed by the proxy')
    assert.doesNotMatch(firstExecute.text, /mock-access-token-|mock-refresh-token-/)

    // User authorizes the app in browser; retry succeeds.
    const authorizeAppResponse = await fetch(authLink)
    assert.equal(authorizeAppResponse.status, 200)
    assert.equal(mock.state.appAuthorized, true)
    const secondExecute = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        arguments: { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: { to: 'user@example.com' } }] },
      },
    })
    const secondText = ((secondExecute.json?.result ?? {}) as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? ''
    assert.match(secondText, /Email sent successfully/)

    // 6) Expired/revoked access token triggers automatic refresh + retry using the refresh token.
    mock.state.activeAccessTokens.clear()
    const afterRevoke = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'COMPOSIO_SEARCH_TOOLS', arguments: { query: 'again' } },
    })
    assert.equal(afterRevoke.response.status, 200)
    const afterRevokeText = ((afterRevoke.json?.result ?? {}) as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? ''
    assert.match(afterRevokeText, /GMAIL_SEND_EMAIL/)
    assert.ok(mock.state.tokenRequests.some((request) => request.grantType === 'refresh_token'))
    const refreshedAccessToken = mock.state.mcpCalls.at(-1)?.accessToken ?? ''
    assert.notEqual(refreshedAccessToken, userAAccessToken)
    assert.match(refreshedAccessToken, /^mock-access-token-/)

    // Manual refresh endpoint also rotates tokens and never returns them.
    const refreshResponse = await app.request('/api/composio/refresh', {
      method: 'POST',
      headers: { 'x-test-user': 'user-a' },
    })
    assert.equal(refreshResponse.status, 200)
    const refreshText = await refreshResponse.text()
    assert.doesNotMatch(refreshText, /mock-access-token-|mock-refresh-token-/)
    const refreshCountBefore = mock.state.tokenRequests.filter((request) => request.grantType === 'refresh_token').length
    await mcpRequest(app, 'user-a', { jsonrpc: '2.0', id: 7, method: 'tools/list' })
    assert.ok(mock.state.mcpCalls.at(-1)?.accessToken && mock.state.mcpCalls.at(-1)?.accessToken !== refreshedAccessToken)
    assert.equal(mock.state.tokenRequests.filter((request) => request.grantType === 'refresh_token').length, refreshCountBefore)

    // 7) Cross-user isolation: user B is not connected and gets no tools / explicit tool error.
    const statusBInitial = await app.request('/api/composio/status', { headers: { 'x-test-user': 'user-b' } })
    const statusBInitialJson = await statusBInitial.json() as { status: { connected: boolean } }
    assert.equal(statusBInitialJson.status.connected, false)
    const listBUnconnected = await mcpRequest(app, 'user-b', { jsonrpc: '2.0', id: 8, method: 'tools/list' })
    assert.deepEqual(((listBUnconnected.json?.result ?? {}) as { tools?: unknown[] }).tools, [])
    const callBUnconnected = await mcpRequest(app, 'user-b', {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'COMPOSIO_SEARCH_TOOLS', arguments: {} },
    })
    const callBUnconnectedResult = (callBUnconnected.json?.result ?? {}) as { isError?: boolean; content?: Array<{ text?: string }> }
    assert.equal(callBUnconnectedResult.isError, true)
    assert.match(callBUnconnectedResult.content?.[0]?.text ?? '', /尚未连接/)

    await connectFlow('user-b')
    assert.equal(records.size, 2)
    assert.notEqual(records.get('user-a')?.accessTokenEncrypted, records.get('user-b')?.accessTokenEncrypted)

    // User A uses A's token, user B uses B's token.
    await mcpRequest(app, 'user-a', { jsonrpc: '2.0', id: 10, method: 'tools/list' })
    const tokenForA = mock.state.mcpCalls.at(-1)?.accessToken ?? ''
    await mcpRequest(app, 'user-b', { jsonrpc: '2.0', id: 11, method: 'tools/list' })
    const tokenForB = mock.state.mcpCalls.at(-1)?.accessToken ?? ''
    assert.match(tokenForA, /^mock-access-token-/)
    assert.match(tokenForB, /^mock-access-token-/)
    assert.notEqual(tokenForA, tokenForB)

    // 8) Disconnect user A: local row removed, A loses access, B remains connected.
    const disconnectA = await app.request('/api/composio/connection', {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-a' },
    })
    assert.equal(disconnectA.status, 200)
    const disconnectAJson = await disconnectA.json() as { ok: boolean; disconnected: boolean }
    assert.equal(disconnectAJson.disconnected, true)
    assert.equal(records.has('user-a'), false)
    const statusAAfter = await app.request('/api/composio/status', { headers: { 'x-test-user': 'user-a' } })
    const statusAAfterJson = await statusAAfter.json() as { status: { connected: boolean } }
    assert.equal(statusAAfterJson.status.connected, false)
    const callAAfterDisconnect = await mcpRequest(app, 'user-a', {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'COMPOSIO_SEARCH_TOOLS', arguments: {} },
    })
    const callAAfterDisconnectResult = (callAAfterDisconnect.json?.result ?? {}) as { isError?: boolean }
    assert.equal(callAAfterDisconnectResult.isError, true)
    const listBAfter = await mcpRequest(app, 'user-b', { jsonrpc: '2.0', id: 13, method: 'tools/list' })
    const toolsBAfter = ((listBAfter.json?.result ?? {}) as { tools?: unknown[] }).tools ?? []
    assert.equal(toolsBAfter.length, COMPOSIO_META_TOOL_NAMES.length)

    // 9) Runtime auth rejects missing/invalid credentials and invalid callback state is safe.
    const unauthorized = await app.request('/api/composio/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 14, method: 'tools/list' }),
    })
    assert.equal(unauthorized.status, 401)
    const invalidToken = await app.request('/api/composio/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: 'Bearer not-a-valid-token' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 15, method: 'tools/list' }),
    })
    assert.equal(invalidToken.status, 401)
    const badCallback = await app.request('/api/composio/oauth/callback?code=x&state=tampered', { method: 'GET' })
    assert.equal(badCallback.status, 302)
    assert.match(badCallback.headers.get('location') ?? '', /composio=error/)
    assert.match(badCallback.headers.get('location') ?? '', /reason=invalid_state/)

    // 10) No token ever appeared in application logs.
    const joinedLogs = logs.join('\n')
    assert.doesNotMatch(joinedLogs, /mock-access-token-|mock-refresh-token-/)
  } finally {
    console.log = originalLog
    console.warn = originalWarn
    console.error = originalError
    if (previousEncryptionKey === undefined) {
      delete process.env.SECRET_ENCRYPTION_KEY
    } else {
      process.env.SECRET_ENCRYPTION_KEY = previousEncryptionKey
    }
    if (previousPublicBaseUrl === undefined) {
      delete process.env.WEMUX_PUBLIC_BASE_URL
    } else {
      process.env.WEMUX_PUBLIC_BASE_URL = previousPublicBaseUrl
    }
    if (previousViteBaseUrl === undefined) {
      delete process.env.VITE_APP_BASE_URL
    } else {
      process.env.VITE_APP_BASE_URL = previousViteBaseUrl
    }
    if (previousPublicAppUrl === undefined) {
      delete process.env.PUBLIC_APP_URL
    } else {
      process.env.PUBLIC_APP_URL = previousPublicAppUrl
    }
    if (previousAppBaseUrl === undefined) {
      delete process.env.APP_BASE_URL
    } else {
      process.env.APP_BASE_URL = previousAppBaseUrl
    }
    await mock.close()
  }
})

test('selectComposioExposedTools caps tool count and keeps only meta-tools when present', () => {
  const manyMetaTools = Array.from({ length: 30 }, (_, index) => ({
    name: `COMPOSIO_TOOL_${index}`,
    description: `tool ${index}`,
  }))
  const selected = selectComposioExposedTools(manyMetaTools, 20)
  assert.equal(selected.length, 20)
  assert.equal(selected.every((tool) => String(tool.name).startsWith('COMPOSIO_')), true)

  const mixed = selectComposioExposedTools([
    { name: 'GMAIL_SEND_EMAIL', description: 'app tool' },
    { name: 'COMPOSIO_SEARCH_TOOLS', description: 'meta' },
  ], 20)
  assert.deepEqual(mixed.map((tool) => tool.name), ['COMPOSIO_SEARCH_TOOLS'])

  const nonMeta = selectComposioExposedTools(
    Array.from({ length: 25 }, (_, index) => ({ name: `APP_TOOL_${index}`, description: 'app' })),
    20,
  )
  assert.equal(nonMeta.length, 20)
})

test('parseUpstreamMcpResponse accepts Streamable HTTP SSE JSON-RPC payloads', async () => {
  const sse = [
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"link https://example.test/auth?a=1&b=2"}]}}',
    '',
  ].join('\n')
  const response = new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
  const payload = await parseUpstreamMcpResponse(response)
  assert.equal(payload?.id, 1)
  const content = ((payload?.result ?? {}) as { content?: Array<{ text?: string }> }).content ?? []
  assert.equal(content[0]?.text, 'link https://example.test/auth?a=1&b=2')
})
