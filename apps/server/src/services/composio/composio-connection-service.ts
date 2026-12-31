/**
 * [INPUT]: User id, public redirect URI, OAuth callback code/state, and a persistent encrypted connection store.
 * [OUTPUT]: Safe connection summaries, safe authorization URLs, access-token leases for the server-side MCP proxy, refresh/disconnect operations.
 * [POS]: Composio Connect connection lifecycle service; encrypts tokens with secret-crypto and never exposes them to callers.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { randomUUID } from 'node:crypto'
import {
  COMPOSIO_DEFAULT_MCP_URL,
  type ComposioConnectionSummary,
} from '@shared/composio'
import { getEnv } from '@shared/env'
import { decryptSecret, encryptSecret } from '../secret-crypto'
import type { ComposioConnectionRecord, ComposioConnectionStore } from './composio-connection-store'
import { ComposioError } from './composio-errors'
import {
  buildComposioAuthorizationUrl,
  createComposioOAuthState,
  createComposioPkcePair,
  discoverComposioOAuth,
  exchangeComposioAuthorizationCode,
  readComposioOAuthState,
  refreshComposioAccessToken,
  registerComposioClient,
  type FetchLike,
} from './composio-oauth'

export type ComposioServiceConfig = {
  mcpUrl: string
  clientName: string
  scopes: string
  stateTtlMs: number
  refreshSkewMs: number
}

export type ComposioAccessTokenLease = {
  accessToken: string
  connection: ComposioConnectionRecord
}

export type ComposioService = {
  beginConnect: (params: { userId: string; redirectUri: string; returnTo?: string }) => Promise<{ url: string }>
  completeCallback: (params: {
    code: string
    state: string
    authenticatedUserId?: string
  }) => Promise<{ userId: string; returnTo: string; summary: ComposioConnectionSummary }>
  getStatus: (userId: string) => Promise<ComposioConnectionSummary>
  refreshConnection: (userId: string) => Promise<ComposioConnectionSummary>
  disconnect: (userId: string) => Promise<boolean>
  getValidAccessToken: (userId: string, options?: { forceRefresh?: boolean }) => Promise<ComposioAccessTokenLease | null>
}

export const DEFAULT_COMPOSIO_SERVICE_CONFIG: ComposioServiceConfig = {
  mcpUrl: COMPOSIO_DEFAULT_MCP_URL,
  clientName: 'Wemux',
  scopes: 'openid profile email offline_access',
  stateTtlMs: 10 * 60 * 1000,
  refreshSkewMs: 60 * 1000,
}

export const resolveComposioServiceConfig = (): ComposioServiceConfig => ({
  ...DEFAULT_COMPOSIO_SERVICE_CONFIG,
  mcpUrl: getEnv('WEMUX_COMPOSIO_MCP_URL')?.trim() || COMPOSIO_DEFAULT_MCP_URL,
  clientName: getEnv('WEMUX_COMPOSIO_CLIENT_NAME')?.trim() || DEFAULT_COMPOSIO_SERVICE_CONFIG.clientName,
})

const normalizeReturnTo = (value: string | undefined) => {
  const trimmed = value?.trim() ?? ''
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/integrations'
  }
  return trimmed.slice(0, 512)
}

const parseScopes = (value: string | null | undefined) => (
  (value ?? '').split(/\s+/).map((item) => item.trim()).filter(Boolean)
)

const summarizeConnection = (record: ComposioConnectionRecord | null): ComposioConnectionSummary => {
  if (!record) {
    return { connected: false, scopes: [] }
  }
  const expiresAtMs = record.tokenExpiresAt ? Date.parse(record.tokenExpiresAt) : NaN
  const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()
  return {
    connected: true,
    connectedAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.tokenExpiresAt ? { tokenExpiresAt: record.tokenExpiresAt } : {}),
    scopes: parseScopes(record.scopes),
    ...(expired && !record.refreshTokenEncrypted ? { needsReauth: true } : {}),
  }
}

const computeTokenExpiresAt = (expiresInSeconds: number | undefined) => {
  if (expiresInSeconds === undefined || !Number.isFinite(expiresInSeconds) || expiresInSeconds < 0) {
    return null
  }
  return new Date(Date.now() + expiresInSeconds * 1000).toISOString()
}

export const createComposioService = (options: {
  store: ComposioConnectionStore
  fetchImpl?: FetchLike
  config?: Partial<ComposioServiceConfig>
}): ComposioService => {
  const fetchImpl = options.fetchImpl ?? fetch
  const config: ComposioServiceConfig = {
    ...DEFAULT_COMPOSIO_SERVICE_CONFIG,
    ...options.config,
  }
  const refreshInFlight = new Map<string, Promise<ComposioConnectionRecord>>()

  const refreshRow = async (row: ComposioConnectionRecord): Promise<ComposioConnectionRecord> => {
    if (!row.refreshTokenEncrypted) {
      throw new ComposioError('reauth_required', 'Composio 连接缺少刷新令牌，请重新连接。')
    }
    let refreshToken: string
    let clientSecret: string | undefined
    try {
      refreshToken = decryptSecret(row.refreshTokenEncrypted)
      clientSecret = row.clientSecretEncrypted ? decryptSecret(row.clientSecretEncrypted) : undefined
    } catch {
      throw new ComposioError('reauth_required', 'Composio 连接凭据无法解密，请重新连接。')
    }

    const token = await refreshComposioAccessToken({
      tokenEndpoint: row.tokenEndpoint,
      refreshToken,
      clientId: row.clientId,
      clientSecret,
      fetchImpl,
    })

    const now = new Date().toISOString()
    const nextRow: ComposioConnectionRecord = {
      ...row,
      accessTokenEncrypted: encryptSecret(token.accessToken),
      refreshTokenEncrypted: token.refreshToken
        ? encryptSecret(token.refreshToken)
        : row.refreshTokenEncrypted,
      tokenExpiresAt: computeTokenExpiresAt(token.expiresInSeconds),
      scopes: token.scopes ?? row.scopes,
      updatedAt: now,
    }
    await options.store.upsert(nextRow)
    return nextRow
  }

  const refreshSingleFlight = async (userId: string, row: ComposioConnectionRecord) => {
    const existing = refreshInFlight.get(userId)
    if (existing) {
      return existing
    }
    const pending = refreshRow(row).finally(() => {
      refreshInFlight.delete(userId)
    })
    refreshInFlight.set(userId, pending)
    return pending
  }

  const decryptAccessToken = (row: ComposioConnectionRecord) => {
    try {
      return decryptSecret(row.accessTokenEncrypted)
    } catch {
      throw new ComposioError('reauth_required', 'Composio 访问令牌无法解密，请重新连接。')
    }
  }

  return {
    async beginConnect(params) {
      const metadata = await discoverComposioOAuth({ mcpUrl: config.mcpUrl, fetchImpl })
      const client = await registerComposioClient({
        registrationEndpoint: metadata.registrationEndpoint,
        redirectUri: params.redirectUri,
        clientName: config.clientName,
        scopes: config.scopes,
        fetchImpl,
      })
      const { codeVerifier, codeChallenge } = createComposioPkcePair()
      const state = createComposioOAuthState({
        userId: params.userId,
        returnTo: normalizeReturnTo(params.returnTo),
        codeVerifier,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        redirectUri: params.redirectUri,
        tokenEndpoint: metadata.tokenEndpoint,
        mcpUrl: config.mcpUrl,
        scopes: config.scopes,
        ttlMs: config.stateTtlMs,
      })
      const url = buildComposioAuthorizationUrl({
        metadata,
        clientId: client.clientId,
        redirectUri: params.redirectUri,
        state,
        codeChallenge,
        scopes: config.scopes,
      })
      return { url }
    },

    async completeCallback(params) {
      const state = readComposioOAuthState(params.state)
      if (!state) {
        throw new ComposioError('invalid_state', 'Composio 授权状态无效或已过期，请重新发起连接。')
      }
      if (params.authenticatedUserId && params.authenticatedUserId !== state.userId) {
        throw new ComposioError('invalid_state', 'Composio 授权状态与当前用户不匹配。')
      }
      if (!params.code.trim()) {
        throw new ComposioError('oauth_callback_failed', 'Composio 授权回调缺少 code。')
      }

      const token = await exchangeComposioAuthorizationCode({
        tokenEndpoint: state.tokenEndpoint,
        code: params.code.trim(),
        redirectUri: state.redirectUri,
        clientId: state.clientId,
        clientSecret: state.clientSecret,
        codeVerifier: state.codeVerifier,
        fetchImpl,
      })

      const existing = await options.store.getByUserId(state.userId)
      const now = new Date().toISOString()
      const record: ComposioConnectionRecord = {
        id: existing?.id ?? randomUUID(),
        userId: state.userId,
        clientId: state.clientId,
        clientSecretEncrypted: state.clientSecret ? encryptSecret(state.clientSecret) : null,
        redirectUri: state.redirectUri,
        tokenEndpoint: state.tokenEndpoint,
        mcpUrl: state.mcpUrl,
        accessTokenEncrypted: encryptSecret(token.accessToken),
        refreshTokenEncrypted: token.refreshToken ? encryptSecret(token.refreshToken) : null,
        tokenExpiresAt: computeTokenExpiresAt(token.expiresInSeconds),
        scopes: token.scopes ?? state.scopes,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      await options.store.upsert(record)
      return {
        userId: state.userId,
        returnTo: normalizeReturnTo(state.returnTo),
        summary: summarizeConnection(record),
      }
    },

    async getStatus(userId) {
      const row = await options.store.getByUserId(userId)
      return summarizeConnection(row)
    },

    async refreshConnection(userId) {
      const row = await options.store.getByUserId(userId)
      if (!row) {
        throw new ComposioError('not_connected', 'Composio 尚未连接。')
      }
      const nextRow = await refreshSingleFlight(userId, row)
      return summarizeConnection(nextRow)
    },

    async disconnect(userId) {
      return options.store.deleteByUserId(userId)
    },

    async getValidAccessToken(userId, getOptions) {
      const row = await options.store.getByUserId(userId)
      if (!row) {
        return null
      }
      const expiresAtMs = row.tokenExpiresAt ? Date.parse(row.tokenExpiresAt) : NaN
      const expiresSoon = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now() + config.refreshSkewMs
      let activeRow = row
      if (getOptions?.forceRefresh || (expiresSoon && row.refreshTokenEncrypted)) {
        activeRow = await refreshSingleFlight(userId, row)
      }
      return {
        accessToken: decryptAccessToken(activeRow),
        connection: activeRow,
      }
    },
  }
}

export const summarizeComposioConnectionRecord = summarizeConnection
