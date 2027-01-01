/**
 * [INPUT]: Remote MCP OAuth connection DTOs and remote tool metadata.
 * [OUTPUT]: Public redaction-safe connection types, URL normalization, and sensitive remote tool classification helpers.
 * [POS]: Shared contract for remote MCP OAuth (DCR + manual client) used by server and web.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export type RemoteMcpAuthMode = 'none' | 'oauth_dcr' | 'oauth_manual'

export type RemoteMcpConnectionStatus = 'pending' | 'connected' | 'error'

/**
 * Public connection status DTO. Never includes tokens, client secrets,
 * encrypted blobs, authorization codes, or PKCE verifiers.
 */
export type RemoteMcpConnectionPublic = {
  connectionId: string
  mcpServerId?: string
  name?: string
  serverUrl: string
  resource?: string
  authorizationServer?: string
  authMode: RemoteMcpAuthMode
  status: RemoteMcpConnectionStatus
  accountLabel?: string
  scope?: string
  expiresAt?: string
  error?: string
  hasClientSecret: boolean
  createdAt: string
  updatedAt: string
}

export type RemoteMcpToolRisk = 'sensitive' | 'normal'

export type RemoteMcpToolSummary = {
  name: string
  description?: string
  risk: RemoteMcpToolRisk
  sensitive: boolean
  confirmationRequired: boolean
  inputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export type RemoteMcpOAuthCachedMetadata = {
  issuer?: string
  authorizationEndpoint?: string
  tokenEndpoint?: string
  registrationEndpoint?: string
  resourceMetadataUrl?: string
  scopesSupported?: string[]
  tokenEndpointAuthMethodsSupported?: string[]
  tokenEndpointAuthMethod?: string
}

export type RemoteMcpDiscoverySummary = {
  serverUrl: string
  resource?: string
  authorizationServer?: string
  authorizationEndpoint?: string
  tokenEndpoint?: string
  registrationEndpoint?: string
  scopesSupported?: string[]
}

export type RemoteMcpStartResult =
  | {
    status: 'authorization_required'
    authModeHint: RemoteMcpAuthMode
    authorizeUrl: string
    state: string
    connectionId: string
    expiresAt: string
    discovery: RemoteMcpDiscoverySummary
  }
  | {
    status: 'needs_manual_client'
    authModeHint: 'oauth_manual'
    needsManualClient: true
    serverUrl: string
    discovery: RemoteMcpDiscoverySummary
    message: string
  }

export type RemoteMcpManualStartResult = {
  status: 'authorization_required'
  authModeHint: 'oauth_manual'
  authorizeUrl: string
  state: string
  connectionId: string
  expiresAt: string
  discovery: RemoteMcpDiscoverySummary
}

export type RemoteMcpConfirmationRequired = {
  status: 'confirmation_required'
  confirmationId: string
  connectionId: string
  toolName: string
  risk: 'sensitive'
  expiresAt: string
  message: string
}

const SENSITIVE_TOOL_TERMS = [
  'send',
  'email',
  'mail',
  'delete',
  'remove',
  'destroy',
  'drop',
  'pay',
  'payment',
  'payments',
  'purchase',
  'buy',
  'checkout',
  'charge',
  'transfer',
  'wire',
  'invoice',
  'refund',
  'billing',
  'order',
  'orders',
  'withdraw',
  'deposit',
] as const

const SENSITIVE_TOOL_PATTERN = new RegExp(`\\b(?:${SENSITIVE_TOOL_TERMS.join('|')})\\b`, 'i')

const normalizeToolTextForMatch = (value: string) => (
  value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
)

/** Conservative classifier: any high-risk action/resource term marks the tool sensitive. */
export const classifyRemoteMcpToolRisk = (
  toolName: string,
  description?: string | null,
): RemoteMcpToolRisk => {
  const normalized = normalizeToolTextForMatch(`${toolName} ${description ?? ''}`)
  return SENSITIVE_TOOL_PATTERN.test(normalized) ? 'sensitive' : 'normal'
}

export const isSensitiveRemoteMcpTool = (
  toolName: string,
  description?: string | null,
): boolean => classifyRemoteMcpToolRisk(toolName, description) === 'sensitive'

/** Normalize a remote MCP endpoint URL for storage/matching; keeps path/query, drops hash/trailing slash. */
export const normalizeRemoteMcpServerUrl = (value: string): string => {
  const trimmed = value.trim()
  if (!trimmed) {
    return ''
  }

  try {
    const parsed = new URL(trimmed)
    parsed.hash = ''
    const formatted = parsed.toString()
    return formatted.endsWith('/') ? formatted.slice(0, -1) : formatted
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

export const isRemoteMcpHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}
