/**
 * [INPUT]: Authenticated Hono app, remote MCP OAuth service, and mediated remote MCP tool service.
 * [OUTPUT]: /api/remote-mcp/oauth/* and /api/remote-mcp/tools/* endpoints with redacted connection status and confirmation gate.
 * [POS]: Remote MCP OAuth (DCR + manual client) + tool mediation HTTP protocol layer.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { isRemoteMcpHttpUrl } from '@shared/remote-mcp-oauth'
import { getPrimaryAgentMcpServers } from '../services/primary-agent-mcp'
import {
  defaultRemoteMcpOAuthService,
  sanitizeRemoteMcpErrorMessage,
  type RemoteMcpOAuthService,
} from '../services/remote-mcp-oauth-service'
import {
  RemoteMcpToolServiceError,
  createRemoteMcpToolService,
  defaultRemoteMcpToolService,
  type RemoteMcpToolService,
} from '../services/remote-mcp-tool-service'
import { loadState } from '../storage/app-state-store'
import { getUserIdFromHeader } from './shared'

export type RegisterRemoteMcpOAuthRoutesOptions = {
  oauthService?: RemoteMcpOAuthService
  toolService?: RemoteMcpToolService
  resolveWebBaseUrl?: () => string
  resolveApiBaseUrl?: () => string
}

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '')

const resolveDefaultWebBaseUrl = () => {
  const configured = process.env.VITE_APP_BASE_URL?.trim()
    || process.env.PUBLIC_APP_URL?.trim()
    || process.env.APP_BASE_URL?.trim()
  if (configured) {
    return trimTrailingSlash(configured)
  }
  const port = process.env.PORT?.trim() || '8989'
  return `http://127.0.0.1:${port}`
}

const resolveDefaultApiBaseUrl = () => {
  const configured = process.env.PUBLIC_API_URL?.trim()
    || process.env.API_BASE_URL?.trim()
    || process.env.BETTER_AUTH_URL?.trim()
    || process.env.APP_BASE_URL?.trim()
    || process.env.PUBLIC_APP_URL?.trim()
    || process.env.VITE_APP_BASE_URL?.trim()
  if (configured) {
    return trimTrailingSlash(configured)
  }
  const port = process.env.PORT?.trim() || '8989'
  return `http://127.0.0.1:${port}`
}

const startBodySchema = z.object({
  serverUrl: z.string().trim().optional(),
  mcpServerId: z.string().trim().optional(),
  name: z.string().trim().optional(),
  workspaceId: z.string().trim().optional(),
  redirectUri: z.string().trim().optional(),
  scope: z.string().trim().optional(),
})

const manualBodySchema = startBodySchema.extend({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().optional(),
})

const toolCallBodySchema = z.object({
  connectionId: z.string().trim().optional(),
  serverUrl: z.string().trim().optional(),
  mcpServerId: z.string().trim().optional(),
  toolName: z.string().trim().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
  confirmationId: z.string().trim().optional(),
})

const confirmationDecisionSchema = z.object({
  confirmationId: z.string().trim().min(1),
  decision: z.enum(['approve', 'reject']),
})

const parseJsonBody = async (request: Request): Promise<Record<string, unknown> | null> => {
  try {
    const payload = await request.json()
    return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? payload as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

const resolveServerUrl = (params: {
  userId: string
  serverUrl?: string
  mcpServerId?: string
  workspaceId?: string
}) => {
  if (params.serverUrl?.trim()) {
    return params.serverUrl.trim()
  }
  const mcpServerId = params.mcpServerId?.trim()
  if (!mcpServerId) {
    return ''
  }
  const state = loadState()
  const servers = getPrimaryAgentMcpServers(state.config, params.userId, params.workspaceId)
  const match = servers.find((server) => server.id === mcpServerId || server.name === mcpServerId)
  return match?.target?.trim() ?? ''
}

const createToolErrorResponse = (c: Context, error: unknown) => {
  if (error instanceof RemoteMcpToolServiceError) {
    return c.json({ ok: false, error: error.message, code: error.code }, error.status as 400)
  }
  const message = error instanceof Error ? error.message : String(error)
  return c.json({ ok: false, error: sanitizeRemoteMcpErrorMessage(message) }, 500)
}

export const registerRemoteMcpOAuthRoutes = (
  app: Hono,
  requireAuth: MiddlewareHandler,
  options: RegisterRemoteMcpOAuthRoutesOptions = {},
) => {
  const oauthService = options.oauthService ?? defaultRemoteMcpOAuthService
  const toolService = options.toolService
    ?? (options.oauthService ? createRemoteMcpToolService({ oauthService }) : defaultRemoteMcpToolService)
  const resolveWebBaseUrl = options.resolveWebBaseUrl ?? resolveDefaultWebBaseUrl
  const resolveApiBaseUrl = options.resolveApiBaseUrl ?? resolveDefaultApiBaseUrl
  const buildDefaultRedirectUri = () => `${trimTrailingSlash(resolveApiBaseUrl())}/api/remote-mcp/oauth/callback`

  app.post('/api/remote-mcp/oauth/start', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const parsed = startBodySchema.safeParse(await parseJsonBody(c.req.raw))
    if (!parsed.success) {
      return c.json({ ok: false, error: '请求参数无效。' }, 400)
    }
    const serverUrl = resolveServerUrl({ userId, ...parsed.data })
    if (!serverUrl) {
      return c.json({ ok: false, error: '缺少 serverUrl 或有效的 mcpServerId。' }, 400)
    }
    if (!isRemoteMcpHttpUrl(serverUrl)) {
      return c.json({ ok: false, error: '远程 MCP 地址必须是有效的 http(s) URL。' }, 400)
    }
    const redirectUri = parsed.data.redirectUri?.trim() || buildDefaultRedirectUri()
    try {
      const result = await oauthService.startAuthorization({
        userId,
        serverUrl,
        mcpServerId: parsed.data.mcpServerId,
        name: parsed.data.name,
        workspaceId: parsed.data.workspaceId,
        redirectUri,
        scope: parsed.data.scope,
      })
      return c.json(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({ ok: false, error: sanitizeRemoteMcpErrorMessage(message) }, 400)
    }
  })

  app.post('/api/remote-mcp/oauth/manual', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const parsed = manualBodySchema.safeParse(await parseJsonBody(c.req.raw))
    if (!parsed.success) {
      return c.json({ ok: false, error: '请求参数无效，需要填写 Client ID。' }, 400)
    }
    const serverUrl = resolveServerUrl({ userId, ...parsed.data })
    if (!serverUrl) {
      return c.json({ ok: false, error: '缺少 serverUrl 或有效的 mcpServerId。' }, 400)
    }
    if (!isRemoteMcpHttpUrl(serverUrl)) {
      return c.json({ ok: false, error: '远程 MCP 地址必须是有效的 http(s) URL。' }, 400)
    }
    const redirectUri = parsed.data.redirectUri?.trim() || buildDefaultRedirectUri()
    try {
      const result = await oauthService.startManualAuthorization({
        userId,
        serverUrl,
        mcpServerId: parsed.data.mcpServerId,
        name: parsed.data.name,
        workspaceId: parsed.data.workspaceId,
        redirectUri,
        clientId: parsed.data.clientId,
        clientSecret: parsed.data.clientSecret,
        scope: parsed.data.scope,
      })
      return c.json(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({ ok: false, error: sanitizeRemoteMcpErrorMessage(message) }, 400)
    }
  })

  app.get('/api/remote-mcp/oauth/callback', async (c) => {
    const result = await oauthService.handleAuthorizationCallback({
      state: c.req.query('state'),
      code: c.req.query('code'),
      error: c.req.query('error'),
      errorDescription: c.req.query('error_description'),
    })
    const target = new URL('/mcp', resolveWebBaseUrl())
    if (result.ok) {
      target.searchParams.set('remoteMcp', 'connected')
      target.searchParams.set('connectionId', result.connection.connectionId)
      return c.redirect(target.toString(), 302)
    }
    target.searchParams.set('remoteMcp', 'error')
    if (result.connectionId) {
      target.searchParams.set('connectionId', result.connectionId)
    }
    target.searchParams.set('message', result.error)
    return c.redirect(target.toString(), 302)
  })

  app.get('/api/remote-mcp/oauth/connections', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const workspaceId = c.req.query('workspaceId')?.trim() || undefined
    const connections = await oauthService.listConnections({ userId, workspaceId })
    return c.json({ connections })
  })

  app.delete('/api/remote-mcp/oauth/connections/:id', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const connectionId = c.req.param('id')
    const deleted = await oauthService.deleteConnection({ userId, connectionId })
    if (!deleted) {
      return c.json({ ok: false, error: '连接不存在。' }, 404)
    }
    return c.json({ ok: true })
  })

  app.get('/api/remote-mcp/tools', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const connectionId = c.req.query('connectionId')?.trim() || undefined
    const serverUrl = c.req.query('serverUrl')?.trim() || undefined
    const mcpServerId = c.req.query('mcpServerId')?.trim() || undefined
    if (!connectionId && !serverUrl && !mcpServerId) {
      return c.json({ ok: false, error: '缺少 connectionId、serverUrl 或 mcpServerId。' }, 400)
    }
    try {
      const result = await toolService.listTools({ userId, connectionId, serverUrl, mcpServerId })
      return c.json(result)
    } catch (error) {
      return createToolErrorResponse(c, error)
    }
  })

  app.post('/api/remote-mcp/tools/call', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const parsed = toolCallBodySchema.safeParse(await parseJsonBody(c.req.raw))
    if (!parsed.success) {
      return c.json({ ok: false, error: '请求参数无效，需要 toolName。' }, 400)
    }
    if (!parsed.data.connectionId && !parsed.data.serverUrl && !parsed.data.mcpServerId) {
      return c.json({ ok: false, error: '缺少 connectionId、serverUrl 或 mcpServerId。' }, 400)
    }
    try {
      const result = await toolService.callTool({
        userId,
        connectionId: parsed.data.connectionId,
        serverUrl: parsed.data.serverUrl,
        mcpServerId: parsed.data.mcpServerId,
        toolName: parsed.data.toolName,
        arguments: parsed.data.arguments,
        confirmationId: parsed.data.confirmationId,
      })
      return c.json(result)
    } catch (error) {
      return createToolErrorResponse(c, error)
    }
  })

  app.post('/api/remote-mcp/tools/confirm', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ ok: false, error: '未登录' }, 401)
    }
    const parsed = confirmationDecisionSchema.safeParse(await parseJsonBody(c.req.raw))
    if (!parsed.success) {
      return c.json({ ok: false, error: '请求参数无效，需要 confirmationId 与 decision。' }, 400)
    }
    try {
      const confirmation = await toolService.decideConfirmation({
        userId,
        confirmationId: parsed.data.confirmationId,
        decision: parsed.data.decision,
      })
      return c.json({ confirmation })
    } catch (error) {
      return createToolErrorResponse(c, error)
    }
  })
}
