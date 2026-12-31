/**
 * [INPUT]: Public Composio Connect contract shared by web, server, and worker.
 * [OUTPUT]: Safe connection summary types plus public OAuth/MCP endpoint constants and meta-tool metadata.
 * [POS]: Cross-runtime Composio Connect shared contract; never contains user credentials or tokens.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export const COMPOSIO_DEFAULT_MCP_URL = 'https://connect.composio.dev/mcp'

/** Composio Connect 暴露给模型的固定 meta-tool（官方文档 2026-12 核对）。 */
export const COMPOSIO_META_TOOL_NAMES = [
  'COMPOSIO_SEARCH_TOOLS',
  'COMPOSIO_GET_TOOL_SCHEMAS',
  'COMPOSIO_MULTI_EXECUTE_TOOL',
  'COMPOSIO_MANAGE_CONNECTIONS',
  'COMPOSIO_WAIT_FOR_CONNECTIONS',
  'COMPOSIO_REMOTE_WORKBENCH',
  'COMPOSIO_REMOTE_BASH_TOOL',
] as const

/** 上游 tools/list 异常膨胀时的硬上限；Composio 正常只返回 meta-tool。 */
export const COMPOSIO_MAX_EXPOSED_TOOLS = 20

export type ComposioConnectionSummary = {
  connected: boolean
  connectedAt?: string
  updatedAt?: string
  tokenExpiresAt?: string
  scopes: string[]
  needsReauth?: boolean
}

export type ComposioConnectUrlResponse = {
  ok: true
  url: string
}

export type ComposioRefreshResponse = {
  ok: true
  status: ComposioConnectionSummary
}

export type ComposioDisconnectResponse = {
  ok: true
  disconnected: boolean
}
