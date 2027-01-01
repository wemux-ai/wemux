/**
 * [INPUT]: MCP server policies + acting user; connected remote MCP OAuth connections.
 * [OUTPUT]: Execution-only copies of MCP policies/configs with `Authorization: Bearer` headers injected (never persisted).
 * [POS]: Server-side remote MCP auth header enrichment boundary before executor dispatch/prompt config.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import {
  OFFICIAL_CONNECTOR_MCP_SERVER_ID,
  VIBEMUX_MCP_SERVER_ID,
  VIBEMUX_MCP_TARGET,
  type McpServerPolicy,
} from '@shared/mcp'
import { isRemoteMcpHttpUrl } from '@shared/remote-mcp-oauth'
import type { OpenCodeExecutionConfig } from '@shared/types'
import { defaultRemoteMcpOAuthService, type RemoteMcpOAuthService } from './remote-mcp-oauth-service'

export type RemoteMcpEnrichmentParams = {
  userId?: string
  workspaceId?: string
}

export type RemoteMcpExecutionConfigEnrichment = {
  mcpServers?: McpServerPolicy[]
  opencodeConfig?: OpenCodeExecutionConfig
}

const isEligibleRemoteMcpServer = (server: McpServerPolicy) => {
  if (!server.enabled || server.managedBySystem) {
    return false
  }
  if (server.id === VIBEMUX_MCP_SERVER_ID || server.id === OFFICIAL_CONNECTOR_MCP_SERVER_ID) {
    return false
  }
  if (server.target === VIBEMUX_MCP_TARGET) {
    return false
  }
  if (server.transport === 'stdio' || server.target.startsWith('stdio://')) {
    return false
  }
  return isRemoteMcpHttpUrl(server.target)
}

export const createRemoteMcpOAuthEnricher = (service: RemoteMcpOAuthService) => {
  const enrichServers = async (
    servers: McpServerPolicy[] | undefined,
    params: RemoteMcpEnrichmentParams,
  ): Promise<McpServerPolicy[] | undefined> => {
    if (!servers?.length || !params.userId?.trim()) {
      return servers
    }
    return Promise.all(servers.map(async (server) => {
      if (!isEligibleRemoteMcpServer(server)) {
        return server
      }
      try {
        const resolved = await service.resolveAccessTokenForServer({
          userId: params.userId,
          serverUrl: server.target,
        })
        if (!resolved) {
          return server
        }
        return {
          ...server,
          headers: {
            ...(server.headers ?? {}),
            Authorization: `Bearer ${resolved.accessToken}`,
          },
        }
      } catch {
        // Never log error context that could include token material.
        return server
      }
    }))
  }

  const enrichExecutionConfig = async (
    params: RemoteMcpEnrichmentParams & {
      mcpServers?: McpServerPolicy[]
      opencodeConfig?: OpenCodeExecutionConfig
    },
  ): Promise<RemoteMcpExecutionConfigEnrichment> => {
    const enrichedServers = await enrichServers(params.mcpServers, params)
    const enrichedConfig = params.opencodeConfig?.mcpServers
      ? {
          ...params.opencodeConfig,
          mcpServers: await enrichServers(params.opencodeConfig.mcpServers, params),
        }
      : params.opencodeConfig
    return {
      mcpServers: enrichedServers,
      opencodeConfig: enrichedConfig,
    }
  }

  return { enrichServers, enrichExecutionConfig }
}

const defaultRemoteMcpOAuthEnricher = createRemoteMcpOAuthEnricher(defaultRemoteMcpOAuthService)

export const enrichMcpServersWithRemoteOAuthHeaders = (
  servers: McpServerPolicy[] | undefined,
  params: RemoteMcpEnrichmentParams,
) => defaultRemoteMcpOAuthEnricher.enrichServers(servers, params)

export const enrichMcpExecutionConfigForUser = (
  params: RemoteMcpEnrichmentParams & {
    mcpServers?: McpServerPolicy[]
    opencodeConfig?: OpenCodeExecutionConfig
  },
) => defaultRemoteMcpOAuthEnricher.enrichExecutionConfig(params)


export const shouldEnrichRemoteMcpOAuthForUser = (
  params: RemoteMcpEnrichmentParams & {
    mcpServers?: McpServerPolicy[]
    opencodeConfig?: OpenCodeExecutionConfig
  },
) => Boolean(
  params.userId?.trim()
  && (
    (Array.isArray(params.mcpServers) && params.mcpServers.some((server) => isEligibleRemoteMcpServer(server)))
    || (Array.isArray(params.opencodeConfig?.mcpServers)
      && params.opencodeConfig.mcpServers.some((server) => isEligibleRemoteMcpServer(server)))
  ),
)
