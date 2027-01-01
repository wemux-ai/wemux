/**
 * [INPUT]: Authenticated user, connected remote MCP OAuth connection, tool name/arguments, and confirmation decisions.
 * [OUTPUT]: Remote MCP tools/list metadata with sensitive flags, confirmation-gated tools/call, and single-use approval records.
 * [POS]: Server-side remote MCP tool mediation path (Wemux API); direct OpenCode calls use injected Authorization headers.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  classifyRemoteMcpToolRisk,
  type RemoteMcpConfirmationRequired,
  type RemoteMcpToolSummary,
} from '@shared/remote-mcp-oauth'
import {
  defaultRemoteMcpOAuthService,
  sanitizeRemoteMcpErrorMessage,
  type RemoteMcpFetch,
  type RemoteMcpOAuthService,
} from './remote-mcp-oauth-service'

const REQUEST_TIMEOUT_MS = 15000
const DEFAULT_CONFIRMATION_TTL_MS = 10 * 60 * 1000
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

export class RemoteMcpToolServiceError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'RemoteMcpToolServiceError'
    this.code = code
    this.status = status
  }
}

export type RemoteMcpToolCallCompleted = {
  status: 'completed'
  connectionId: string
  toolName: string
  sensitive: boolean
  result: unknown
}

export type RemoteMcpToolCallResult = RemoteMcpConfirmationRequired | RemoteMcpToolCallCompleted

export type RemoteMcpToolConfirmationStatus = 'pending' | 'approved' | 'rejected' | 'consumed'

export type RemoteMcpToolConfirmationPublic = {
  confirmationId: string
  connectionId: string
  toolName: string
  risk: 'sensitive'
  status: RemoteMcpToolConfirmationStatus
  expiresAt: string
  decidedAt?: string
}

type RemoteMcpToolConfirmationRecord = {
  id: string
  userId: string
  connectionId: string
  toolName: string
  payloadHash: string
  status: RemoteMcpToolConfirmationStatus
  createdAtMs: number
  expiresAtMs: number
  decidedAtMs?: number
  decidedBy?: string
  consumedAtMs?: number
}

export type CreateRemoteMcpToolServiceOptions = {
  oauthService?: RemoteMcpOAuthService
  fetchImpl?: RemoteMcpFetch
  now?: () => number
  confirmationTtlMs?: number
}

type JsonRpcEnvelope = {
  ok: boolean
  status: number
  payload: Record<string, unknown> | null
  sessionId?: string
  id?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const readString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

const hashToolCallPayload = (params: {
  connectionId: string
  toolName: string
  arguments: Record<string, unknown>
}) => createHash('sha256').update(stableStringify(params)).digest('hex')

const redactSecretValue = (value: unknown, secrets: string[]): unknown => {
  const activeSecrets = secrets.filter((secret) => secret && secret.length >= 6)
  if (activeSecrets.length === 0) {
    return value
  }
  if (typeof value === 'string') {
    return activeSecrets.reduce((result, secret) => result.split(secret).join('[redacted]'), value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretValue(item, activeSecrets))
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactSecretValue(item, activeSecrets)]),
    )
  }
  return value
}

const readJsonRpcResponse = async (
  response: Response,
  expectedId?: string,
): Promise<Record<string, unknown> | null> => {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('text/event-stream')) {
    const text = await response.text().catch(() => '')
    const blocks = text.split(/\r?\n\r?\n+/)
    let fallback: Record<string, unknown> | null = null
    for (const block of blocks) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trim())
        .join('\n')
      if (!data) {
        continue
      }
      try {
        const parsed = JSON.parse(data) as unknown
        if (!isRecord(parsed)) {
          continue
        }
        if (expectedId === undefined || parsed.id === expectedId) {
          return parsed
        }
        fallback ??= parsed
      } catch {
        // Ignore non-JSON SSE comment/keepalive events.
      }
    }
    return fallback
  }
  try {
    const parsed = await response.json() as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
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

const readJsonRpcError = (payload: Record<string, unknown> | null): string | undefined => {
  if (!payload || !isRecord(payload.error)) {
    return undefined
  }
  return readString(payload.error.message) ?? 'remote_mcp_error'
}

export const createRemoteMcpToolService = (options: CreateRemoteMcpToolServiceOptions = {}) => {
  const oauthService = options.oauthService ?? defaultRemoteMcpOAuthService
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const now = options.now ?? (() => Date.now())
  const confirmationTtlMs = options.confirmationTtlMs ?? DEFAULT_CONFIRMATION_TTL_MS
  const confirmations = new Map<string, RemoteMcpToolConfirmationRecord>()

  const pruneConfirmations = () => {
    const current = now()
    for (const [id, record] of confirmations) {
      if (record.status === 'pending' && record.expiresAtMs <= current) {
        confirmations.delete(id)
      }
    }
  }

  const toPublicConfirmation = (record: RemoteMcpToolConfirmationRecord): RemoteMcpToolConfirmationPublic => ({
    confirmationId: record.id,
    connectionId: record.connectionId,
    toolName: record.toolName,
    risk: 'sensitive',
    status: record.status,
    expiresAt: new Date(record.expiresAtMs).toISOString(),
    ...(record.decidedAtMs ? { decidedAt: new Date(record.decidedAtMs).toISOString() } : {}),
  })

  const resolveAuthorizedConnection = async (params: {
    userId: string
    connectionId?: string
    serverUrl?: string
    mcpServerId?: string
  }) => {
    const userId = params.userId?.trim()
    if (!userId) {
      throw new RemoteMcpToolServiceError('unauthorized', '缺少用户身份。', 401)
    }
    let authorized = params.connectionId
      ? await oauthService.authorizeConnection({ userId, connectionId: params.connectionId })
      : null
    if (!authorized && !params.connectionId && params.serverUrl) {
      authorized = await oauthService.authorizeServer({ userId, serverUrl: params.serverUrl })
    }
    if (!authorized && params.mcpServerId) {
      const connections = await oauthService.listConnections({ userId })
      const match = connections.find((item) => item.mcpServerId === params.mcpServerId)
      if (match) {
        authorized = await oauthService.authorizeConnection({ userId, connectionId: match.connectionId })
      }
    }
    if (!authorized) {
      throw new RemoteMcpToolServiceError('connection_not_connected', '未找到已连接的远程 MCP OAuth 连接。', 404)
    }
    return authorized
  }

  const postJsonRpc = async (params: {
    endpoint: string
    accessToken: string
    method: string
    rpcParams: Record<string, unknown>
    notification?: boolean
    sessionId?: string
    protocolVersion?: string
  }): Promise<JsonRpcEnvelope> => {
    const id = params.notification ? undefined : randomUUID()
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${params.accessToken}`,
    }
    if (params.sessionId) {
      headers['mcp-session-id'] = params.sessionId
    }
    if (params.protocolVersion) {
      headers['mcp-protocol-version'] = params.protocolVersion
    }
    const body = {
      jsonrpc: '2.0',
      method: params.method,
      params: params.rpcParams,
      ...(id ? { id } : {}),
    }
    const response = await fetchWithTimeout(fetchImpl, params.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    if (!response) {
      throw new RemoteMcpToolServiceError('remote_mcp_unreachable', '远程 MCP 服务不可达。', 502)
    }
    const sessionId = response.headers.get('mcp-session-id') ?? undefined
    if (params.notification) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: response.ok, status: response.status, payload: null, sessionId, id }
    }
    const payload = await readJsonRpcResponse(response, id)
    return { ok: response.ok, status: response.status, payload, sessionId, id }
  }

  const performJsonRpcRequest = async (params: {
    endpoint: string
    accessToken: string
    method: string
    rpcParams: Record<string, unknown>
  }): Promise<Record<string, unknown>> => {
    const direct = await postJsonRpc({
      endpoint: params.endpoint,
      accessToken: params.accessToken,
      method: params.method,
      rpcParams: params.rpcParams,
    })
    const directError = readJsonRpcError(direct.payload)
    const needsInitialize = !direct.ok
      || /session|initiali[sz]ed|protocol/i.test(directError ?? '')
    if (!needsInitialize) {
      if (directError) {
        throw new RemoteMcpToolServiceError('remote_mcp_error', sanitizeRemoteMcpErrorMessage(directError), 502)
      }
      if (!direct.payload) {
        throw new RemoteMcpToolServiceError('remote_mcp_invalid_response', '远程 MCP 返回无效响应。', 502)
      }
      return direct.payload
    }

    const initialize = await postJsonRpc({
      endpoint: params.endpoint,
      accessToken: params.accessToken,
      method: 'initialize',
      rpcParams: {
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'wemux', version: '1.0.0' },
      },
    })
    const initError = readJsonRpcError(initialize.payload)
    if (!initialize.ok || initError || !initialize.payload) {
      throw new RemoteMcpToolServiceError(
        'remote_mcp_initialize_failed',
        sanitizeRemoteMcpErrorMessage(initError ?? '远程 MCP initialize 失败。'),
        502,
      )
    }
    const protocolVersion = readString(initialize.payload.result && isRecord(initialize.payload.result)
      ? initialize.payload.result.protocolVersion
      : undefined) ?? DEFAULT_PROTOCOL_VERSION
    await postJsonRpc({
      endpoint: params.endpoint,
      accessToken: params.accessToken,
      method: 'notifications/initialized',
      rpcParams: {},
      notification: true,
      sessionId: initialize.sessionId,
      protocolVersion,
    })
    const retried = await postJsonRpc({
      endpoint: params.endpoint,
      accessToken: params.accessToken,
      method: params.method,
      rpcParams: params.rpcParams,
      sessionId: initialize.sessionId,
      protocolVersion,
    })
    const retriedError = readJsonRpcError(retried.payload)
    if (!retried.ok || retriedError || !retried.payload) {
      throw new RemoteMcpToolServiceError(
        'remote_mcp_request_failed',
        sanitizeRemoteMcpErrorMessage(retriedError ?? '远程 MCP 请求失败。'),
        502,
      )
    }
    return retried.payload
  }

  const listTools = async (params: {
    userId: string
    connectionId?: string
    serverUrl?: string
    mcpServerId?: string
  }): Promise<{ connectionId: string; serverUrl: string; tools: RemoteMcpToolSummary[] }> => {
    const authorized = await resolveAuthorizedConnection(params)
    const payload = await performJsonRpcRequest({
      endpoint: authorized.connection.serverUrl,
      accessToken: authorized.accessToken,
      method: 'tools/list',
      rpcParams: {},
    })
    const result = isRecord(payload.result) ? payload.result : {}
    const rawTools = Array.isArray(result.tools) ? result.tools : []
    const tools: RemoteMcpToolSummary[] = rawTools
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map((item) => {
        const name = readString(item.name) ?? ''
        const description = readString(item.description)
        const risk = classifyRemoteMcpToolRisk(name, description)
        return {
          name,
          ...(description ? { description } : {}),
          risk,
          sensitive: risk === 'sensitive',
          confirmationRequired: risk === 'sensitive',
          ...(isRecord(item.inputSchema) ? { inputSchema: item.inputSchema } : {}),
          ...(isRecord(item.annotations) ? { annotations: item.annotations } : {}),
        }
      })
      .filter((item) => Boolean(item.name))
    return {
      connectionId: authorized.connection.id,
      serverUrl: authorized.connection.serverUrl,
      tools,
    }
  }

  const callTool = async (params: {
    userId: string
    connectionId?: string
    serverUrl?: string
    mcpServerId?: string
    toolName: string
    arguments?: Record<string, unknown>
    confirmationId?: string
  }): Promise<RemoteMcpToolCallResult> => {
    pruneConfirmations()
    const toolName = params.toolName?.trim()
    if (!toolName) {
      throw new RemoteMcpToolServiceError('tool_name_required', '缺少 toolName。', 400)
    }
    const args = isRecord(params.arguments) ? params.arguments : {}
    const authorized = await resolveAuthorizedConnection(params)
    const connectionId = authorized.connection.id
    const risk = classifyRemoteMcpToolRisk(toolName)

    if (risk === 'sensitive') {
      const payloadHash = hashToolCallPayload({ connectionId, toolName, arguments: args })
      const confirmationId = params.confirmationId?.trim()
      if (!confirmationId) {
        const id = randomUUID()
        const createdAtMs = now()
        const expiresAtMs = createdAtMs + confirmationTtlMs
        confirmations.set(id, {
          id,
          userId: params.userId,
          connectionId,
          toolName,
          payloadHash,
          status: 'pending',
          createdAtMs,
          expiresAtMs,
        })
        return {
          status: 'confirmation_required',
          confirmationId: id,
          connectionId,
          toolName,
          risk: 'sensitive',
          expiresAt: new Date(expiresAtMs).toISOString(),
          message: `敏感远程工具 ${toolName} 需要用户确认后才会执行。`,
        }
      }
      const record = confirmations.get(confirmationId)
      if (!record || record.userId !== params.userId) {
        throw new RemoteMcpToolServiceError('confirmation_not_found', '确认记录不存在。', 404)
      }
      if (record.connectionId !== connectionId || record.toolName !== toolName || record.payloadHash !== payloadHash) {
        throw new RemoteMcpToolServiceError('confirmation_mismatch', '确认记录与本次工具调用不匹配。', 403)
      }
      if (record.expiresAtMs <= now()) {
        throw new RemoteMcpToolServiceError('confirmation_expired', '确认已过期，请重新发起。', 410)
      }
      if (record.status !== 'approved') {
        throw new RemoteMcpToolServiceError(
          'confirmation_not_approved',
          record.status === 'consumed' ? '确认已被使用。' : '敏感工具尚未获得用户确认。',
          409,
        )
      }
      record.status = 'consumed'
      record.consumedAtMs = now()
    }

    const payload = await performJsonRpcRequest({
      endpoint: authorized.connection.serverUrl,
      accessToken: authorized.accessToken,
      method: 'tools/call',
      rpcParams: { name: toolName, arguments: args },
    })
    const result = payload.result !== undefined ? payload.result : null
    return {
      status: 'completed',
      connectionId,
      toolName,
      sensitive: risk === 'sensitive',
      result: redactSecretValue(result, [authorized.accessToken]),
    }
  }

  const decideConfirmation = async (params: {
    userId: string
    confirmationId: string
    decision: 'approve' | 'reject'
  }): Promise<RemoteMcpToolConfirmationPublic> => {
    pruneConfirmations()
    const record = confirmations.get(params.confirmationId)
    if (!record || record.userId !== params.userId) {
      throw new RemoteMcpToolServiceError('confirmation_not_found', '确认记录不存在。', 404)
    }
    if (record.expiresAtMs <= now()) {
      throw new RemoteMcpToolServiceError('confirmation_expired', '确认已过期。', 410)
    }
    if (record.status !== 'pending') {
      throw new RemoteMcpToolServiceError('confirmation_not_pending', '确认已处理，不能重复操作。', 409)
    }
    record.status = params.decision === 'approve' ? 'approved' : 'rejected'
    record.decidedAtMs = now()
    record.decidedBy = params.userId
    return toPublicConfirmation(record)
  }

  return {
    listTools,
    callTool,
    decideConfirmation,
  }
}

export type RemoteMcpToolService = ReturnType<typeof createRemoteMcpToolService>

export const defaultRemoteMcpToolService = createRemoteMcpToolService()
