// [INPUT]: Bot turn interruption and worker-node connectivity outcomes.
// [OUTPUT]: Shared structured diagnostic event contract for bot interruptions and node offline reasons.
// [POS]: Cross-layer contract for backend diagnostics, API listings, and web/desktop consumers.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const BOT_RUNTIME_EVENT_KINDS = ['interruption', 'node_offline'] as const
export type BotRuntimeEventKind = typeof BOT_RUNTIME_EVENT_KINDS[number]

export const BOT_INTERRUPTION_REASONS = [
  'user_cancel',
  'timeout',
  'model_error',
  'network_disconnect',
  'worker_offline',
  'heartbeat_timeout',
  'control_plane_abort',
  'unknown',
] as const
export type BotInterruptionReason = typeof BOT_INTERRUPTION_REASONS[number]

export const BOT_RUNTIME_EVENT_SURFACES = [
  'main_chat',
  'channel',
  'workspace_chat',
  'agent_event',
  'control_plane',
  'worker',
] as const
export type BotRuntimeEventSurface = typeof BOT_RUNTIME_EVENT_SURFACES[number]

export interface BotRuntimeEventRecord {
  id: string
  occurredAt: string
  kind: BotRuntimeEventKind
  reason: BotInterruptionReason
  surface: BotRuntimeEventSurface
  sessionId?: string
  botId?: string
  nodeId?: string
  executorName?: string
  requestId?: string
  taskId?: string
  workspaceId?: string
  ownerUserId?: string
  errorCode?: string
  /** Redacted, bounded diagnostic summary. Never contains message bodies, prompts, secrets, or credentials. */
  summary: string
  metadata?: Record<string, unknown>
  createdAt: string
}

export interface BotRuntimeEventInput {
  occurredAt?: string
  kind: BotRuntimeEventKind
  reason: BotInterruptionReason
  surface: BotRuntimeEventSurface
  sessionId?: string | null
  botId?: string | null
  nodeId?: string | null
  executorName?: string | null
  requestId?: string | null
  taskId?: string | null
  workspaceId?: string | null
  ownerUserId?: string | null
  errorCode?: string | null
  summary: string
  metadata?: Record<string, unknown>
}

export interface BotRuntimeEventCursor {
  occurredAt: string
  id: string
}

export const isBotRuntimeEventKind = (value: unknown): value is BotRuntimeEventKind => (
  typeof value === 'string' && (BOT_RUNTIME_EVENT_KINDS as readonly string[]).includes(value)
)

export const isBotInterruptionReason = (value: unknown): value is BotInterruptionReason => (
  typeof value === 'string' && (BOT_INTERRUPTION_REASONS as readonly string[]).includes(value)
)

export const isBotRuntimeEventSurface = (value: unknown): value is BotRuntimeEventSurface => (
  typeof value === 'string' && (BOT_RUNTIME_EVENT_SURFACES as readonly string[]).includes(value)
)

export const MAX_BOT_RUNTIME_EVENT_SUMMARY_LENGTH = 280

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[baprs]|AIza)[-_A-Za-z0-9]{8,}\b/g, '[REDACTED]'],
  [/((?:^|[\s_(])(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|authorization|private[_-]?key|cookie)\b\s*[:=]\s*)([^\s,;'"&]+)/gi, '$1[REDACTED]'],
  [/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@'],
  [/([?&](?:token|key|api_key|apikey|secret|password|auth|access_token|refresh_token|sig)=)[^&\s]+/gi, '$1[REDACTED]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
]

/**
 * Redact common credential shapes and bound length. Summary callers must also avoid passing
 * conversation bodies/prompts in the first place; this is defense in depth for provider errors.
 */
export const redactBotDiagnosticText = (raw: unknown, maxLength = MAX_BOT_RUNTIME_EVENT_SUMMARY_LENGTH) => {
  let text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement)
  }
  const limit = Math.max(16, Math.floor(maxLength))
  if (text.length > limit) {
    text = `${text.slice(0, limit - 1).trimEnd()}…`
  }
  return text
}

const SENSITIVE_METADATA_KEY = /(?:token|secret|password|passwd|authorization|cookie|api[_-]?key|apikey|prompt|message|content|body|args|raw|credential|private[_-]?key)/i

const sanitizeMetadataValue = (value: unknown, depth: number): unknown => {
  if (depth > 3) {
    return undefined
  }
  if (typeof value === 'string') {
    return redactBotDiagnosticText(value, 160)
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (value === null) {
    return undefined
  }
  if (typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 10)
      .map((item) => sanitizeMetadataValue(item, depth + 1))
      .filter((item) => item !== undefined)
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 20)) {
      if (!key.trim() || SENSITIVE_METADATA_KEY.test(key)) {
        continue
      }
      const sanitized = sanitizeMetadataValue(entry, depth + 1)
      if (sanitized !== undefined) {
        output[key] = sanitized
      }
    }
    return Object.keys(output).length > 0 ? output : undefined
  }
  return undefined
}

export const sanitizeBotRuntimeEventMetadata = (metadata?: Record<string, unknown>) => {
  if (!metadata) {
    return undefined
  }
  return sanitizeMetadataValue(metadata, 0) as Record<string, unknown> | undefined
}
