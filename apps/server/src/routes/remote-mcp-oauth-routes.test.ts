/**
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 * [INPUT]: Hono app + injected remote MCP OAuth/tool services backed by local mock server + in-memory store.
 * [OUTPUT]: Verifies HTTP start/callback/list/delete/tool-call/confirm routes, redaction, ownership, and manual fallback.
 * [POS]: Remote MCP OAuth route regression tests without Postgres/external network.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'

import { createInMemoryRemoteMcpOAuthStore } from '../storage/postgres/remote-mcp-oauth-memory.test-helper'
import {
  fetchAuthorizationCodeFromAuthorizeUrl,
  startMockRemoteMcpServer,
} from '../services/remote-mcp-oauth-mock.test-helper'
import { createRemoteMcpOAuthService } from '../services/remote-mcp-oauth-service'
import { createRemoteMcpToolService } from '../services/remote-mcp-tool-service'
import { registerRemoteMcpOAuthRoutes } from './remote-mcp-oauth-routes'

process.env.SECRET_ENCRYPTION_KEY = process.env.SECRET_ENCRYPTION_KEY
  || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

const createAppFixture = async (config: Parameters<typeof startMockRemoteMcpServer>[0] = {}) => {
  const mock = await startMockRemoteMcpServer(config)
  const memory = createInMemoryRemoteMcpOAuthStore()
  const fetchImpl = (input: string | URL | Request, init?: RequestInit) => fetch(input, init)
  const oauthService = createRemoteMcpOAuthService({
    store: memory.store,
    fetchImpl,
  })
  const toolService = createRemoteMcpToolService({
    oauthService,
    fetchImpl,
  })
  const app = new Hono()
  const requireAuth: MiddlewareHandler = async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      c.set('userId', userId)
    }
    await next()
  }
  registerRemoteMcpOAuthRoutes(app, requireAuth, {
    oauthService,
    toolService,
    resolveWebBaseUrl: () => 'https://web.wemux.test',
    resolveApiBaseUrl: () => mock.baseUrl,
  })
  return { app, mock, memory, oauthService, toolService }
}

const jsonHeaders = (userId: string) => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

test('routes complete DCR flow, redact tokens, gate sensitive tools, and isolate owners', async () => {
  const fixture = await createAppFixture()
  const { app, mock } = fixture
  try {
    const startResponse = await app.request('/api/remote-mcp/oauth/start', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({
        serverUrl: mock.mcpUrl,
        mcpServerId: 'mcp-mock',
        name: 'Mock Remote',
      }),
    })
    assert.equal(startResponse.status, 200)
    const start = await startResponse.json() as {
      status: string
      authModeHint: string
      authorizeUrl: string
      state: string
      connectionId: string
    }
    assert.equal(start.status, 'authorization_required')
    assert.equal(start.authModeHint, 'oauth_dcr')
    assert.ok(start.authorizeUrl.startsWith(`${mock.baseUrl}/authorize?`))

    const pendingListResponse = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-1' },
    })
    assert.equal(pendingListResponse.status, 200)
    const pendingList = await pendingListResponse.json() as { connections: Array<Record<string, unknown>> }
    assert.equal(pendingList.connections.length, 1)
    assert.equal(pendingList.connections[0].status, 'pending')
    assert.equal(JSON.stringify(pendingList).includes('Encrypted'), false)

    const { code, state } = await fetchAuthorizationCodeFromAuthorizeUrl(start.authorizeUrl)
    const callbackResponse = await app.request(
      `/api/remote-mcp/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    )
    assert.equal(callbackResponse.status, 302)
    const callbackLocation = callbackResponse.headers.get('location') ?? ''
    assert.ok(callbackLocation.startsWith('https://web.wemux.test/mcp?'))
    assert.ok(callbackLocation.includes('remoteMcp=connected'))
    assert.ok(callbackLocation.includes(`connectionId=${start.connectionId}`))
    assert.equal(callbackLocation.includes('code'), false)

    const connectedListResponse = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-1' },
    })
    const connectedList = await connectedListResponse.json() as { connections: Array<Record<string, unknown>> }
    assert.equal(connectedList.connections.length, 1)
    assert.equal(connectedList.connections[0].status, 'connected')
    const connectedJson = JSON.stringify(connectedList)
    assert.equal(connectedJson.includes('mock-access-'), false)
    assert.equal(connectedJson.includes('mock-refresh-'), false)
    assert.equal(connectedJson.includes('clientSecret'), false)
    assert.equal(connectedJson.includes('Encrypted'), false)

    const toolsResponse = await app.request(`/api/remote-mcp/tools?connectionId=${encodeURIComponent(start.connectionId)}`, {
      headers: { 'x-test-user': 'user-1' },
    })
    assert.equal(toolsResponse.status, 200)
    const toolsBody = await toolsResponse.json() as { tools: Array<{ name: string; sensitive: boolean }> }
    assert.equal(toolsBody.tools.find((tool) => tool.name === 'send_email')?.sensitive, true)
    assert.equal(toolsBody.tools.find((tool) => tool.name === 'list_files')?.sensitive, false)

    const firstCallResponse = await app.request('/api/remote-mcp/tools/call', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({
        connectionId: start.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/file.txt' },
      }),
    })
    assert.equal(firstCallResponse.status, 200)
    const firstCall = await firstCallResponse.json() as {
      status: string
      confirmationId: string
    }
    assert.equal(firstCall.status, 'confirmation_required')
    assert.ok(firstCall.confirmationId)
    assert.equal(mock.state.toolCalls.length, 0)

    const blockedRetry = await app.request('/api/remote-mcp/tools/call', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({
        connectionId: start.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/file.txt' },
        confirmationId: firstCall.confirmationId,
      }),
    })
    assert.equal(blockedRetry.status, 409)
    assert.equal(mock.state.toolCalls.length, 0)

    const confirmResponse = await app.request('/api/remote-mcp/tools/confirm', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({ confirmationId: firstCall.confirmationId, decision: 'approve' }),
    })
    assert.equal(confirmResponse.status, 200)
    const confirmed = await confirmResponse.json() as { confirmation: { status: string } }
    assert.equal(confirmed.confirmation.status, 'approved')

    const completedResponse = await app.request('/api/remote-mcp/tools/call', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({
        connectionId: start.connectionId,
        toolName: 'delete_file',
        arguments: { path: '/tmp/file.txt' },
        confirmationId: firstCall.confirmationId,
      }),
    })
    assert.equal(completedResponse.status, 200)
    const completed = await completedResponse.json() as {
      status: string
      result: { structuredContent?: { tool?: string } }
    }
    assert.equal(completed.status, 'completed')
    assert.equal(completed.result.structuredContent?.tool, 'delete_file')
    assert.equal(mock.state.toolCalls.length, 1)
    assert.equal(JSON.stringify(completed).includes('mock-access-'), false)

    const otherUserList = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-2' },
    })
    const otherUserListBody = await otherUserList.json() as { connections: unknown[] }
    assert.equal(otherUserListBody.connections.length, 0)
    const otherUserDelete = await app.request(`/api/remote-mcp/oauth/connections/${encodeURIComponent(start.connectionId)}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-2' },
    })
    assert.equal(otherUserDelete.status, 404)

    const deleteResponse = await app.request(`/api/remote-mcp/oauth/connections/${encodeURIComponent(start.connectionId)}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-1' },
    })
    assert.equal(deleteResponse.status, 200)
    const afterDeleteList = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-1' },
    })
    const afterDeleteBody = await afterDeleteList.json() as { connections: unknown[] }
    assert.equal(afterDeleteBody.connections.length, 0)
  } finally {
    await mock.close()
  }
})

test('routes expose manual Client ID / Client Secret fallback when DCR is unsupported', async () => {
  const fixture = await createAppFixture({
    supportDcr: false,
    requireClientSecret: true,
    manualClient: { clientId: 'manual-client', clientSecret: 'manual-secret' },
  })
  const { app, mock } = fixture
  try {
    const startResponse = await app.request('/api/remote-mcp/oauth/start', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({ serverUrl: mock.mcpUrl }),
    })
    assert.equal(startResponse.status, 200)
    const start = await startResponse.json() as {
      status: string
      needsManualClient: boolean
      authModeHint: string
    }
    assert.equal(start.status, 'needs_manual_client')
    assert.equal(start.needsManualClient, true)
    assert.equal(start.authModeHint, 'oauth_manual')

    const manualResponse = await app.request('/api/remote-mcp/oauth/manual', {
      method: 'POST',
      headers: jsonHeaders('user-1'),
      body: JSON.stringify({
        serverUrl: mock.mcpUrl,
        clientId: 'manual-client',
        clientSecret: 'manual-secret',
      }),
    })
    assert.equal(manualResponse.status, 200)
    const manualText = await manualResponse.text()
    assert.equal(manualText.includes('manual-secret'), false)
    const manual = JSON.parse(manualText) as {
      status: string
      authModeHint: string
      authorizeUrl: string
      connectionId: string
    }
    assert.equal(manual.status, 'authorization_required')
    assert.equal(manual.authModeHint, 'oauth_manual')
    assert.ok(new URL(manual.authorizeUrl).searchParams.get('state'))

    const listResponse = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-1' },
    })
    const listText = await listResponse.text()
    assert.equal(listText.includes('manual-secret'), false)
    const list = JSON.parse(listText) as { connections: Array<{ hasClientSecret: boolean; status: string }> }
    assert.equal(list.connections[0].hasClientSecret, true)
    assert.equal(list.connections[0].status, 'pending')

    const { code, state } = await fetchAuthorizationCodeFromAuthorizeUrl(manual.authorizeUrl)
    const callbackResponse = await app.request(
      `/api/remote-mcp/oauth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    )
    assert.equal(callbackResponse.status, 302)
    assert.ok((callbackResponse.headers.get('location') ?? '').includes('remoteMcp=connected'))
    const connectedListResponse = await app.request('/api/remote-mcp/oauth/connections', {
      headers: { 'x-test-user': 'user-1' },
    })
    const connectedList = await connectedListResponse.json() as { connections: Array<{ status: string }> }
    assert.equal(connectedList.connections[0].status, 'connected')
  } finally {
    await mock.close()
  }
})
