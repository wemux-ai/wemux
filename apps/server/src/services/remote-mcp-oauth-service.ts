/**
 * [INPUT]: Remote MCP server URL, OAuth 2.1 discovery/DCR endpoints, manual client credentials, and encrypted connection store.
 * [OUTPUT]: DCR + manual-authorization OAuth flows, PKCE pending state, encrypted token persistence, refresh, and redacted DTOs.
 * [POS]: Server-side remote MCP OAuth service; tokens/secrets only cross the encryption boundary and never appear in DTOs/logs.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  isRemoteMcpHttpUrl,
  normalizeRemoteMcpServerUrl,
  type RemoteMcpAuthMode,
  type RemoteMcpConnectionPublic,
  type RemoteMcpDiscoverySummary,
  type RemoteMcpManualStartResult,
  type RemoteMcpOAuthCachedMetadata,
  type RemoteMcpStartResult,
} from '@shared/remote-mcp-oauth'
import {
  postgresRemoteMcpOAuthStore,
  type RemoteMcpOAuthConnectionRecord,
  type RemoteMcpOAuthConnectionInsert,
  type RemoteMcpOAuthStore,
} from '../storage/postgres/remote-mcp-oauth-store'
import { decryptSecret, encryptSecret } from './secret-crypto'

const REQUEST_TIMEOUT_MS = 10000
const DEFAULT_PENDING_TTL_MS = 10 * 60 * 1000
const DEFAULT_REFRESH_SKEW_MS = 60 * 1000
const DEFAULT_CLIENT_NAME = 'Wemux Remote MCP'

export type RemoteMcpFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type RemoteMcpOAuthCrypto = {
  encrypt: (plaintext: string) => string
  decrypt: (ciphertext: string) => string
}

export type RemoteMcpOAuthDiscovery = {
  serverUrl: string
  resource?: string
  issuer?: string
  authorizationServer?: string
  authorizationEndpoint?: string
  tokenEndpoint?: string
  registrationEndpoint?: string
  scopesSupported?: string[]
  tokenEndpointAuthMethodsSupported?: string[]
  resourceMetadataUrl?: string
  metadata: RemoteMcpOAuthCachedMetadata
}

type ProtectedResourceDiscovery = {
  metadata: Record<string, unknown>
  metadataUrl: string
}

export type RemoteMcpPendingAuthorizationFlow = {
  state: string
  userId: string
  connectionId: string
  serverUrl: string
  mcpServerId?: string
  name?: string
  workspaceId?: string
  authMode: 'oauth_dcr' | 'oauth_manual'
  clientId: string
  clientSecret?: string
  codeVerifier: string
  redirectUri: string
  resource?: string
  scope?: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint?: string
  authorizationServer?: string
  tokenEndpointAuthMethod?: string
  metadata: RemoteMcpOAuthCachedMetadata
  expiresAtMs: number
}

export type RemoteMcpCallbackResult =
  | { ok: true; connection: RemoteMcpConnectionPublic }
  | { ok: false; error: string; connectionId?: string }

export type RemoteMcpOAuthService = ReturnType<typeof createRemoteMcpOAuthService>

export type CreateRemoteMcpOAuthServiceOptions = {
  store?: RemoteMcpOAuthStore
  fetchImpl?: RemoteMcpFetch
  crypto?: RemoteMcpOAuthCrypto
  now?: () => number
  pendingTtlMs?: number
  refreshSkewMs?: number
  clientName?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const readString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

const readStringArray = (value: unknown): string[] => (
  Array.isArray(value)
    ? value.map((item) => readString(item)).filter((item): item is string => Boolean(item))
    : []
)

const readNumber = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value)
    ? value
    : typeof value === 'string' && value.trim() && Number.isFinite(Number(value))
      ? Number(value)
      : undefined
)

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, '')

/** Remove obvious secret material from error messages before persisting or returning them. */
export const sanitizeRemoteMcpErrorMessage = (value: string): string => {
  return value
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(access_token|refresh_token|client_secret|code_verifier|code)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

export const toRemoteMcpDiscoverySummary = (discovery: RemoteMcpOAuthDiscovery): RemoteMcpDiscoverySummary => ({
  serverUrl: discovery.serverUrl,
  ...(discovery.resource ? { resource: discovery.resource } : {}),
  ...(discovery.authorizationServer ? { authorizationServer: discovery.authorizationServer } : {}),
  ...(discovery.authorizationEndpoint ? { authorizationEndpoint: discovery.authorizationEndpoint } : {}),
  ...(discovery.tokenEndpoint ? { tokenEndpoint: discovery.tokenEndpoint } : {}),
  ...(discovery.registrationEndpoint ? { registrationEndpoint: discovery.registrationEndpoint } : {}),
  ...(discovery.scopesSupported?.length ? { scopesSupported: discovery.scopesSupported } : {}),
})

/** Redaction boundary: public DTO never exposes tokens, client secrets, encrypted blobs, or verifiers. */
export const toPublicRemoteMcpConnection = (
  row: RemoteMcpOAuthConnectionRecord,
): RemoteMcpConnectionPublic => ({
  connectionId: row.id,
  ...(row.mcpServerId ? { mcpServerId: row.mcpServerId } : {}),
  ...(row.name ? { name: row.name } : {}),
  serverUrl: row.serverUrl,
  ...(row.resource ? { resource: row.resource } : {}),
  ...(row.authorizationServer ? { authorizationServer: row.authorizationServer } : {}),
  authMode: row.authMode,
  status: row.status,
  ...(row.accountLabel ? { accountLabel: row.accountLabel } : {}),
  ...(row.scope ? { scope: row.scope } : {}),
  ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
  ...(row.status === 'error' && row.message ? { error: sanitizeRemoteMcpErrorMessage(row.message) } : {}),
  hasClientSecret: Boolean(row.clientSecretEncrypted),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export const generateRemoteMcpPkcePair = () => {
  const codeVerifier = randomBytes(48).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

const createStateToken = () => randomBytes(32).toString('base64url')

const parseResourceMetadataFromWwwAuthenticate = (header: string | null, baseUrl: string): string | undefined => {
  if (!header) {
    return undefined
  }
  const quoted = header.match(/resource_metadata\s*=\s*"([^"]+)"/i)?.[1]
  const bare = quoted ? undefined : header.match(/resource_metadata\s*=\s*([^\s,;]+)/i)?.[1]
  const raw = (quoted ?? bare)?.trim()
  if (!raw) {
    return undefined
  }
  try {
    return new URL(raw, baseUrl).toString()
  } catch {
    return undefined
  }
}

const fetchWithTimeout = async (
  fetchImpl: RemoteMcpFetch,
  url: string,
  init?: RequestInit,
): Promise<Response | null> => {
  try {
    return await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    return null
  }
}

const readJsonRecord = async (response: Response | null): Promise<Record<string, unknown> | null> => {
  if (!response?.ok) {
    return null
  }
  try {
    const payload = await response.json()
    return isRecord(payload) ? payload : null
  } catch {
    return null
  }
}

const resolveEndpoint = (value: unknown, baseUrl: string | undefined): string | undefined => {
  const raw = readString(value)
  if (!raw) {
    return undefined
  }
  try {
    const resolved = baseUrl ? new URL(raw, baseUrl).toString() : new URL(raw).toString()
    return isRemoteMcpHttpUrl(resolved) ? resolved : undefined
  } catch {
    return undefined
  }
}

const discoverProtectedResourceMetadata = async (
  serverUrl: string,
  fetchImpl: RemoteMcpFetch,
): Promise<ProtectedResourceDiscovery | null> => {
  const parsed = new URL(serverUrl)
  const origin = `${parsed.protocol}//${parsed.host}`

  const probe = await fetchWithTimeout(fetchImpl, serverUrl, {
    method: 'GET',
    headers: { accept: 'application/json, text/event-stream' },
  })
  if (probe) {
    const metadataUrl = parseResourceMetadataFromWwwAuthenticate(probe.headers.get('www-authenticate'), serverUrl)
    await probe.body?.cancel().catch(() => undefined)
    if (metadataUrl) {
      const metadata = await readJsonRecord(await fetchWithTimeout(fetchImpl, metadataUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
      }))
      if (metadata) {
        return { metadata, metadataUrl }
      }
    }
  }

  const pathSuffix = parsed.pathname && parsed.pathname !== '/'
    ? parsed.pathname.replace(/\/+$/, '')
    : ''
  const candidates = [
    `${origin}/.well-known/oauth-protected-resource`,
    ...(pathSuffix ? [`${origin}/.well-known/oauth-protected-resource${pathSuffix}`] : []),
  ]
  for (const candidate of candidates) {
    const response = await fetchWithTimeout(fetchImpl, candidate, {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    const metadata = await readJsonRecord(response)
    if (metadata) {
      return { metadata, metadataUrl: candidate }
    }
  }
  return null
}

const buildAuthorizationServerWellKnownCandidates = (issuer: string): string[] => {
  let parsed: URL
  try {
    parsed = new URL(issuer)
  } catch {
    return []
  }
  const issuerPath = trimTrailingSlash(parsed.pathname)
  const origin = `${parsed.protocol}//${parsed.host}`
  if (issuerPath && issuerPath !== '/') {
    return [
      `${origin}/.well-known/oauth-authorization-server${issuerPath}`,
      `${origin}/.well-known/openid-configuration${issuerPath}`,
      `${trimTrailingSlash(parsed.toString())}/.well-known/openid-configuration`,
    ]
  }
  return [
    `${origin}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/openid-configuration`,
  ]
}

const discoverAuthorizationServerMetadata = async (
  serverUrl: string,
  protectedResource: ProtectedResourceDiscovery | null,
  fetchImpl: RemoteMcpFetch,
): Promise<{ metadata: Record<string, unknown>; issuerBase?: string; metadataUrl?: string } | null> => {
  const resourceMeta = protectedResource?.metadata
  const parsed = new URL(serverUrl)
  const issuers = [
    ...readStringArray(resourceMeta?.authorization_servers),
    ...(readString(resourceMeta?.issuer) ? [readString(resourceMeta?.issuer)!] : []),
    `${parsed.protocol}//${parsed.host}`,
  ]
  const seen = new Set<string>()
  for (const issuer of issuers) {
    const normalizedIssuer = trimTrailingSlash(issuer)
    if (!normalizedIssuer || seen.has(normalizedIssuer)) {
      continue
    }
    seen.add(normalizedIssuer)
    for (const candidate of buildAuthorizationServerWellKnownCandidates(normalizedIssuer)) {
      const metadata = await readJsonRecord(await fetchWithTimeout(fetchImpl, candidate, {
        method: 'GET',
        headers: { accept: 'application/json' },
      }))
      if (metadata) {
        return {
          metadata,
          issuerBase: readString(metadata.issuer) ?? normalizedIssuer,
          metadataUrl: candidate,
        }
      }
    }
  }
  return null
}

export const discoverRemoteMcpOAuth = async (
  rawServerUrl: string,
  options: { fetchImpl?: RemoteMcpFetch } = {},
): Promise<RemoteMcpOAuthDiscovery> => {
  const serverUrl = normalizeRemoteMcpServerUrl(rawServerUrl)
  if (!isRemoteMcpHttpUrl(serverUrl)) {
    throw new Error('远程 MCP 地址必须是有效的 http(s) URL。')
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const protectedResource = await discoverProtectedResourceMetadata(serverUrl, fetchImpl)
  const resourceMeta = protectedResource?.metadata
  const protectedEndpoint = resolveEndpoint(resourceMeta?.authorization_endpoint, serverUrl)
  const protectedTokenEndpoint = resolveEndpoint(resourceMeta?.token_endpoint, serverUrl)
  const protectedRegistrationEndpoint = resolveEndpoint(resourceMeta?.registration_endpoint, serverUrl)
  const resourceScopes = readStringArray(resourceMeta?.scopes_supported)

  const asResult = await discoverAuthorizationServerMetadata(serverUrl, protectedResource, fetchImpl)
  const asMeta = asResult?.metadata ?? {}
  const endpointBase = asResult?.issuerBase ?? serverUrl
  const authorizationEndpoint = resolveEndpoint(asMeta.authorization_endpoint, endpointBase) ?? protectedEndpoint
  const tokenEndpoint = resolveEndpoint(asMeta.token_endpoint, endpointBase) ?? protectedTokenEndpoint
  const registrationEndpoint = resolveEndpoint(asMeta.registration_endpoint, endpointBase) ?? protectedRegistrationEndpoint
  const scopesSupported = readStringArray(asMeta.scopes_supported)
  const mergedScopes = scopesSupported.length > 0 ? scopesSupported : resourceScopes
  const issuer = readString(asMeta.issuer) ?? (asResult ? asResult.issuerBase : undefined)
  const authorizationServer = readStringArray(resourceMeta?.authorization_servers)[0]
    ?? issuer
    ?? `${new URL(serverUrl).protocol}//${new URL(serverUrl).host}`
  const resource = readString(resourceMeta?.resource) ?? serverUrl
  const tokenEndpointAuthMethodsSupported = readStringArray(asMeta.token_endpoint_auth_methods_supported)

  const metadata: RemoteMcpOAuthCachedMetadata = {
    ...(issuer ? { issuer } : {}),
    ...(authorizationEndpoint ? { authorizationEndpoint } : {}),
    ...(tokenEndpoint ? { tokenEndpoint } : {}),
    ...(registrationEndpoint ? { registrationEndpoint } : {}),
    ...(protectedResource?.metadataUrl ? { resourceMetadataUrl: protectedResource.metadataUrl } : {}),
    ...(mergedScopes.length > 0 ? { scopesSupported: mergedScopes } : {}),
    ...(tokenEndpointAuthMethodsSupported.length > 0 ? { tokenEndpointAuthMethodsSupported } : {}),
  }

  return {
    serverUrl,
    resource,
    issuer,
    authorizationServer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    scopesSupported: mergedScopes.length > 0 ? mergedScopes : undefined,
    tokenEndpointAuthMethodsSupported: tokenEndpointAuthMethodsSupported.length > 0
      ? tokenEndpointAuthMethodsSupported
      : undefined,
    resourceMetadataUrl: protectedResource?.metadataUrl,
    metadata,
  }
}

export const registerRemoteMcpDynamicClient = async (params: {
  registrationEndpoint: string
  redirectUri: string
  clientName?: string
  scope?: string
  fetchImpl: RemoteMcpFetch
}): Promise<{
  clientId: string
  clientSecret?: string
  tokenEndpointAuthMethod?: string
}> => {
  const response = await fetchWithTimeout(params.fetchImpl, params.registrationEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      client_name: params.clientName?.trim() || DEFAULT_CLIENT_NAME,
      redirect_uris: [params.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(params.scope ? { scope: params.scope } : {}),
    }),
  })
  const payload = await readJsonRecord(response)
  if (!response?.ok || !payload) {
    throw new Error(`Dynamic Client Registration 失败 (${response?.status ?? 'network'})。`)
  }
  const clientId = readString(payload.client_id)
  if (!clientId) {
    throw new Error('Dynamic Client Registration 返回缺少 client_id。')
  }
  return {
    clientId,
    ...(readString(payload.client_secret) ? { clientSecret: readString(payload.client_secret) } : {}),
    ...(readString(payload.token_endpoint_auth_method)
      ? { tokenEndpointAuthMethod: readString(payload.token_endpoint_auth_method) }
      : {}),
  }
}

const pickTokenEndpointAuthMethod = (params: {
  explicit?: string
  clientSecret?: string
  supported?: string[]
}): string => {
  if (params.explicit) {
    return params.explicit
  }
  if (!params.clientSecret) {
    return 'none'
  }
  const supported = params.supported ?? []
  if (supported.includes('client_secret_basic')) {
    return 'client_secret_basic'
  }
  if (supported.includes('client_secret_post')) {
    return 'client_secret_post'
  }
  return 'client_secret_basic'
}

const applyTokenEndpointClientAuth = (params: {
  headers: Record<string, string>
  body: URLSearchParams
  clientId: string
  clientSecret?: string
  authMethod: string
}) => {
  params.body.set('client_id', params.clientId)
  if (!params.clientSecret) {
    return
  }
  if (params.authMethod === 'client_secret_post') {
    params.body.set('client_secret', params.clientSecret)
    return
  }
  params.headers.Authorization = `Basic ${Buffer.from(`${params.clientId}:${params.clientSecret}`).toString('base64')}`
}

const parseTokenExpiresAt = (payload: Record<string, unknown>, nowMs: number): string | undefined => {
  const expiresIn = readNumber(payload.expires_in)
  if (expiresIn !== undefined && expiresIn > 0) {
    return new Date(nowMs + expiresIn * 1000).toISOString()
  }
  const expiresAt = readNumber(payload.expires_at)
  if (expiresAt !== undefined && expiresAt > 0) {
    const millis = expiresAt > 1_000_000_000_000 ? expiresAt : expiresAt * 1000
    return new Date(millis).toISOString()
  }
  return undefined
}

const buildAuthorizeUrl = (params: {
  authorizationEndpoint: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  state: string
  resource?: string
  scope?: string
}): string => {
  const url = new URL(params.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', params.state)
  if (params.resource) {
    url.searchParams.set('resource', params.resource)
  }
  if (params.scope) {
    url.searchParams.set('scope', params.scope)
  }
  return url.toString()
}

export const createRemoteMcpOAuthService = (options: CreateRemoteMcpOAuthServiceOptions = {}) => {
  const store = options.store ?? postgresRemoteMcpOAuthStore
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const crypto = options.crypto ?? { encrypt: encryptSecret, decrypt: decryptSecret }
  const now = options.now ?? (() => Date.now())
  const pendingTtlMs = options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS
  const refreshSkewMs = options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS
  const clientName = options.clientName ?? DEFAULT_CLIENT_NAME
  const pendingFlows = new Map<string, RemoteMcpPendingAuthorizationFlow>()

  const prunePendingFlows = () => {
    const current = now()
    for (const [state, flow] of pendingFlows) {
      if (flow.expiresAtMs <= current) {
        pendingFlows.delete(state)
      }
    }
  }

  const takePendingFlow = (state: string): RemoteMcpPendingAuthorizationFlow | null => {
    prunePendingFlows()
    const flow = pendingFlows.get(state)
    if (!flow) {
      return null
    }
    pendingFlows.delete(state)
    return flow
  }

  const assertDiscoveryEndpoints = (discovery: RemoteMcpOAuthDiscovery) => {
    if (!discovery.authorizationEndpoint || !discovery.tokenEndpoint) {
      throw new Error('未发现可用的 OAuth 授权端点或令牌端点，请检查远程 MCP 服务器的 OAuth 元数据。')
    }
    return {
      authorizationEndpoint: discovery.authorizationEndpoint,
      tokenEndpoint: discovery.tokenEndpoint,
    }
  }

  const findExistingConnection = async (userId: string, serverUrl: string) => (
    store.getConnectionByOwnerAndServer(userId, serverUrl)
  )

  const persistPendingConnection = async (params: {
    userId: string
    serverUrl: string
    mcpServerId?: string
    name?: string
    workspaceId?: string
    authMode: RemoteMcpAuthMode
    discovery: RemoteMcpOAuthDiscovery
    clientId: string
    clientSecret?: string
    scope?: string
    tokenEndpointAuthMethod?: string
  }): Promise<RemoteMcpOAuthConnectionRecord> => {
    const currentIso = new Date(now()).toISOString()
    const existing = await findExistingConnection(params.userId, params.serverUrl)
    const metadata: RemoteMcpOAuthCachedMetadata = {
      ...params.discovery.metadata,
      ...(params.tokenEndpointAuthMethod ? { tokenEndpointAuthMethod: params.tokenEndpointAuthMethod } : {}),
    }
    const record: RemoteMcpOAuthConnectionInsert = {
      id: existing?.id ?? randomUUID(),
      ownerUserId: params.userId,
      workspaceId: params.workspaceId ?? existing?.workspaceId ?? null,
      mcpServerId: params.mcpServerId ?? existing?.mcpServerId ?? null,
      name: params.name ?? existing?.name ?? null,
      serverUrl: params.serverUrl,
      resource: params.discovery.resource ?? null,
      authMode: params.authMode,
      clientId: params.clientId,
      clientSecretEncrypted: params.clientSecret ? crypto.encrypt(params.clientSecret) : null,
      accessTokenEncrypted: null,
      refreshTokenEncrypted: null,
      tokenType: null,
      scope: params.scope ?? null,
      expiresAt: null,
      authorizationServer: params.discovery.authorizationServer ?? null,
      registrationEndpoint: params.discovery.registrationEndpoint ?? null,
      metadataJson: metadata,
      status: 'pending',
      message: null,
      accountLabel: existing?.accountLabel ?? null,
      createdAt: existing?.createdAt ?? currentIso,
      updatedAt: currentIso,
    }
    return store.upsertConnection(record)
  }

  const beginAuthorizationFlow = async (params: {
    userId: string
    serverUrl: string
    mcpServerId?: string
    name?: string
    workspaceId?: string
    redirectUri: string
    scope?: string
    discovery: RemoteMcpOAuthDiscovery
    authMode: 'oauth_dcr' | 'oauth_manual'
    clientId: string
    clientSecret?: string
    tokenEndpointAuthMethod?: string
  }): Promise<{
    authorizeUrl: string
    state: string
    connectionId: string
    expiresAt: string
    authMode: 'oauth_dcr' | 'oauth_manual'
  }> => {
    const { authorizationEndpoint, tokenEndpoint } = assertDiscoveryEndpoints(params.discovery)
    const row = await persistPendingConnection({
      userId: params.userId,
      serverUrl: params.serverUrl,
      mcpServerId: params.mcpServerId,
      name: params.name,
      workspaceId: params.workspaceId,
      authMode: params.authMode,
      discovery: params.discovery,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      scope: params.scope,
      tokenEndpointAuthMethod: params.tokenEndpointAuthMethod,
    })
    const { codeVerifier, codeChallenge } = generateRemoteMcpPkcePair()
    const state = createStateToken()
    const expiresAtMs = now() + pendingTtlMs
    const scope = params.scope?.trim() || params.discovery.scopesSupported?.join(' ') || undefined
    const tokenEndpointAuthMethod = pickTokenEndpointAuthMethod({
      explicit: params.tokenEndpointAuthMethod,
      clientSecret: params.clientSecret,
      supported: params.discovery.tokenEndpointAuthMethodsSupported,
    })
    pendingFlows.set(state, {
      state,
      userId: params.userId,
      connectionId: row.id,
      serverUrl: params.serverUrl,
      mcpServerId: params.mcpServerId,
      name: params.name,
      workspaceId: params.workspaceId,
      authMode: params.authMode,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      codeVerifier,
      redirectUri: params.redirectUri,
      resource: params.discovery.resource,
      scope,
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint: params.discovery.registrationEndpoint,
      authorizationServer: params.discovery.authorizationServer,
      tokenEndpointAuthMethod,
      metadata: params.discovery.metadata,
      expiresAtMs,
    })
    return {
      authorizeUrl: buildAuthorizeUrl({
        authorizationEndpoint,
        clientId: params.clientId,
        redirectUri: params.redirectUri,
        codeChallenge,
        state,
        resource: params.discovery.resource,
        scope,
      }),
      state,
      connectionId: row.id,
      expiresAt: new Date(expiresAtMs).toISOString(),
      authMode: params.authMode,
    }
  }

  const startAuthorization = async (params: {
    userId: string
    serverUrl: string
    mcpServerId?: string
    name?: string
    workspaceId?: string
    redirectUri: string
    scope?: string
  }): Promise<RemoteMcpStartResult> => {
    if (!params.userId?.trim()) {
      throw new Error('缺少用户身份。')
    }
    if (!isRemoteMcpHttpUrl(params.redirectUri)) {
      throw new Error('OAuth 回调地址必须是有效的 http(s) URL。')
    }
    const serverUrl = normalizeRemoteMcpServerUrl(params.serverUrl)
    const discovery = await discoverRemoteMcpOAuth(serverUrl, { fetchImpl })
    const scope = params.scope?.trim() || discovery.scopesSupported?.join(' ') || undefined
    if (discovery.registrationEndpoint) {
      const registered = await registerRemoteMcpDynamicClient({
        registrationEndpoint: discovery.registrationEndpoint,
        redirectUri: params.redirectUri,
        clientName: params.name?.trim() || clientName,
        scope,
        fetchImpl,
      })
      const flow = await beginAuthorizationFlow({
        userId: params.userId,
        serverUrl,
        mcpServerId: params.mcpServerId,
        name: params.name,
        workspaceId: params.workspaceId,
        redirectUri: params.redirectUri,
        scope,
        discovery,
        authMode: 'oauth_dcr',
        clientId: registered.clientId,
        clientSecret: registered.clientSecret,
        tokenEndpointAuthMethod: registered.tokenEndpointAuthMethod,
      })
      return {
        status: 'authorization_required',
        authModeHint: 'oauth_dcr',
        authorizeUrl: flow.authorizeUrl,
        state: flow.state,
        connectionId: flow.connectionId,
        expiresAt: flow.expiresAt,
        discovery: toRemoteMcpDiscoverySummary(discovery),
      }
    }

    // DCR unsupported: reuse previously saved manual client credentials if present.
    const existing = await findExistingConnection(params.userId, serverUrl)
    if (existing?.clientId && existing.authMode === 'oauth_manual') {
      let clientSecret: string | undefined
      if (existing.clientSecretEncrypted) {
        try {
          clientSecret = crypto.decrypt(existing.clientSecretEncrypted)
        } catch {
          clientSecret = undefined
        }
      }
      const flow = await beginAuthorizationFlow({
        userId: params.userId,
        serverUrl,
        mcpServerId: params.mcpServerId ?? existing.mcpServerId ?? undefined,
        name: params.name ?? existing.name ?? undefined,
        workspaceId: params.workspaceId ?? existing.workspaceId ?? undefined,
        redirectUri: params.redirectUri,
        scope: params.scope ?? existing.scope ?? undefined,
        discovery,
        authMode: 'oauth_manual',
        clientId: existing.clientId,
        clientSecret,
        tokenEndpointAuthMethod: existing.metadataJson?.tokenEndpointAuthMethod,
      })
      return {
        status: 'authorization_required',
        authModeHint: 'oauth_manual',
        authorizeUrl: flow.authorizeUrl,
        state: flow.state,
        connectionId: flow.connectionId,
        expiresAt: flow.expiresAt,
        discovery: toRemoteMcpDiscoverySummary(discovery),
      }
    }

    return {
      status: 'needs_manual_client',
      authModeHint: 'oauth_manual',
      needsManualClient: true,
      serverUrl,
      discovery: toRemoteMcpDiscoverySummary(discovery),
      message: '该远程 MCP 未提供 Dynamic Client Registration，请填写 Client ID / Client Secret 后继续授权。',
    }
  }

  const startManualAuthorization = async (params: {
    userId: string
    serverUrl: string
    mcpServerId?: string
    name?: string
    workspaceId?: string
    redirectUri: string
    clientId: string
    clientSecret?: string
    scope?: string
  }): Promise<RemoteMcpManualStartResult> => {
    if (!params.userId?.trim()) {
      throw new Error('缺少用户身份。')
    }
    const clientId = params.clientId?.trim()
    if (!clientId) {
      throw new Error('手动连接需要填写 Client ID。')
    }
    if (!isRemoteMcpHttpUrl(params.redirectUri)) {
      throw new Error('OAuth 回调地址必须是有效的 http(s) URL。')
    }
    const serverUrl = normalizeRemoteMcpServerUrl(params.serverUrl)
    const discovery = await discoverRemoteMcpOAuth(serverUrl, { fetchImpl })
    const scope = params.scope?.trim() || discovery.scopesSupported?.join(' ') || undefined
    const clientSecret = params.clientSecret?.trim() || undefined
    const flow = await beginAuthorizationFlow({
      userId: params.userId,
      serverUrl,
      mcpServerId: params.mcpServerId,
      name: params.name,
      workspaceId: params.workspaceId,
      redirectUri: params.redirectUri,
      scope,
      discovery,
      authMode: 'oauth_manual',
      clientId,
      clientSecret,
    })
    return {
      status: 'authorization_required',
      authModeHint: 'oauth_manual',
      authorizeUrl: flow.authorizeUrl,
      state: flow.state,
      connectionId: flow.connectionId,
      expiresAt: flow.expiresAt,
      discovery: toRemoteMcpDiscoverySummary(discovery),
    }
  }

  const markConnectionError = async (connectionId: string | undefined, message: string) => {
    if (!connectionId) {
      return
    }
    try {
      await store.updateConnection(connectionId, {
        status: 'error',
        message: sanitizeRemoteMcpErrorMessage(message),
        updatedAt: new Date(now()).toISOString(),
      })
    } catch {
      // Best-effort status update; never log secret-bearing context.
    }
  }

  const handleAuthorizationCallback = async (params: {
    state?: string
    code?: string
    error?: string
    errorDescription?: string
  }): Promise<RemoteMcpCallbackResult> => {
    const state = params.state?.trim()
    if (!state) {
      return { ok: false, error: '缺少 OAuth state。' }
    }
    const flow = takePendingFlow(state)
    if (!flow) {
      return { ok: false, error: 'OAuth state 无效或已过期，请重新发起连接。' }
    }
    if (params.error) {
      const message = `授权失败：${params.error}${params.errorDescription ? ` (${params.errorDescription})` : ''}`
      await markConnectionError(flow.connectionId, message)
      return { ok: false, error: sanitizeRemoteMcpErrorMessage(message), connectionId: flow.connectionId }
    }
    const code = params.code?.trim()
    if (!code) {
      await markConnectionError(flow.connectionId, '授权回调缺少 code。')
      return { ok: false, error: '授权回调缺少 code。', connectionId: flow.connectionId }
    }

    try {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: flow.redirectUri,
        code_verifier: flow.codeVerifier,
      })
      if (flow.resource) {
        body.set('resource', flow.resource)
      }
      if (flow.scope) {
        body.set('scope', flow.scope)
      }
      const headers: Record<string, string> = {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      }
      const authMethod = pickTokenEndpointAuthMethod({
        explicit: flow.tokenEndpointAuthMethod,
        clientSecret: flow.clientSecret,
        supported: flow.metadata.tokenEndpointAuthMethodsSupported,
      })
      applyTokenEndpointClientAuth({
        headers,
        body,
        clientId: flow.clientId,
        clientSecret: flow.clientSecret,
        authMethod,
      })

      const response = await fetchWithTimeout(fetchImpl, flow.tokenEndpoint, {
        method: 'POST',
        headers,
        body: body.toString(),
      })
      const payload = await readJsonRecord(response)
      const accessToken = readString(payload?.access_token)
      if (!response?.ok || !payload || !accessToken) {
        const oauthError = readString(payload?.error)
        const message = `令牌交换失败 (${response?.status ?? 'network'})${oauthError ? `: ${oauthError}` : ''}`
        await markConnectionError(flow.connectionId, message)
        return { ok: false, error: sanitizeRemoteMcpErrorMessage(message), connectionId: flow.connectionId }
      }

      const refreshToken = readString(payload.refresh_token)
      const tokenType = readString(payload.token_type) ?? 'Bearer'
      const scope = readString(payload.scope) ?? flow.scope ?? null
      const expiresAt = parseTokenExpiresAt(payload, now()) ?? null
      const currentIso = new Date(now()).toISOString()
      const accountLabel = readString(payload.account_label)
        ?? readString(payload.account_email)
        ?? readString(payload.account_name)

      const updated = await store.updateConnection(flow.connectionId, {
        accessTokenEncrypted: crypto.encrypt(accessToken),
        refreshTokenEncrypted: refreshToken ? crypto.encrypt(refreshToken) : null,
        tokenType,
        scope,
        expiresAt,
        accountLabel: accountLabel ?? null,
        status: 'connected',
        message: null,
        updatedAt: currentIso,
      })
      if (!updated) {
        return { ok: false, error: '连接记录不存在，无法保存令牌。', connectionId: flow.connectionId }
      }
      return { ok: true, connection: toPublicRemoteMcpConnection(updated) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await markConnectionError(flow.connectionId, `令牌交换异常：${message}`)
      return { ok: false, error: sanitizeRemoteMcpErrorMessage(message), connectionId: flow.connectionId }
    }
  }

  const refreshAccessToken = async (
    row: RemoteMcpOAuthConnectionRecord,
    refreshToken: string,
  ): Promise<string | null> => {
    const tokenEndpoint = row.metadataJson?.tokenEndpoint
    if (!tokenEndpoint || !row.clientId) {
      return null
    }
    try {
      let clientSecret: string | undefined
      if (row.clientSecretEncrypted) {
        try {
          clientSecret = crypto.decrypt(row.clientSecretEncrypted)
        } catch {
          clientSecret = undefined
        }
      }
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      })
      if (row.resource) {
        body.set('resource', row.resource)
      }
      if (row.scope) {
        body.set('scope', row.scope)
      }
      const headers: Record<string, string> = {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      }
      const authMethod = pickTokenEndpointAuthMethod({
        explicit: row.metadataJson?.tokenEndpointAuthMethod,
        clientSecret,
        supported: row.metadataJson?.tokenEndpointAuthMethodsSupported,
      })
      applyTokenEndpointClientAuth({
        headers,
        body,
        clientId: row.clientId,
        clientSecret,
        authMethod,
      })
      const response = await fetchWithTimeout(fetchImpl, tokenEndpoint, {
        method: 'POST',
        headers,
        body: body.toString(),
      })
      const payload = await readJsonRecord(response)
      const accessToken = readString(payload?.access_token)
      if (!response?.ok || !payload || !accessToken) {
        throw new Error(`令牌刷新失败 (${response?.status ?? 'network'})`)
      }
      const nextRefreshToken = readString(payload.refresh_token)
      const expiresAt = parseTokenExpiresAt(payload, now()) ?? null
      await store.updateConnection(row.id, {
        accessTokenEncrypted: crypto.encrypt(accessToken),
        refreshTokenEncrypted: nextRefreshToken ? crypto.encrypt(nextRefreshToken) : row.refreshTokenEncrypted,
        tokenType: readString(payload.token_type) ?? row.tokenType,
        scope: readString(payload.scope) ?? row.scope,
        expiresAt,
        status: 'connected',
        message: null,
        updatedAt: new Date(now()).toISOString(),
      })
      return accessToken
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const expiresAtMs = row.expiresAt ? Date.parse(row.expiresAt) : Number.NaN
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now()) {
        await markConnectionError(row.id, message)
      }
      return null
    }
  }

  const resolveAccessTokenForConnection = async (
    row: RemoteMcpOAuthConnectionRecord,
  ): Promise<string | null> => {
    if (row.status !== 'connected' || !row.accessTokenEncrypted) {
      return null
    }
    let currentAccessToken: string
    try {
      currentAccessToken = crypto.decrypt(row.accessTokenEncrypted)
    } catch {
      return null
    }
    const expiresAtMs = row.expiresAt ? Date.parse(row.expiresAt) : Number.NaN
    const nearExpiry = Number.isFinite(expiresAtMs) && expiresAtMs - refreshSkewMs <= now()
    if (!nearExpiry || !row.refreshTokenEncrypted) {
      return currentAccessToken
    }
    let refreshToken: string
    try {
      refreshToken = crypto.decrypt(row.refreshTokenEncrypted)
    } catch {
      return Number.isFinite(expiresAtMs) && expiresAtMs <= now() ? null : currentAccessToken
    }
    const refreshed = await refreshAccessToken(row, refreshToken)
    if (refreshed) {
      return refreshed
    }
    if (Number.isFinite(expiresAtMs) && expiresAtMs <= now()) {
      return null
    }
    return currentAccessToken
  }

  const getConnectionForUser = async (params: {
    userId?: string
    connectionId?: string
  }): Promise<RemoteMcpOAuthConnectionRecord | null> => {
    const userId = params.userId?.trim()
    const connectionId = params.connectionId?.trim()
    if (!userId || !connectionId) {
      return null
    }
    const row = await store.getConnectionById(connectionId)
    if (!row || row.ownerUserId !== userId) {
      return null
    }
    return row
  }

  const authorizeConnection = async (params: {
    userId?: string
    connectionId?: string
  }): Promise<{ connection: RemoteMcpOAuthConnectionRecord; accessToken: string } | null> => {
    const row = await getConnectionForUser(params)
    if (!row) {
      return null
    }
    const accessToken = await resolveAccessTokenForConnection(row)
    if (!accessToken) {
      return null
    }
    return { connection: row, accessToken }
  }

  const authorizeServer = async (params: {
    userId?: string
    serverUrl: string
  }): Promise<{ connection: RemoteMcpOAuthConnectionRecord; accessToken: string } | null> => {
    const userId = params.userId?.trim()
    if (!userId) {
      return null
    }
    const normalizedServerUrl = normalizeRemoteMcpServerUrl(params.serverUrl)
    if (!normalizedServerUrl) {
      return null
    }
    const rows = await store.listConnectedConnectionsForUser(userId)
    const row = rows.find((item) => normalizeRemoteMcpServerUrl(item.serverUrl) === normalizedServerUrl)
    if (!row) {
      return null
    }
    const accessToken = await resolveAccessTokenForConnection(row)
    if (!accessToken) {
      return null
    }
    return { connection: row, accessToken }
  }

  const resolveAccessTokenForServer = async (params: {
    userId?: string
    serverUrl: string
  }): Promise<{ connection: RemoteMcpOAuthConnectionRecord; accessToken: string } | null> => (
    authorizeServer(params)
  )

  const listConnections = async (params: {
    userId: string
    workspaceId?: string
  }): Promise<RemoteMcpConnectionPublic[]> => {
    const rows = await store.listConnectionsForUser(params.userId, params.workspaceId)
    return rows.map(toPublicRemoteMcpConnection)
  }

  const deleteConnection = async (params: {
    userId: string
    connectionId: string
  }): Promise<boolean> => {
    const row = await store.getConnectionById(params.connectionId)
    if (!row || row.ownerUserId !== params.userId) {
      return false
    }
    for (const [state, flow] of pendingFlows) {
      if (flow.connectionId === row.id) {
        pendingFlows.delete(state)
      }
    }
    return store.deleteConnection(row.id)
  }

  return {
    discover: (serverUrl: string) => discoverRemoteMcpOAuth(serverUrl, { fetchImpl }),
    startAuthorization,
    startManualAuthorization,
    handleAuthorizationCallback,
    listConnections,
    deleteConnection,
    getConnectionForUser,
    authorizeConnection,
    authorizeServer,
    resolveAccessTokenForServer,
    resolveAccessTokenForConnection,
  }
}

export const defaultRemoteMcpOAuthService = createRemoteMcpOAuthService()
