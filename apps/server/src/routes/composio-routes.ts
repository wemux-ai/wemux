/**
 * [INPUT]: Authenticated web requests (status/connect/refresh/disconnect), OAuth callback redirects, and runtime MCP requests with executor/user identity.
 * [OUTPUT]: /api/composio/* HTTP routes: per-user OAuth 2.1 flow, safe connection summary, and /api/composio/mcp proxy.
 * [POS]: Composio Connect HTTP boundary; web never sees tokens, worker/model only see the Wemux proxy URL.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { Context, Hono, MiddlewareHandler } from 'hono'
import { COMPOSIO_MAX_EXPOSED_TOOLS } from '@shared/composio'
import { getEnv } from '@shared/env'
import { executorRegistry } from '../control-plane/executor-registry'
import { parseTokenUserIdAsync } from '../repositories/auth'
import {
  createComposioService,
  resolveComposioServiceConfig,
  type ComposioService,
} from '../services/composio/composio-connection-service'
import { createPostgresComposioConnectionStore } from '../services/composio/composio-connection-store'
import { ComposioError } from '../services/composio/composio-errors'
import { handleComposioMcpHttpRequest } from '../services/composio/composio-mcp-proxy'
import type { FetchLike } from '../services/composio/composio-oauth'
import { ensureTeamMember, getUserIdFromHeader, getUserIdFromHeaderAsync } from './shared'

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '')

export const resolveComposioPublicBaseUrl = (requestUrl: string) => {
  const configured = trimTrailingSlash(getEnv('WEMUX_PUBLIC_BASE_URL')?.trim() || '')
  return configured || trimTrailingSlash(new URL(requestUrl).origin)
}

export const resolveComposioWebBaseUrl = (requestUrl: string) => {
  const configured = process.env.VITE_APP_BASE_URL?.trim()
    || process.env.PUBLIC_APP_URL?.trim()
    || process.env.APP_BASE_URL?.trim()
    || getEnv('WEMUX_PUBLIC_BASE_URL')?.trim()
    || ''
  return configured ? trimTrailingSlash(configured) : trimTrailingSlash(new URL(requestUrl).origin)
}

export type ComposioRuntimeIdentity =
  | { userId: string }
  | { status: 401 | 403; message: string }

export type ComposioRouteDeps = {
  service?: ComposioService
  fetchImpl?: FetchLike
  resolveRuntimeIdentity?: (request: Request) => Promise<ComposioRuntimeIdentity>
  maxExposedTools?: number
}

export const resolveComposioRuntimeIdentity = async (request: Request): Promise<ComposioRuntimeIdentity> => {
  const executorHeaderToken = request.headers.get('x-executor-token')?.trim() || ''
  const authorization = request.headers.get('authorization') ?? ''
  const bearerToken = authorization.replace(/^Bearer\s+/i, '').trim()
  const actingUserId = request.headers.get('x-wemux-acting-user')?.trim()
    || request.headers.get('x-vibemux-acting-user')?.trim()
    || ''

  const authenticateExecutor = (token: string): ComposioRuntimeIdentity | null => {
    const executor = executorRegistry.authenticateExecutorToken(token)
    if (!executor) {
      return null
    }
    if (actingUserId && actingUserId !== executor.ownerUserId) {
      const allowed = executor.visibility === 'team'
        && Boolean(executor.teamId)
        && ensureTeamMember(executor.teamId!, actingUserId)
      if (!allowed) {
        return { status: 403, message: 'acting user 无权通过该执行器访问 Composio。' }
      }
    }
    return { userId: actingUserId || executor.ownerUserId }
  }

  if (executorHeaderToken) {
    const identity = authenticateExecutor(executorHeaderToken)
    return identity ?? { status: 401, message: 'executor token 无效。' }
  }

  if (!bearerToken) {
    return { status: 401, message: '缺少运行时身份凭据。' }
  }

  const executorIdentity = authenticateExecutor(bearerToken)
  if (executorIdentity) {
    return executorIdentity
  }

  const userId = await parseTokenUserIdAsync(bearerToken)
  if (userId) {
    return { userId }
  }
  return { status: 401, message: '运行时身份凭据无效。' }
}

const composioErrorStatus = (error: unknown) => {
  if (!(error instanceof ComposioError)) {
    return 500
  }
  if (error.code === 'invalid_state' || error.code === 'oauth_callback_failed') {
    return 400
  }
  if (error.code === 'not_connected') {
    return 404
  }
  if (error.code === 'reauth_required') {
    return 409
  }
  if (error.code.startsWith('oauth_') || error.code === 'upstream_unavailable') {
    return 502
  }
  return 500
}

const sanitizeRouteError = (c: Context, error: unknown) => {
  const code = error instanceof ComposioError ? error.code : 'internal_error'
  const message = error instanceof ComposioError ? error.message : 'Composio 请求失败，请稍后重试。'
  console.warn('[composio] route failed', code)
  return c.json({ ok: false, error: { code, message } }, composioErrorStatus(error) as 400 | 404 | 409 | 500 | 502)
}

const appendRedirectParams = (baseUrl: string, path: string, params: Record<string, string>) => {
  const url = new URL(path, `${baseUrl}/`)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

export const registerComposioRoutes = (app: Hono, requireAuth: MiddlewareHandler, deps: ComposioRouteDeps = {}) => {
  const service = deps.service ?? createComposioService({
    store: createPostgresComposioConnectionStore(),
    fetchImpl: deps.fetchImpl,
    config: resolveComposioServiceConfig(),
  })
  const resolveRuntimeIdentity = deps.resolveRuntimeIdentity ?? resolveComposioRuntimeIdentity

  app.get('/api/composio/status', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)!
    try {
      return c.json({ ok: true, status: await service.getStatus(userId) })
    } catch (error) {
      return sanitizeRouteError(c, error)
    }
  })

  app.post('/api/composio/connect', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)!
    const body = await c.req.json().catch(() => ({})) as { returnTo?: unknown }
    const returnTo = typeof body.returnTo === 'string' ? body.returnTo : undefined
    const redirectUri = `${resolveComposioPublicBaseUrl(c.req.url)}/api/composio/oauth/callback`
    try {
      const result = await service.beginConnect({ userId, redirectUri, returnTo })
      return c.json({ ok: true, url: result.url })
    } catch (error) {
      return sanitizeRouteError(c, error)
    }
  })

  app.get('/api/composio/oauth/callback', async (c) => {
    const webBaseUrl = resolveComposioWebBaseUrl(c.req.url)
    if (c.req.query('error')) {
      return c.redirect(appendRedirectParams(webBaseUrl, '/integrations', {
        composio: 'error',
        reason: 'authorization_denied',
      }))
    }
    const authenticatedUserId = getUserIdFromHeader(c)
      ?? await getUserIdFromHeaderAsync(c)
      ?? undefined
    try {
      const result = await service.completeCallback({
        code: c.req.query('code') ?? '',
        state: c.req.query('state') ?? '',
        authenticatedUserId,
      })
      return c.redirect(appendRedirectParams(webBaseUrl, result.returnTo, { composio: 'connected' }))
    } catch (error) {
      const code = error instanceof ComposioError ? error.code : 'oauth_failed'
      console.warn('[composio] oauth callback failed', code)
      return c.redirect(appendRedirectParams(webBaseUrl, '/integrations', {
        composio: 'error',
        reason: code === 'invalid_state' ? 'invalid_state' : 'oauth_failed',
      }))
    }
  })

  app.post('/api/composio/refresh', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)!
    try {
      const status = await service.refreshConnection(userId)
      return c.json({ ok: true, status })
    } catch (error) {
      return sanitizeRouteError(c, error)
    }
  })

  app.delete('/api/composio/connection', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)!
    try {
      const disconnected = await service.disconnect(userId)
      return c.json({ ok: true, disconnected })
    } catch (error) {
      return sanitizeRouteError(c, error)
    }
  })

  app.all('/api/composio/mcp', async (c) => {
    const identity = await resolveRuntimeIdentity(c.req.raw)
    if ('status' in identity) {
      return c.json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: identity.message },
      }, identity.status)
    }
    try {
      return await handleComposioMcpHttpRequest({
        userId: identity.userId,
        request: c.req.raw,
        service,
        fetchImpl: deps.fetchImpl,
        maxExposedTools: deps.maxExposedTools ?? COMPOSIO_MAX_EXPOSED_TOOLS,
      })
    } catch (error) {
      console.warn('[composio] mcp proxy failed', error instanceof ComposioError ? error.code : 'internal_error')
      return c.json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Composio MCP 代理请求失败。' },
      }, 500)
    }
  })
}
