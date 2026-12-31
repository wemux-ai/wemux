/**
 * [INPUT]: Mock OAuth 2.1 AS/MCP server configuration.
 * [OUTPUT]: Local HTTP server implementing protected-resource metadata, AS metadata, optional DCR, authorize, token/refresh, and MCP JSON-RPC.
 * [POS]: Local verification helper for remote MCP OAuth DCR/manual flows (no external account/network required).
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export type MockRemoteMcpServerConfig = {
  supportDcr?: boolean
  dcrClientSecret?: string
  manualClient?: { clientId: string; clientSecret?: string }
  requireClientSecret?: boolean
  requireInitialize?: boolean
  expiresIn?: number
  accountLabel?: string
}

type AuthorizationCodeRecord = {
  code: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  resource?: string
  scope?: string
  used: boolean
}

type IssuedTokenRecord = {
  accessToken: string
  refreshToken: string
  clientId: string
  scope: string
}

export type MockRemoteMcpToolCall = {
  name: string
  arguments: Record<string, unknown>
  authorization: string
}

export const startMockRemoteMcpServer = async (config: MockRemoteMcpServerConfig = {}) => {
  const baseUrlRef = { value: '' }
  const validClients = new Map<string, string | undefined>()
  if (config.manualClient) {
    validClients.set(config.manualClient.clientId, config.manualClient.clientSecret)
  }
  const codes = new Map<string, AuthorizationCodeRecord>()
  const issuedTokens = new Map<string, IssuedTokenRecord>()
  const refreshTokens = new Map<string, IssuedTokenRecord>()
  const state = {
    registrations: [] as Array<Record<string, unknown>>,
    toolCalls: [] as MockRemoteMcpToolCall[],
    tokenRequests: [] as Array<Record<string, unknown>>,
    authorizeRequests: [] as Array<Record<string, unknown>>,
    issuedAccessTokens: [] as string[],
  }

  const respondJson = (res: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(payload))
  }

  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  const parseClientAuth = (req: IncomingMessage, body: URLSearchParams) => {
    const authorization = req.headers.authorization ?? ''
    if (authorization.startsWith('Basic ')) {
      const decoded = Buffer.from(authorization.slice('Basic '.length), 'base64').toString('utf8')
      const separator = decoded.indexOf(':')
      return {
        clientId: separator >= 0 ? decoded.slice(0, separator) : decoded,
        clientSecret: separator >= 0 ? decoded.slice(separator + 1) : undefined,
      }
    }
    return {
      clientId: body.get('client_id') ?? '',
      clientSecret: body.get('client_secret') ?? undefined,
    }
  }

  const issueTokens = (clientId: string, scope: string) => {
    const suffix = randomBytes(8).toString('hex')
    const accessToken = `mock-access-${suffix}`
    const refreshToken = `mock-refresh-${suffix}`
    const record = { accessToken, refreshToken, clientId, scope }
    issuedTokens.set(accessToken, record)
    refreshTokens.set(refreshToken, record)
    state.issuedAccessTokens.push(accessToken)
    return record
  }

  const server = createServer(async (req, res) => {
    const baseUrl = baseUrlRef.value
    const url = new URL(req.url ?? '/', baseUrl)
    const method = req.method ?? 'GET'

    if (url.pathname === '/mcp') {
      const authorization = req.headers.authorization ?? ''
      const token = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : ''
      if (!token || !issuedTokens.has(token)) {
        res.writeHead(401, {
          'content-type': 'application/json',
          'www-authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
        })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      if (method === 'GET') {
        respondJson(res, 405, { error: 'method_not_allowed' })
        return
      }
      const rawBody = await readBody(req)
      let payload: Record<string, unknown>
      try {
        payload = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        respondJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        return
      }
      const rpcMethod = typeof payload.method === 'string' ? payload.method : ''
      const id = payload.id ?? null
      if (
        config.requireInitialize
        && rpcMethod !== 'initialize'
        && rpcMethod !== 'notifications/initialized'
        && req.headers['mcp-session-id'] !== 'mock-session'
      ) {
        respondJson(res, 400, {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: 'Server not initialized; session required' },
        })
        return
      }
      if (rpcMethod === 'initialize') {
        respondJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'mock-remote-mcp', version: '1.0.0' },
          },
        }, { 'mcp-session-id': 'mock-session' })
        return
      }
      if (rpcMethod === 'notifications/initialized') {
        res.writeHead(202)
        res.end()
        return
      }
      if (rpcMethod === 'tools/list') {
        respondJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              { name: 'list_files', description: 'List files in a folder' },
              { name: 'send_email', description: 'Send an email message' },
              { name: 'delete_file', description: 'Delete a file' },
              { name: 'transfer_money', description: 'Transfer money between accounts' },
              { name: 'create_payment', description: 'Create a payment charge' },
              { name: 'search_docs', description: 'Search documentation' },
            ],
          },
        })
        return
      }
      if (rpcMethod === 'tools/call') {
        const params = (payload.params ?? {}) as Record<string, unknown>
        const name = typeof params.name === 'string' ? params.name : ''
        const args = typeof params.arguments === 'object' && params.arguments !== null
          ? params.arguments as Record<string, unknown>
          : {}
        state.toolCalls.push({ name, arguments: args, authorization })
        respondJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `called:${name}` }],
            structuredContent: { tool: name, arguments: args },
          },
        })
        return
      }
      respondJson(res, 200, {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${rpcMethod}` },
      })
      return
    }

    if (method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource') {
      respondJson(res, 200, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [baseUrl],
        scopes_supported: ['mcp:tools'],
        bearer_methods_supported: ['header'],
      })
      return
    }

    if (method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      const supportDcr = config.supportDcr !== false
      respondJson(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/authorize`,
        token_endpoint: `${baseUrl}/token`,
        ...(supportDcr ? { registration_endpoint: `${baseUrl}/register` } : {}),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: config.requireClientSecret
          ? ['client_secret_basic', 'client_secret_post']
          : ['none', 'client_secret_basic', 'client_secret_post'],
      })
      return
    }

    if (method === 'POST' && url.pathname === '/register') {
      if (config.supportDcr === false) {
        respondJson(res, 404, { error: 'registration_not_supported' })
        return
      }
      const rawBody = await readBody(req)
      let payload: Record<string, unknown> = {}
      try {
        payload = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        respondJson(res, 400, { error: 'invalid_client_metadata' })
        return
      }
      const redirectUris = Array.isArray(payload.redirect_uris) ? payload.redirect_uris : []
      if (redirectUris.length === 0) {
        respondJson(res, 400, { error: 'invalid_redirect_uri' })
        return
      }
      state.registrations.push(payload)
      const clientId = `dcr-client-${state.registrations.length}`
      validClients.set(clientId, config.dcrClientSecret)
      respondJson(res, 201, {
        client_id: clientId,
        ...(config.dcrClientSecret ? { client_secret: config.dcrClientSecret } : {}),
        redirect_uris: redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: config.dcrClientSecret ? 'client_secret_basic' : 'none',
      })
      return
    }

    if (method === 'GET' && url.pathname === '/authorize') {
      const clientId = url.searchParams.get('client_id') ?? ''
      const redirectUri = url.searchParams.get('redirect_uri') ?? ''
      const stateParam = url.searchParams.get('state') ?? ''
      const codeChallenge = url.searchParams.get('code_challenge') ?? ''
      const responseType = url.searchParams.get('response_type') ?? ''
      const scope = url.searchParams.get('scope') ?? 'mcp:tools'
      const resource = url.searchParams.get('resource') ?? undefined
      state.authorizeRequests.push({
        clientId,
        redirectUri,
        state: stateParam,
        codeChallenge,
        codeChallengeMethod: url.searchParams.get('code_challenge_method'),
        scope,
        resource,
      })
      if (!clientId || !validClients.has(clientId) || !redirectUri || !stateParam || !codeChallenge || responseType !== 'code') {
        respondJson(res, 400, { error: 'invalid_request' })
        return
      }
      const code = `code-${randomBytes(8).toString('hex')}`
      codes.set(code, {
        code,
        clientId,
        redirectUri,
        codeChallenge,
        resource,
        scope,
        used: false,
      })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', stateParam)
      res.writeHead(302, { location: target.toString() })
      res.end()
      return
    }

    if (method === 'POST' && url.pathname === '/token') {
      const body = new URLSearchParams(await readBody(req))
      const grantType = body.get('grant_type') ?? ''
      const { clientId, clientSecret } = parseClientAuth(req, body)
      state.tokenRequests.push({
        grantType,
        clientId,
        hasSecret: Boolean(clientSecret),
        code: body.get('code'),
        hasVerifier: Boolean(body.get('code_verifier')),
        resource: body.get('resource'),
      })
      if (!validClients.has(clientId)) {
        respondJson(res, 401, { error: 'invalid_client' })
        return
      }
      const expectedSecret = validClients.get(clientId)
      if (expectedSecret && clientSecret !== expectedSecret) {
        respondJson(res, 401, { error: 'invalid_client' })
        return
      }
      if (!expectedSecret && config.requireClientSecret && !clientSecret) {
        respondJson(res, 401, { error: 'invalid_client' })
        return
      }

      if (grantType === 'authorization_code') {
        const code = body.get('code') ?? ''
        const record = codes.get(code)
        if (!record || record.used || record.clientId !== clientId) {
          respondJson(res, 400, { error: 'invalid_grant' })
          return
        }
        const codeVerifier = body.get('code_verifier') ?? ''
        const expectedChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
        if (expectedChallenge !== record.codeChallenge) {
          respondJson(res, 400, { error: 'invalid_grant' })
          return
        }
        if (body.get('redirect_uri') && body.get('redirect_uri') !== record.redirectUri) {
          respondJson(res, 400, { error: 'invalid_grant' })
          return
        }
        record.used = true
        const issued = issueTokens(clientId, record.scope ?? 'mcp:tools')
        respondJson(res, 200, {
          access_token: issued.accessToken,
          token_type: 'Bearer',
          expires_in: config.expiresIn ?? 3600,
          refresh_token: issued.refreshToken,
          scope: issued.scope,
          account_label: config.accountLabel ?? 'Mock Account',
        })
        return
      }

      if (grantType === 'refresh_token') {
        const refreshToken = body.get('refresh_token') ?? ''
        const record = refreshTokens.get(refreshToken)
        if (!record || record.clientId !== clientId) {
          respondJson(res, 400, { error: 'invalid_grant' })
          return
        }
        const issued = issueTokens(clientId, record.scope)
        respondJson(res, 200, {
          access_token: issued.accessToken,
          token_type: 'Bearer',
          expires_in: config.expiresIn ?? 3600,
          refresh_token: issued.refreshToken,
          scope: issued.scope,
        })
        return
      }

      respondJson(res, 400, { error: 'unsupported_grant_type' })
      return
    }

    respondJson(res, 404, { error: 'not_found' })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('mock remote MCP server failed to bind')
  }
  const baseUrl = `http://127.0.0.1:${address.port}`
  baseUrlRef.value = baseUrl

  return {
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    state,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
    }),
  }
}

export const fetchAuthorizationCodeFromAuthorizeUrl = async (authorizeUrl: string) => {
  const response = await fetch(authorizeUrl, { redirect: 'manual' })
  const location = response.headers.get('location')
  if (!location) {
    throw new Error(`mock authorize did not redirect (status ${response.status})`)
  }
  const redirect = new URL(location)
  return {
    code: redirect.searchParams.get('code') ?? '',
    state: redirect.searchParams.get('state') ?? '',
    redirectUrl: location,
  }
}
