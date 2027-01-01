/**
 * [INPUT]: Authenticated runtime MCP request for a specific acting user plus server-side Composio service.
 * [OUTPUT]: Meta-tool-only MCP responses; server attaches the user's Composio token upstream and preserves authorization links verbatim.
 * [POS]: Wemux-side Composio MCP proxy; tokens never leave the server, tool results are never redacted or truncated.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { COMPOSIO_MAX_EXPOSED_TOOLS } from '@shared/composio'
import { ComposioError } from './composio-errors'
import type { ComposioService } from './composio-connection-service'
import type { FetchLike } from './composio-oauth'

const UPSTREAM_TIMEOUT_MS = 60_000

export const COMPOSIO_SERVER_INSTRUCTIONS = [
  'You are connected to Composio through Wemux. Only a small set of Composio meta-tools is exposed; app tools are discovered on demand.',
  'Always call COMPOSIO_SEARCH_TOOLS first to find relevant tools and a suggested execution plan for the user request.',
  'Use COMPOSIO_GET_TOOL_SCHEMAS to inspect tool inputs and COMPOSIO_MULTI_EXECUTE_TOOL to execute discovered tools.',
  'Use COMPOSIO_MANAGE_CONNECTIONS to list or add app connections, and COMPOSIO_WAIT_FOR_CONNECTIONS to wait for authorization.',
  'When a tool result contains an app authorization/OAuth link, show the complete URL verbatim to the user as a clickable link and ask them to finish authorization in the browser; after they authorize, retry the original request. Never hide, shorten, or rewrite that link.',
].join('\n')

const COMPOSIO_TOOL_USAGE_NOTE = [
  'Wemux Composio usage: call COMPOSIO_SEARCH_TOOLS first to discover the right tools and execution plan.',
  'If an app is not authorized yet, the tool result includes an authorization link; show the complete clickable URL to the user and retry after they authorize.',
].join(' ')

type JsonRpcId = string | number | null | undefined

type JsonRpcRequest = {
  jsonrpc?: string
  id?: JsonRpcId
  method?: string
  params?: Record<string, unknown>
}

type JsonRpcResponse = {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
)

const appendToolUsageNote = (description: unknown) => {
  const base = typeof description === 'string' ? description.trim() : ''
  if (base.includes('Wemux Composio usage:')) {
    return base
  }
  return base ? `${base}\n\n${COMPOSIO_TOOL_USAGE_NOTE}` : COMPOSIO_TOOL_USAGE_NOTE
}

export const selectComposioExposedTools = (
  tools: unknown[],
  maxTools = COMPOSIO_MAX_EXPOSED_TOOLS,
): Record<string, unknown>[] => {
  const validTools = tools
    .filter((tool): tool is Record<string, unknown> => (
      isRecord(tool) && typeof tool.name === 'string' && tool.name.trim().length > 0
    ))
  const metaTools = validTools.filter((tool) => String(tool.name).startsWith('COMPOSIO_'))
  const source = metaTools.length > 0 ? metaTools : validTools
  const limit = Math.max(1, maxTools)
  return source.slice(0, limit).map((tool) => ({
    ...tool,
    description: appendToolUsageNote(tool.description),
  }))
}

const augmentInitializePayload = (payload: JsonRpcResponse): JsonRpcResponse => {
  if (!isRecord(payload.result)) {
    return payload
  }
  const upstreamInstructions = typeof payload.result.instructions === 'string'
    ? payload.result.instructions.trim()
    : ''
  return {
    ...payload,
    result: {
      ...payload.result,
      instructions: upstreamInstructions
        ? `${COMPOSIO_SERVER_INSTRUCTIONS}\n\n${upstreamInstructions}`
        : COMPOSIO_SERVER_INSTRUCTIONS,
    },
  }
}

const transformUpstreamPayload = (payload: JsonRpcResponse, method: string | undefined, maxTools?: number): JsonRpcResponse => {
  if (method === 'initialize') {
    return augmentInitializePayload(payload)
  }
  if (method === 'tools/list' && isRecord(payload.result) && Array.isArray(payload.result.tools)) {
    return {
      ...payload,
      result: {
        ...payload.result,
        tools: selectComposioExposedTools(payload.result.tools, maxTools),
      },
    }
  }
  return payload
}

const parseSseJsonRpcPayload = (text: string): unknown => {
  let selected: unknown = null
  for (const block of text.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
    if (dataLines.length === 0) {
      continue
    }
    const data = dataLines.map((line) => line.slice('data:'.length).trim()).join('\n')
    if (!data || data === '[DONE]') {
      continue
    }
    try {
      const parsed = JSON.parse(data) as unknown
      if (isRecord(parsed) && ('result' in parsed || 'error' in parsed)) {
        selected = parsed
      } else if (selected === null) {
        selected = parsed
      }
    } catch {
      // Ignore malformed SSE blocks; a valid JSON-RPC frame elsewhere still works.
    }
  }
  return selected
}

export const parseUpstreamMcpResponse = async (response: Response): Promise<JsonRpcResponse | null> => {
  const text = await response.text()
  if (!text.trim()) {
    return null
  }
  const contentType = response.headers.get('content-type') ?? ''
  const trimmed = text.trim()
  const looksLikeSse = contentType.includes('text/event-stream')
    || trimmed.startsWith('event:')
    || trimmed.startsWith('data:')
  if (looksLikeSse) {
    const parsed = parseSseJsonRpcPayload(text)
    return isRecord(parsed) ? parsed as unknown as JsonRpcResponse : null
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return isRecord(parsed) ? parsed as unknown as JsonRpcResponse : null
  } catch {
    throw new ComposioError('upstream_invalid_response', 'Composio MCP 返回了无法解析的响应。')
  }
}

const jsonRpcResponse = (
  body: JsonRpcResponse,
  options?: { status?: number; sessionId?: string | null; protocolVersion?: string | null },
) => new Response(JSON.stringify(body), {
  status: options?.status ?? 200,
  headers: {
    'content-type': 'application/json',
    ...(options?.sessionId ? { 'mcp-session-id': options.sessionId } : {}),
    ...(options?.protocolVersion ? { 'mcp-protocol-version': options.protocolVersion } : {}),
  },
})

const jsonRpcError = (id: JsonRpcId, code: number, message: string) => jsonRpcResponse({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
})

const toolErrorResult = (id: JsonRpcId, message: string) => jsonRpcResponse({
  jsonrpc: '2.0',
  id: id ?? null,
  result: {
    isError: true,
    content: [{ type: 'text', text: message }],
  },
})

const unconnectedMessage = (reason: 'not_connected' | 'reauth_required') => (
  reason === 'reauth_required'
    ? 'Composio 连接已失效。请在 Wemux 的 Integrations 页面重新连接 Composio 后重试。'
    : 'Composio 尚未连接。请在 Wemux 的 Integrations 页面点击 Connect Composio 完成授权后重试。'
)

const buildLocalUnconnectedResponse = (params: {
  payload: JsonRpcRequest
  reason: 'not_connected' | 'reauth_required'
}) => {
  const { payload, reason } = params
  const method = payload.method
  if (method === 'initialize') {
    const requestedVersion = typeof payload.params?.protocolVersion === 'string'
      ? payload.params.protocolVersion
      : '2025-06-18'
    return jsonRpcResponse({
      jsonrpc: '2.0',
      id: payload.id ?? null,
      result: {
        protocolVersion: requestedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'wemux-composio', version: '1.0.0' },
        instructions: `${COMPOSIO_SERVER_INSTRUCTIONS}\n\n${unconnectedMessage(reason)}`,
      },
    })
  }
  if (method === 'tools/list') {
    return jsonRpcResponse({
      jsonrpc: '2.0',
      id: payload.id ?? null,
      result: { tools: [] },
    })
  }
  if (method === 'tools/call') {
    return toolErrorResult(payload.id, unconnectedMessage(reason))
  }
  if (method === 'ping') {
    return jsonRpcResponse({ jsonrpc: '2.0', id: payload.id ?? null, result: {} })
  }
  return jsonRpcError(payload.id, -32001, unconnectedMessage(reason))
}

const forwardUpstream = async (params: {
  fetchImpl: FetchLike
  mcpUrl: string
  accessToken: string
  request: Request
  bodyText: string
}) => {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${params.accessToken}`,
  }
  const sessionId = params.request.headers.get('mcp-session-id')
  const protocolVersion = params.request.headers.get('mcp-protocol-version')
  if (sessionId) {
    headers['mcp-session-id'] = sessionId
  }
  if (protocolVersion) {
    headers['mcp-protocol-version'] = protocolVersion
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  try {
    return await params.fetchImpl(params.mcpUrl, {
      method: 'POST',
      headers,
      body: params.bodyText,
      signal: controller.signal,
    })
  } catch {
    throw new ComposioError('upstream_unreachable', 'Composio MCP 服务暂时不可用。')
  } finally {
    clearTimeout(timer)
  }
}

const forwardWithRefreshRetry = async (params: {
  service: ComposioService
  fetchImpl: FetchLike
  mcpUrl: string
  userId: string
  request: Request
  bodyText: string
  initialAccessToken: string
}) => {
  let response = await forwardUpstream({
    fetchImpl: params.fetchImpl,
    mcpUrl: params.mcpUrl,
    accessToken: params.initialAccessToken,
    request: params.request,
    bodyText: params.bodyText,
  })
  if (response.status !== 401) {
    return response
  }
  await response.body?.cancel().catch(() => undefined)
  const refreshed = await params.service.getValidAccessToken(params.userId, { forceRefresh: true }).catch((error) => {
    if (error instanceof ComposioError && (error.code === 'reauth_required' || error.code === 'not_connected')) {
      return null
    }
    throw error
  })
  if (!refreshed) {
    return new Response(null, { status: 401 })
  }
  response = await forwardUpstream({
    fetchImpl: params.fetchImpl,
    mcpUrl: params.mcpUrl,
    accessToken: refreshed.accessToken,
    request: params.request,
    bodyText: params.bodyText,
  })
  return response
}

export const handleComposioMcpHttpRequest = async (params: {
  userId: string
  request: Request
  service: ComposioService
  fetchImpl?: FetchLike
  maxExposedTools?: number
}): Promise<Response> => {
  const fetchImpl = params.fetchImpl ?? fetch
  const method = params.request.method.toUpperCase()
  if (method === 'DELETE') {
    return new Response(null, { status: 204 })
  }
  if (method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'content-type': 'application/json', allow: 'POST' },
    })
  }

  const bodyText = await params.request.text()
  let parsedBody: unknown
  try {
    parsedBody = bodyText.trim() ? JSON.parse(bodyText) as unknown : null
  } catch {
    return jsonRpcError(null, -32700, 'Invalid JSON')
  }
  if (!isRecord(parsedBody) || typeof parsedBody.method !== 'string') {
    return jsonRpcError(null, -32600, 'Invalid Request')
  }
  const payload = parsedBody as unknown as JsonRpcRequest
  const isNotification = !Object.prototype.hasOwnProperty.call(payload, 'id')

  let lease: Awaited<ReturnType<ComposioService['getValidAccessToken']>>
  try {
    lease = await params.service.getValidAccessToken(params.userId)
  } catch (error) {
    if (error instanceof ComposioError && (error.code === 'reauth_required' || error.code === 'not_connected')) {
      return buildLocalUnconnectedResponse({ payload, reason: error.code === 'reauth_required' ? 'reauth_required' : 'not_connected' })
    }
    throw error
  }

  if (!lease) {
    if (isNotification) {
      return new Response(null, { status: 202 })
    }
    return buildLocalUnconnectedResponse({ payload, reason: 'not_connected' })
  }

  let upstreamResponse: Response
  try {
    upstreamResponse = await forwardWithRefreshRetry({
      service: params.service,
      fetchImpl,
      mcpUrl: lease.connection.mcpUrl,
      userId: params.userId,
      request: params.request,
      bodyText,
      initialAccessToken: lease.accessToken,
    })
  } catch (error) {
    if (error instanceof ComposioError) {
      if (isNotification) {
        return new Response(null, { status: 202 })
      }
      if (error.code === 'reauth_required') {
        return toolErrorResult(payload.id, unconnectedMessage('reauth_required'))
      }
      return jsonRpcError(payload.id, -32000, error.message)
    }
    throw error
  }

  if (isNotification) {
    await upstreamResponse.body?.cancel().catch(() => undefined)
    return new Response(null, { status: 202 })
  }

  if (upstreamResponse.status === 401) {
    return toolErrorResult(payload.id, unconnectedMessage('reauth_required'))
  }
  if (!upstreamResponse.ok) {
    await upstreamResponse.body?.cancel().catch(() => undefined)
    return jsonRpcError(payload.id, -32000, `Composio MCP 上游返回 HTTP ${upstreamResponse.status}。`)
  }

  const upstreamPayload = await parseUpstreamMcpResponse(upstreamResponse)
  if (!upstreamPayload) {
    if (payload.method === 'notifications/initialized') {
      return new Response(null, { status: 202 })
    }
    return jsonRpcError(payload.id, -32000, 'Composio MCP 上游返回了空响应。')
  }

  const transformed = transformUpstreamPayload(upstreamPayload, payload.method, params.maxExposedTools)
  return jsonRpcResponse(transformed, {
    sessionId: upstreamResponse.headers.get('mcp-session-id'),
    protocolVersion: upstreamResponse.headers.get('mcp-protocol-version'),
  })
}
