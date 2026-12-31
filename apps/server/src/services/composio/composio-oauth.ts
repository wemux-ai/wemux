/**
 * [INPUT]: Composio Connect MCP URL plus a fetch implementation (native fetch in production, local mock server in tests).
 * [OUTPUT]: OAuth 2.1 metadata discovery, dynamic client registration, PKCE helpers, token exchange/refresh, and encrypted state helpers.
 * [POS]: OAuth 2.1 / DCR / PKCE protocol client for Composio Connect; credentials stay server-side.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { createHash, randomBytes } from 'node:crypto'
import { decryptSecret, encryptSecret } from '../secret-crypto'
import { ComposioError } from './composio-errors'

const DEFAULT_TIMEOUT_MS = 20_000
const STATE_TTL_MS = 10 * 60 * 1000

export type ComposioOAuthMetadata = {
  resource: string
  authorizationServer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint: string
  codeChallengeMethodsSupported: string[]
  scopesSupported: string[]
  tokenEndpointAuthMethodsSupported: string[]
}

export type ComposioRegisteredClient = {
  clientId: string
  clientSecret?: string
}

export type ComposioTokenSet = {
  accessToken: string
  refreshToken?: string
  expiresInSeconds?: number
  scopes?: string
  tokenType: string
}

export type ComposioOAuthStatePayload = {
  v: 1
  purpose: 'composio_oauth'
  userId: string
  returnTo: string
  codeVerifier: string
  clientId: string
  clientSecret?: string
  redirectUri: string
  tokenEndpoint: string
  mcpUrl: string
  scopes: string
  exp: number
}

export type FetchLike = typeof fetch

const fetchJson = async (
  fetchImpl: FetchLike,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; ok: boolean; headers: Headers; body: unknown }> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal })
    const text = await response.text().catch(() => '')
    let body: unknown = null
    if (text.trim()) {
      try {
        body = JSON.parse(text) as unknown
      } catch {
        body = null
      }
    }
    return { status: response.status, ok: response.ok, headers: response.headers, body }
  } catch {
    throw new ComposioError('oauth_network_error', '无法连接 Composio OAuth 服务。')
  } finally {
    clearTimeout(timer)
  }
}

const ensureHttpUrl = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ComposioError('oauth_metadata_invalid', `Composio OAuth 元数据缺少 ${label}。`)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ComposioError('oauth_metadata_invalid', `Composio OAuth 元数据中的 ${label} 不是有效 URL。`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ComposioError('oauth_metadata_invalid', `Composio OAuth 元数据中的 ${label} 必须是 http(s) URL。`)
  }
  return parsed.toString()
}

const readStringArray = (value: unknown) => (
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
)

const parseResourceMetadataUrl = (header: string | null) => {
  if (!header) {
    return null
  }
  const quoted = /resource_metadata\s*=\s*"([^"]+)"/i.exec(header)?.[1]
  if (quoted) {
    return quoted
  }
  const bare = /resource_metadata\s*=\s*([^\s,]+)/i.exec(header)?.[1]
  return bare || null
}

const fetchProtectedResourceMetadata = async (fetchImpl: FetchLike, mcpUrl: string, resourceMetadataUrl: string | null) => {
  if (resourceMetadataUrl) {
    const result = await fetchJson(fetchImpl, resourceMetadataUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    if (result.ok && result.body && typeof result.body === 'object') {
      return result.body as Record<string, unknown>
    }
  }

  const parsed = new URL(mcpUrl)
  const pathSuffix = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
  const candidates = [
    `${parsed.origin}/.well-known/oauth-protected-resource`,
    ...(pathSuffix ? [`${parsed.origin}/.well-known/oauth-protected-resource${pathSuffix}`] : []),
  ]
  for (const candidate of candidates) {
    const result = await fetchJson(fetchImpl, candidate, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    if (result.ok && result.body && typeof result.body === 'object') {
      return result.body as Record<string, unknown>
    }
  }
  throw new ComposioError('oauth_discovery_failed', '无法发现 Composio OAuth 受保护资源元数据。')
}

const fetchAuthorizationServerMetadata = async (fetchImpl: FetchLike, issuer: string) => {
  const parsed = new URL(issuer)
  const pathSuffix = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
  const candidates = [
    `${parsed.origin}/.well-known/oauth-authorization-server${pathSuffix}`,
    ...(pathSuffix ? [`${parsed.origin}/.well-known/oauth-authorization-server`] : []),
  ]
  for (const candidate of [...new Set(candidates)]) {
    const result = await fetchJson(fetchImpl, candidate, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    if (result.ok && result.body && typeof result.body === 'object') {
      return result.body as Record<string, unknown>
    }
  }
  throw new ComposioError('oauth_discovery_failed', '无法发现 Composio OAuth 授权服务器元数据。')
}

export const discoverComposioOAuth = async (params: {
  mcpUrl: string
  fetchImpl?: FetchLike
}): Promise<ComposioOAuthMetadata> => {
  const fetchImpl = params.fetchImpl ?? fetch
  const mcpUrl = ensureHttpUrl(params.mcpUrl, 'MCP URL')

  let resourceMetadataUrl: string | null = null
  try {
    const probe = await fetchImpl(mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'wemux-composio-discover',
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'wemux', version: '1.0.0' },
        },
      }),
    })
    resourceMetadataUrl = parseResourceMetadataUrl(probe.headers.get('www-authenticate'))
    await probe.body?.cancel().catch(() => undefined)
  } catch {
    // Fall back to well-known protected resource metadata.
  }

  const resourceMetadata = await fetchProtectedResourceMetadata(fetchImpl, mcpUrl, resourceMetadataUrl)
  const authorizationServers = readStringArray(resourceMetadata.authorization_servers)
  const resource = typeof resourceMetadata.resource === 'string' && resourceMetadata.resource.trim()
    ? resourceMetadata.resource.trim()
    : mcpUrl
  const issuer = authorizationServers[0]?.trim() || new URL(mcpUrl).origin
  const authServerMetadata = await fetchAuthorizationServerMetadata(fetchImpl, issuer)

  const codeChallengeMethods = readStringArray(authServerMetadata.code_challenge_methods_supported)
  if (!codeChallengeMethods.includes('S256')) {
    throw new ComposioError('oauth_pkce_unsupported', 'Composio OAuth 服务器不支持 PKCE S256。')
  }

  return {
    resource,
    authorizationServer: ensureHttpUrl(authServerMetadata.issuer ?? issuer, 'issuer'),
    authorizationEndpoint: ensureHttpUrl(authServerMetadata.authorization_endpoint, 'authorization_endpoint'),
    tokenEndpoint: ensureHttpUrl(authServerMetadata.token_endpoint, 'token_endpoint'),
    registrationEndpoint: ensureHttpUrl(authServerMetadata.registration_endpoint, 'registration_endpoint'),
    codeChallengeMethodsSupported: codeChallengeMethods,
    scopesSupported: readStringArray(authServerMetadata.scopes_supported),
    tokenEndpointAuthMethodsSupported: readStringArray(authServerMetadata.token_endpoint_auth_methods_supported),
  }
}

export const createComposioPkcePair = () => {
  const codeVerifier = randomBytes(48).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

export const registerComposioClient = async (params: {
  registrationEndpoint: string
  redirectUri: string
  clientName: string
  scopes?: string
  fetchImpl?: FetchLike
}): Promise<ComposioRegisteredClient> => {
  const fetchImpl = params.fetchImpl ?? fetch
  const result = await fetchJson(fetchImpl, params.registrationEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      client_name: params.clientName,
      redirect_uris: [params.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(params.scopes?.trim() ? { scope: params.scopes.trim() } : {}),
    }),
  })
  if (!result.ok || !result.body || typeof result.body !== 'object') {
    throw new ComposioError('oauth_registration_failed', 'Composio 动态客户端注册失败。')
  }
  const payload = result.body as Record<string, unknown>
  if (typeof payload.client_id !== 'string' || !payload.client_id.trim()) {
    throw new ComposioError('oauth_registration_failed', 'Composio 动态客户端注册响应缺少 client_id。')
  }
  return {
    clientId: payload.client_id.trim(),
    ...(typeof payload.client_secret === 'string' && payload.client_secret.trim()
      ? { clientSecret: payload.client_secret.trim() }
      : {}),
  }
}

export const buildComposioAuthorizationUrl = (params: {
  metadata: Pick<ComposioOAuthMetadata, 'authorizationEndpoint'>
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scopes: string
}) => {
  const url = new URL(params.metadata.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('state', params.state)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (params.scopes.trim()) {
    url.searchParams.set('scope', params.scopes.trim())
  }
  return url.toString()
}

const parseTokenSet = (status: number, body: unknown): ComposioTokenSet => {
  if (status < 200 || status >= 300 || !body || typeof body !== 'object') {
    throw new ComposioError('oauth_token_failed', 'Composio token 端点拒绝了请求。')
  }
  const payload = body as Record<string, unknown>
  if (typeof payload.access_token !== 'string' || !payload.access_token.trim()) {
    throw new ComposioError('oauth_token_failed', 'Composio token 响应缺少 access_token。')
  }
  const tokenType = typeof payload.token_type === 'string' && payload.token_type.trim()
    ? payload.token_type.trim()
    : 'Bearer'
  if (tokenType.toLowerCase() !== 'bearer') {
    throw new ComposioError('oauth_token_failed', 'Composio 返回了不支持的 token_type。')
  }
  const expiresIn = typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in)
    ? payload.expires_in
    : typeof payload.expires_in === 'string' && Number.isFinite(Number(payload.expires_in))
      ? Number(payload.expires_in)
      : undefined
  return {
    accessToken: payload.access_token.trim(),
    ...(typeof payload.refresh_token === 'string' && payload.refresh_token.trim()
      ? { refreshToken: payload.refresh_token.trim() }
      : {}),
    ...(expiresIn !== undefined ? { expiresInSeconds: expiresIn } : {}),
    ...(typeof payload.scope === 'string' && payload.scope.trim() ? { scopes: payload.scope.trim() } : {}),
    tokenType,
  }
}

export const exchangeComposioAuthorizationCode = async (params: {
  tokenEndpoint: string
  code: string
  redirectUri: string
  clientId: string
  clientSecret?: string
  codeVerifier: string
  fetchImpl?: FetchLike
}): Promise<ComposioTokenSet> => {
  const fetchImpl = params.fetchImpl ?? fetch
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
  })
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret)
  }
  const result = await fetchJson(fetchImpl, params.tokenEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: body.toString(),
  })
  return parseTokenSet(result.status, result.body)
}

export const refreshComposioAccessToken = async (params: {
  tokenEndpoint: string
  refreshToken: string
  clientId: string
  clientSecret?: string
  fetchImpl?: FetchLike
}): Promise<ComposioTokenSet> => {
  const fetchImpl = params.fetchImpl ?? fetch
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.clientId,
  })
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret)
  }
  const result = await fetchJson(fetchImpl, params.tokenEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: body.toString(),
  })
  return parseTokenSet(result.status, result.body)
}

export const createComposioOAuthState = (params: {
  userId: string
  returnTo: string
  codeVerifier: string
  clientId: string
  clientSecret?: string
  redirectUri: string
  tokenEndpoint: string
  mcpUrl: string
  scopes: string
  ttlMs?: number
}) => {
  const payload: ComposioOAuthStatePayload = {
    v: 1,
    purpose: 'composio_oauth',
    userId: params.userId,
    returnTo: params.returnTo,
    codeVerifier: params.codeVerifier,
    clientId: params.clientId,
    ...(params.clientSecret ? { clientSecret: params.clientSecret } : {}),
    redirectUri: params.redirectUri,
    tokenEndpoint: params.tokenEndpoint,
    mcpUrl: params.mcpUrl,
    scopes: params.scopes,
    exp: Date.now() + (params.ttlMs ?? STATE_TTL_MS),
  }
  return encryptSecret(JSON.stringify(payload))
}

export const readComposioOAuthState = (state: string): ComposioOAuthStatePayload | null => {
  if (!state.trim()) {
    return null
  }
  try {
    const plaintext = decryptSecret(state)
    const payload = JSON.parse(plaintext) as Partial<ComposioOAuthStatePayload>
    if (
      payload.v !== 1
      || payload.purpose !== 'composio_oauth'
      || typeof payload.userId !== 'string'
      || typeof payload.returnTo !== 'string'
      || typeof payload.codeVerifier !== 'string'
      || typeof payload.clientId !== 'string'
      || typeof payload.redirectUri !== 'string'
      || typeof payload.tokenEndpoint !== 'string'
      || typeof payload.mcpUrl !== 'string'
      || typeof payload.scopes !== 'string'
      || typeof payload.exp !== 'number'
      || payload.exp < Date.now()
    ) {
      return null
    }
    return payload as ComposioOAuthStatePayload
  } catch {
    return null
  }
}
