// [INPUT]: Mobile push event identifiers (session/computer/approval/node ids) only — never message bodies, prompts, args or secrets.
// [OUTPUT]: Sanitized mobile push payload contract, fixed non-sensitive copy templates, and validated internal deep-link routes.
// [POS]: Cross-layer contract shared by server push dispatcher, mobile shell notification click handling, and tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { redactBotDiagnosticText } from './bot-runtime-diagnostics'

export const MOBILE_PUSH_PLATFORMS = ['ios', 'android'] as const
export type MobilePushPlatform = typeof MOBILE_PUSH_PLATFORMS[number]

export const MOBILE_PUSH_EVENT_TYPES = ['bot.completed', 'approval.pending', 'node.offline'] as const
export type MobilePushEventType = typeof MOBILE_PUSH_EVENT_TYPES[number]

export const MOBILE_PUSH_TITLE_MAX_LENGTH = 80
export const MOBILE_PUSH_BODY_MAX_LENGTH = 160
export const MOBILE_PUSH_ROUTE_MAX_LENGTH = 512
export const MOBILE_PUSH_ID_MAX_LENGTH = 160

/**
 * Payload delivered to APNs / FCM. Only opaque identifiers (route) and fixed event metadata are allowed.
 * User-facing title/body are fixed non-sensitive templates from `MOBILE_PUSH_COPY`.
 */
export interface MobilePushNotificationPayload {
  eventType: MobilePushEventType
  title: string
  body: string
  /** Internal web route path, e.g. `/chat?sessionId=...`, `/computers/<id>`, `/execution?nodeId=<id>`. */
  route: string
  /** Dedupe key; never contains user content. */
  idempotencyKey: string
  /** Provider collapse identifier (<=64 bytes). */
  collapseId: string
}

export type MobilePushEventInput =
  | {
      eventType: 'bot.completed'
      userId: string
      sessionId?: string | null
      /** Per-turn unique id used for dedupe; defaults to the session id. */
      eventId?: string | null
    }
  | {
      eventType: 'approval.pending'
      userId: string
      target?: 'computer'
      computerId: string
      approvalId: string
    }
  | {
      eventType: 'approval.pending'
      userId: string
      target: 'drive'
      confirmationId: string
    }
  | {
      eventType: 'node.offline'
      userId: string
      nodeId: string
    }

export const MOBILE_PUSH_COPY: Record<MobilePushEventType, { title: string; body: string }> = {
  'bot.completed': {
    title: 'Bot 已完成',
    body: 'Bot 回复已完成，点按查看。',
  },
  'approval.pending': {
    title: '有待确认的操作',
    body: 'Bot 请求执行一项需要你确认的操作，点按查看并处理。',
  },
  'node.offline': {
    title: '节点已离线',
    body: '有执行节点失去连接，点按查看节点状态。',
  },
}

const MOBILE_PUSH_ROUTE_PREFIXES = [
  '/chat',
  '/computers',
  '/execution',
  '/workspace',
  '/workspaces',
  '/dashboard',
  '/inbox',
  '/drive',
] as const

const MOBILE_PUSH_SAFE_PATH = /^\/(?:chat|computers|execution|workspaces|workspace|dashboard|inbox|drive)(?:\/[A-Za-z0-9._~%-]+)*$/
const MOBILE_PUSH_SAFE_QUERY = /^\?[A-Za-z0-9._~%&=+-]*$/

/** Strip control characters, redact credential-like shapes, and bound length. Never pass conversation content here. */
export const sanitizeMobilePushText = (
  raw: unknown,
  maxLength: number,
): string => {
  const withoutControl = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')
  const sanitized = redactBotDiagnosticText(withoutControl, maxLength)
  return sanitized.slice(0, Math.max(1, Math.floor(maxLength)))
}

const normalizeId = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\u0000-\u001f\u007f\s/]/.test(trimmed)) return ''
  return trimmed.slice(0, MOBILE_PUSH_ID_MAX_LENGTH)
}

/** Validate an internal route so a notification can never open an external URL or arbitrary path. */
export const normalizeMobilePushRoute = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null
  const route = raw.trim()
  if (!route || route.length > MOBILE_PUSH_ROUTE_MAX_LENGTH) return null
  if (!route.startsWith('/') || route.startsWith('//') || route.includes('\\') || route.includes('#')) return null
  if (/[\u0000-\u001f\u007f\s]/.test(route)) return null
  const queryIndex = route.indexOf('?')
  const path = queryIndex >= 0 ? route.slice(0, queryIndex) : route
  const query = queryIndex >= 0 ? route.slice(queryIndex) : ''
  if (!MOBILE_PUSH_SAFE_PATH.test(path)) return null
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  if (!MOBILE_PUSH_ROUTE_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return null
  if (query && !MOBILE_PUSH_SAFE_QUERY.test(query)) return null
  return `${path}${query}`
}

export const buildChatRoute = (sessionId?: string | null): string => {
  const safeSessionId = normalizeId(sessionId)
  return safeSessionId ? `/chat?sessionId=${encodeURIComponent(safeSessionId)}` : '/chat'
}

export const buildApprovalRoute = (computerId: string, approvalId: string): string => {
  const safeComputerId = normalizeId(computerId)
  const safeApprovalId = normalizeId(approvalId)
  if (!safeComputerId) return '/computers'
  const base = `/computers/${encodeURIComponent(safeComputerId)}`
  return safeApprovalId ? `${base}?approvalId=${encodeURIComponent(safeApprovalId)}` : base
}

export const buildNodeRoute = (nodeId: string): string => {
  const safeNodeId = normalizeId(nodeId)
  return safeNodeId ? `/execution?nodeId=${encodeURIComponent(safeNodeId)}` : '/execution'
}

/** Convert a validated internal route into a wemux:// deep link understood by the mobile shell. */
export const toMobilePushDeepLink = (route: string): string | null => {
  const normalized = normalizeMobilePushRoute(route)
  return normalized ? `wemux://${normalized}` : null
}

/** Extract and validate a deep-link route from a notification data payload. */
export const parseMobilePushNotificationRoute = (data: unknown): string | null => {
  if (!data || typeof data !== 'object') return null
  const route = (data as Record<string, unknown>).route
  return normalizeMobilePushRoute(route)
}

const buildTargetDedupeId = (input: MobilePushEventInput): string => {
  if (input.eventType === 'bot.completed') {
    return normalizeId(input.eventId) || normalizeId(input.sessionId) || 'default'
  }
  if (input.eventType === 'approval.pending') {
    return input.target === 'drive'
      ? normalizeId(input.confirmationId) || 'default'
      : normalizeId(input.approvalId) || normalizeId(input.computerId) || 'default'
  }
  return normalizeId(input.nodeId) || 'default'
}

/**
 * Build a notification strictly from identifiers and fixed templates.
 * There is intentionally no parameter for reply text, prompts, tool args, device tokens, or error details.
 */
export const buildMobilePushNotification = (input: MobilePushEventInput): MobilePushNotificationPayload => {
  const eventType = input.eventType
  const copy = MOBILE_PUSH_COPY[eventType]
  const route = eventType === 'bot.completed'
    ? buildChatRoute(input.sessionId)
    : eventType === 'approval.pending'
      ? input.target === 'drive'
        ? '/drive?approvals=1'
        : buildApprovalRoute(input.computerId, input.approvalId)
      : buildNodeRoute(input.nodeId)
  const safeRoute = normalizeMobilePushRoute(route) ?? '/chat'
  const dedupeId = buildTargetDedupeId(input)
  return {
    eventType,
    title: sanitizeMobilePushText(copy.title, MOBILE_PUSH_TITLE_MAX_LENGTH),
    body: sanitizeMobilePushText(copy.body, MOBILE_PUSH_BODY_MAX_LENGTH),
    route: safeRoute,
    idempotencyKey: `mobile-push:${eventType}:${dedupeId}`.slice(0, 200),
    collapseId: `wemux.${eventType}`.slice(0, 64),
  }
}
