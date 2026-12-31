/**
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 * [INPUT]: Local mock OAuth/MCP HTTP server + in-memory encrypted connection store.
 * [OUTPUT]: Verifies discovery, DCR, PKCE start, callback token encryption, refresh, manual fallback, header enrichment, and sensitive confirmation.
 * [POS]: Focused remote MCP OAuth service regression tests (no external account/network needed).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { materializeMcpServersForOpencode, type McpServerPolicy } from '@shared/mcp'
import { createInMemoryRemoteMcpOAuthStore } from '../storage/postgres/remote-mcp-oauth-memory.test-helper'
import {
  fetchAuthorizationCodeFromAuthorizeUrl,
  startMockRemoteMcpServer,
} from './remote-mcp-oauth-mock.test-helper'
import {
  createRemoteMcpOAuthService,
  type RemoteMcpOAuthService,
} from './remote-mcp-oauth-service'
import { createRemoteMcpOAuthEnricher } from './remote-mcp-oauth-enrichment'
import { decryptSecret } from './secret-crypto'
import {
  RemoteMcpToolServiceError,
  createRemoteMcpToolService,
} from './remote-mcp-tool-service'

process.env.SECRET_ENCRYPTION_KEY = process.env.SECRET_ENCRYPTION_KEY
  || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

const REDIRECT_URI = 'http://127.0.0.1:9/oauth/callback'

const createTestContext = (config: Parameters<typeof startMockRemoteMcpServer>[0] = {}) => {
  const memory = createInMemoryRemoteMcpOAuthStore()
  let nowMs = Date.parse('2027-01-01T00:00:00.000Z')
  const fetchImpl = (input: string | URL | Request, init?: RequestInit) => fetch(input, init)
  const mockPromise = startMockRemoteMcpServer(config)
  const servicePromise = mockPromise.then((mock) => {
    const service = createRemoteMcpOAuthService({
      store: memory.store,
      fetchImpl,
      now: () => nowMs,
    })
    const toolService = createRemoteMcpToolService({
      oauthService: service,
      fetchImpl,
      now: () => nowMs,
    })
    return { mock, service, toolService }
  })
  return {
    memory,
    servicePromise,
    advanceNow: (ms: number) => {
      nowMs += ms
    },
    now: () => nowMs,
  }
}

const connectViaDcr = async (params: {
  service: RemoteMcpOAuthService
  mock: Awaited<ReturnType<typeof startMockRemoteMcpServer>>
  userId: string
}) => {
  const start = await params.service.startAuthorization({
    userId: params.userId,
    serverUrl: params.mock.mcpUrl,
    mcpServerId: 'mcp-mock',
    name: 'Mock Remote',
    redirectUri: REDIRECT_URI,
  })
  assert.equal(start.status, 'authorization_required')
  if (start.status !== 'authorization_required') {
    throw new Error('expected authorization_required')
  }
  const { code, state } = await fetchAuthorizationCodeFromAuthorizeUrl(start.authorizeUrl)
  const callback = await params.service.handleAuthorizationCallback({ state, code })
  assert.equal(callback.ok, true)
  if (!callback.ok) {
    throw new Error(callback.error)
  }
  return callback.connection
}

test('discovers protected resource + AS metadata and starts DCR flow with PKCE', async () => {
  const ctx = createTestContext()
  const { mock, service } = await ctx.servicePromise
  try {
    const discovery = await service.discover(mock.mcpUrl)
    assert.equal(discovery.serverUrl, mock.mcpUrl)
    assert.equal(discovery.resource, `${mock.baseUrl}/mcp`)
    assert.equal(discovery.authorizationEndpoint, `${mock.baseUrl}/authorize`)
    assert.equal(discovery.tokenEndpoint, `${mock.baseUrl}/token`)
    assert.equal(discovery.registrationEndpoint, `${mock.baseUrl}/register`)
    assert.deepEqual(discovery.scopesSupported, ['mcp:tools'])

    const start = await service.startAuthorization({
      userId: 'user-1',
      serverUrl: mock.mcpUrl,
      mcpServerId: 'mcp-mock',
      name: 'Mock Remote',
      redirectUri: REDIRECT_URI,
    })
    assert.equal(start.status, 'authorization_required')
    assert.equal(start.authModeHint, 'oauth_dcr')
    if (start.status !== 'authorization_required') return
    const authorizeUrl = new URL(start.authorizeUrl)
    assert.equal(authorizeUrl.origin + authorizeUrl.pathname, `${mock.baseUrl}/authorize`)
    assert.equal(authorizeUrl.searchParams.get('response_type'), 'code')
    assert.equal(authorizeUrl.searchParams.get('client_id'), 'dcr-client-1')
    assert.equal(authorizeUrl.searchParams.get('redirect_uri'), REDIRECT_URI)
    assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.ok((authorizeUrl.searchParams.get('code_challenge') ?? '').length >= 43)
    assert.equal(authorizeUrl.searchParams.get('state'), start.state)
    assert.equal(authorizeUrl.searchParams.get('resource'), `${mock.baseUrl}/mcp`)
    assert.equal(authorizeUrl.searchParams.get('scope'), 'mcp:tools')
    assert.equal(mock.state.registrations.length, 1)
    assert.deepEqual((mock.state.registrations[0] as { redirect_uris?: string[] }).redirect_uris, [REDIRECT_URI])
    assert.equal((mock.state.registrations[0] as { token_endpoint_auth_method?: string }).token_endpoint_auth_method, 'none')

    const connections = await service.listConnections({ userId: 'user-1' })
    assert.equal(connections.length, 1)
    assert.equal(connections[0].status, 'pending')
    assert.equal(connections[0].authMode, 'oauth_dcr')
    const row = ctx.memory.rows.get(start.connectionId)
    assert.ok(row)
    assert.equal(row.status, 'pending')
    assert.equal(row.clientId, 'dcr-client-1')
    assert.equal(row.clientSecretEncrypted, null)
    assert.equal(row.accessTokenEncrypted, null)
    assert.equal(JSON.stringify(connections).includes('clientSecret'), false)
  } finally {
    await mock.close()
  }
})

test('callback exchanges code, encrypts tokens at rest, and redacts public responses', async () => {
  const ctx = createTestContext()
  const { mock, service } = await ctx.servicePromise
  try {
    const connection = await connectViaDcr({ service, mock, userId: 'user-1' })
    assert.equal(connection.status, 'connected')
    assert.equal(connection.authMode, 'oauth_dcr')
    assert.equal(connection.accountLabel, 'Mock Account')
    const row = ctx.memory.rows.get(connection.connectionId)
    assert.ok(row)
    assert.equal(row.status, 'connected')
    assert.ok(row.accessTokenEncrypted)
    assert.ok(row.refreshTokenEncrypted)
    assert.equal(row.accessTokenEncrypted.includes('mock-access-'), false)
    assert.equal(row.refreshTokenEncrypted.includes('mock-refresh-'), false)
    const accessToken = decryptSecret(row.accessTokenEncrypted)
    const refreshToken = decryptSecret(row.refreshTokenEncrypted)
    assert.ok(accessToken.startsWith('mock-access-'))
    assert.ok(refreshToken.startsWith('mock-refresh-'))

    const publicJson = JSON.stringify(await service.listConnections({ userId: 'user-1' }))
    assert.equal(publicJson.includes(accessToken), false)
    assert.equal(publicJson.includes(refreshToken), false)
    assert.equal(publicJson.includes('mock-access-'), false)
    assert.equal(publicJson.includes('mock-refresh-'), false)
    assert.equal(publicJson.includes('Encrypted'), false)
    assert.equal(publicJson.includes('clientSecret'), false)
  } finally {
    await mock.close()
  }
})

test('enriches execution MCP config with Authorization header and refreshes expired tokens', async () => {
  const ctx = createTestContext({ expiresIn: 3600 })
  const { mock, service } = await ctx.servicePromise
  try {
    const connection = await connectViaDcr({ service, mock, userId: 'user-1' })
    const row = ctx.memory.rows.get(connection.connectionId)
    assert.ok(row?.accessTokenEncrypted)
    const firstToken = decryptSecret(row.accessTokenEncrypted)
    const enricher = createRemoteMcpOAuthEnricher(service)
    const server: McpServerPolicy = {
      id: 'mcp-remote',
      name: 'remote',
      target: mock.mcpUrl,
      transport: 'http',
      enabled: true,
      capabilityMode: 'resources+tools',
      headers: { 'X-Custom': 'keep' },
    }

    const enriched = await enricher.enrichServers([server], { userId: 'user-1' })
    assert.ok(enriched)
    assert.equal(enriched[0].headers?.Authorization, `Bearer ${firstToken}`)
    assert.equal(enriched[0].headers?.['X-Custom'], 'keep')
    assert.equal(server.headers?.Authorization, undefined)
    const materialized = materializeMcpServersForOpencode(enriched, { cloudUrl: 'https://wemux.test' })
    const definition = materialized[server.id] as { headers?: Record<string, string>; url?: string }
    assert.equal(definition.url, mock.mcpUrl)
    assert.equal(definition.headers?.Authorization, `Bearer ${firstToken}`)

    const otherUser = await enricher.enrichServers([server], { userId: 'user-2' })
    assert.ok(otherUser)
    assert.equal(otherUser[0].headers?.Authorization, undefined)

    const executionConfig = await enricher.enrichExecutionConfig({
      userId: 'user-1',
      mcpServers: [server],
      opencodeConfig: { mcpServers: [server] },
    })
    assert.equal(executionConfig.mcpServers?.[0].headers?.Authorization, `Bearer ${firstToken}`)
    assert.equal(executionConfig.opencodeConfig?.mcpServers?.[0].headers?.Authorization, `Bearer ${firstToken}`)

    ctx.advanceNow((3600 + 5) * 1000)
    const refreshed = await service.resolveAccessTokenForServer({ userId: 'user-1', serverUrl: mock.mcpUrl })
    assert.ok(refreshed)
    assert.notEqual(refreshed.accessToken, firstToken)
    assert.equal(mock.state.tokenRequests.some((request) => request.grantType === 'refresh_token'), true)
    const updatedRow = ctx.memory.rows.get(connection.connectionId)
    assert.ok(updatedRow?.accessTokenEncrypted)
    assert.equal(decryptSecret(updatedRow.accessTokenEncrypted), refreshed.accessToken)
  } finally {
    await mock.close()
  }
})

test('manual client fallback starts authorization with encrypted client secret', async () => {
  const ctx = createTestContext({
    supportDcr: false,
    requireClientSecret: true,
    manualClient: { clientId: 'manual-client', clientSecret: 'manual-secret' },
  })
  const { mock, service } = await ctx.servicePromise
  try {
    const start = await service.startAuthorization({
      userId: 'user-1',
      serverUrl: mock.mcpUrl,
      redirectUri: REDIRECT_URI,
    })
    assert.equal(start.status, 'needs_manual_client')
    if (start.status !== 'needs_manual_client') return
    assert.equal(start.needsManualClient, true)
    assert.equal(start.authModeHint, 'oauth_manual')
    assert.equal(start.discovery.registrationEndpoint, undefined)
    assert.equal(JSON.stringify(start).includes('authorizeUrl'), false)
    assert.equal((await service.listConnections({ userId: 'user-1' })).length, 0)

    const manual = await service.startManualAuthorization({
      userId: 'user-1',
      serverUrl: mock.mcpUrl,
      mcpServerId: 'mcp-mock',
      name: 'Manual Remote',
      redirectUri: REDIRECT_URI,
      clientId: 'manual-client',
      clientSecret: 'manual-secret',
    })
    assert.equal(manual.authModeHint, 'oauth_manual')
    assert.equal(new URL(manual.authorizeUrl).searchParams.get('client_id'), 'manual-client')
    const row = ctx.memory.rows.get(manual.connectionId)
    assert.ok(row)
    assert.equal(row.authMode, 'oauth_manual')
    assert.ok(row.clientSecretEncrypted)
    assert.equal(row.clientSecretEncrypted.includes('manual-secret'), false)
    assert.equal(decryptSecret(row.clientSecretEncrypted), 'manual-secret')
    const publicConnection = (await service.listConnections({ userId: 'user-1' }))[0]
    assert.equal(publicConnection.hasClientSecret, true)
    assert.equal(JSON.stringify(publicConnection).includes('manual-secret'), false)

    const { code, state } = await fetchAuthorizationCodeFromAuthorizeUrl(manual.authorizeUrl)
    const callback = await service.handleAuthorizationCallback({ state, code })
    assert.equal(callback.ok, true)
    if (!callback.ok) return
    assert.equal(callback.connection.authMode, 'oauth_manual')
    assert.equal(callback.connection.status, 'connected')
    assert.equal(mock.state.tokenRequests.at(-1)?.hasSecret, true)

    const reconnect = await service.startAuthorization({
      userId: 'user-1',
      serverUrl: mock.mcpUrl,
      redirectUri: REDIRECT_URI,
    })
    assert.equal(reconnect.status, 'authorization_required')
    assert.equal(reconnect.authModeHint, 'oauth_manual')
  } finally {
    await mock.close()
  }
})

test('sensitive remote tools require user approval before execution', async () => {
  const ctx = createTestContext()
  const { mock, service, toolService } = await ctx.servicePromise
  try {
    const connection = await connectViaDcr({ service, mock, userId: 'user-1' })
    const row = ctx.memory.rows.get(connection.connectionId)
    assert.ok(row?.accessTokenEncrypted)
    const accessToken = decryptSecret(row.accessTokenEncrypted)

    const listed = await toolService.listTools({ userId: 'user-1', connectionId: connection.connectionId })
    const sendEmail = listed.tools.find((tool) => tool.name === 'send_email')
    const listFiles = listed.tools.find((tool) => tool.name === 'list_files')
    assert.equal(sendEmail?.sensitive, true)
    assert.equal(sendEmail?.confirmationRequired, true)
    assert.equal(sendEmail?.risk, 'sensitive')
    assert.equal(listFiles?.sensitive, false)
    assert.equal(listFiles?.confirmationRequired, false)

    const first = await toolService.callTool({
      userId: 'user-1',
      connectionId: connection.connectionId,
      toolName: 'delete_file',
      arguments: { path: '/tmp/a.txt' },
    })
    assert.equal(first.status, 'confirmation_required')
    if (first.status !== 'confirmation_required') return
    assert.equal(first.risk, 'sensitive')
    assert.ok(first.confirmationId)
    assert.equal(mock.state.toolCalls.length, 0)

    await assert.rejects(
      () => toolService.callTool({
        userId: 'user-1',
        connectionId: connection.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/a.txt' },
        confirmationId: first.confirmationId,
      }),
      (error: unknown) => error instanceof RemoteMcpToolServiceError
        && error.code === 'confirmation_not_approved'
        && error.status === 409,
    )
    assert.equal(mock.state.toolCalls.length, 0)

    await assert.rejects(
      () => toolService.decideConfirmation({
        userId: 'user-2',
        confirmationId: first.confirmationId,
        decision: 'approve',
      }),
      (error: unknown) => error instanceof RemoteMcpToolServiceError && error.status === 404,
    )

    const approved = await toolService.decideConfirmation({
      userId: 'user-1',
      confirmationId: first.confirmationId,
      decision: 'approve',
    })
    assert.equal(approved.status, 'approved')

    await assert.rejects(
      () => toolService.callTool({
        userId: 'user-1',
        connectionId: connection.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/other.txt' },
        confirmationId: first.confirmationId,
      }),
      (error: unknown) => error instanceof RemoteMcpToolServiceError && error.code === 'confirmation_mismatch',
    )
    assert.equal(mock.state.toolCalls.length, 0)

    const completed = await toolService.callTool({
      userId: 'user-1',
      connectionId: connection.connectionId,
      toolName: 'delete_file',
      arguments: { path: '/tmp/a.txt' },
      confirmationId: first.confirmationId,
    })
    assert.equal(completed.status, 'completed')
    if (completed.status !== 'completed') return
    assert.equal(completed.sensitive, true)
    assert.equal(mock.state.toolCalls.length, 1)
    assert.equal(mock.state.toolCalls[0].name, 'delete_file')
    assert.equal(mock.state.toolCalls[0].authorization, `Bearer ${accessToken}`)
    assert.deepEqual(mock.state.toolCalls[0].arguments, { path: '/tmp/a.txt' })
    assert.equal(JSON.stringify(completed).includes(accessToken), false)

    await assert.rejects(
      () => toolService.callTool({
        userId: 'user-1',
        connectionId: connection.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/a.txt' },
        confirmationId: first.confirmationId,
      }),
      (error: unknown) => error instanceof RemoteMcpToolServiceError && error.status === 409,
    )
    assert.equal(mock.state.toolCalls.length, 1)

    const rejectedRequest = await toolService.callTool({
      userId: 'user-1',
      connectionId: connection.connectionId,
      toolName: 'send_email',
      arguments: { to: 'a@example.com' },
    })
    assert.equal(rejectedRequest.status, 'confirmation_required')
    if (rejectedRequest.status !== 'confirmation_required') return
    const rejected = await toolService.decideConfirmation({
      userId: 'user-1',
      confirmationId: rejectedRequest.confirmationId,
      decision: 'reject',
    })
    assert.equal(rejected.status, 'rejected')
    await assert.rejects(
      () => toolService.callTool({
        userId: 'user-1',
        connectionId: connection.connectionId,
        toolName: 'send_email',
        arguments: { to: 'a@example.com' },
        confirmationId: rejectedRequest.confirmationId,
      }),
      (error: unknown) => error instanceof RemoteMcpToolServiceError && error.status === 409,
    )

    const direct = await toolService.callTool({
      userId: 'user-1',
      connectionId: connection.connectionId,
      toolName: 'list_files',
      arguments: { folder: '/' },
    })
    assert.equal(direct.status, 'completed')
    assert.equal(mock.state.toolCalls.length, 2)
    assert.equal(mock.state.toolCalls[1].name, 'list_files')
  } finally {
    await mock.close()
  }
})

test('tool service initializes session-based remote MCP servers automatically', async () => {
  const ctx = createTestContext({ requireInitialize: true })
  const { mock, service, toolService } = await ctx.servicePromise
  try {
    const connection = await connectViaDcr({ service, mock, userId: 'user-1' })
    const listed = await toolService.listTools({ userId: 'user-1', connectionId: connection.connectionId })
    assert.ok(listed.tools.length > 0)
    const completed = await toolService.callTool({
      userId: 'user-1',
      connectionId: connection.connectionId,
      toolName: 'search_docs',
      arguments: { query: 'oauth' },
    })
    assert.equal(completed.status, 'completed')
    assert.equal(mock.state.toolCalls.length, 1)
  } finally {
    await mock.close()
  }
})
