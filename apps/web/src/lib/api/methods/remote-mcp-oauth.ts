/**
 * [INPUT]: Web API request client + shared remote MCP OAuth DTOs.
 * [OUTPUT]: Typed methods for remote MCP OAuth start/manual/list/disconnect and mediated tool calls.
 * [POS]: Web API method surface for remote MCP OAuth (kept separate from legacy connector methods).
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  RemoteMcpAuthMode,
  RemoteMcpConfirmationRequired,
  RemoteMcpConnectionPublic,
  RemoteMcpManualStartResult,
  RemoteMcpStartResult,
  RemoteMcpToolSummary,
} from '@shared/remote-mcp-oauth'
import { request } from '../client'

export type RemoteMcpOAuthConnection = RemoteMcpConnectionPublic

export type RemoteMcpOAuthStartPayload = {
  serverUrl?: string
  mcpServerId?: string
  name?: string
  workspaceId?: string
  redirectUri?: string
  scope?: string
}

export type RemoteMcpOAuthManualPayload = RemoteMcpOAuthStartPayload & {
  clientId: string
  clientSecret?: string
}

export type RemoteMcpToolCallPayload = {
  connectionId?: string
  serverUrl?: string
  mcpServerId?: string
  toolName: string
  arguments?: Record<string, unknown>
  confirmationId?: string
}

export type RemoteMcpToolCallCompleted = {
  status: 'completed'
  connectionId: string
  toolName: string
  sensitive: boolean
  result: unknown
}

export type RemoteMcpToolCallResponse = RemoteMcpConfirmationRequired | RemoteMcpToolCallCompleted

export type RemoteMcpConfirmationDecisionResponse = {
  confirmation: {
    confirmationId: string
    connectionId: string
    toolName: string
    risk: 'sensitive'
    status: 'pending' | 'approved' | 'rejected' | 'consumed'
    expiresAt: string
    decidedAt?: string
  }
}

export type RemoteMcpAuthModeSummary = RemoteMcpAuthMode

export const remoteMcpOAuthMethods = {
  startRemoteMcpOAuth: (payload: RemoteMcpOAuthStartPayload) =>
    request<RemoteMcpStartResult>('/api/remote-mcp/oauth/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  completeRemoteMcpOAuthManual: (payload: RemoteMcpOAuthManualPayload) =>
    request<RemoteMcpManualStartResult>('/api/remote-mcp/oauth/manual', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listRemoteMcpOAuthConnections: (workspaceId?: string) =>
    request<{ connections: RemoteMcpOAuthConnection[] }>(
      `/api/remote-mcp/oauth/connections${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
    ),
  deleteRemoteMcpOAuthConnection: (connectionId: string) =>
    request<{ ok: boolean }>(`/api/remote-mcp/oauth/connections/${encodeURIComponent(connectionId)}`, {
      method: 'DELETE',
    }),
  listRemoteMcpTools: (params: { connectionId?: string; serverUrl?: string; mcpServerId?: string }) => {
    const search = new URLSearchParams()
    if (params.connectionId) search.set('connectionId', params.connectionId)
    if (params.serverUrl) search.set('serverUrl', params.serverUrl)
    if (params.mcpServerId) search.set('mcpServerId', params.mcpServerId)
    return request<{ connectionId: string; serverUrl: string; tools: RemoteMcpToolSummary[] }>(
      `/api/remote-mcp/tools?${search.toString()}`,
    )
  },
  callRemoteMcpTool: (payload: RemoteMcpToolCallPayload) =>
    request<RemoteMcpToolCallResponse>('/api/remote-mcp/tools/call', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  decideRemoteMcpToolConfirmation: (confirmationId: string, decision: 'approve' | 'reject') =>
    request<RemoteMcpConfirmationDecisionResponse>('/api/remote-mcp/tools/confirm', {
      method: 'POST',
      body: JSON.stringify({ confirmationId, decision }),
    }),
}
