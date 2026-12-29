// [INPUT]: Local worker HTTP method, socket remote address/local port, and Host/Origin/Referer/Sec-Fetch/Content-Type/Accept headers.
// [OUTPUT]: Fail-closed local worker write authorization and loopback-only action-event subscriber decisions that block cross-origin, simple-form, DNS-rebinding, browser-origin, and non-loopback callers (browser filtering is not local-process authentication).
// [POS]: Centralized trust boundary for state-changing local worker HTTP endpoints, host API writes, and the read-only overlay SSE stream.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type http from 'node:http'

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1'])
const ALLOWED_FETCH_SITES = new Set(['same-origin', 'none'])
const ALLOWED_FETCH_MODES = new Set(['cors', 'same-origin'])

export type LocalWorkerWriteDenyCode =
  | 'non_loopback_remote'
  | 'invalid_host'
  | 'forbidden_origin'
  | 'forbidden_referer'
  | 'cross_site_request'
  | 'forbidden_fetch_mode'
  | 'unsupported_content_type'

export type LocalWorkerWriteAuthorizationDecision =
  | { allowed: true; reason: 'safe_method' | 'same_origin_console' | 'trusted_local_no_origin' }
  | { allowed: false; statusCode: 403; code: LocalWorkerWriteDenyCode; message: string }

export type LocalWorkerWriteAuthorizationInput = {
  method?: string
  remoteAddress?: string
  localPort?: number
  headers: http.IncomingHttpHeaders | Record<string, string | string[] | undefined>
}

export type LoopbackRequestHost = {
  hostname: string
  port: number
  origin: string
}

type HeaderValue =
  | { present: false; valid: true; value: '' }
  | { present: true; valid: boolean; value: string }

const normalizeHostname = (hostname: string) => hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')

const getSingleHeader = (
  headers: LocalWorkerWriteAuthorizationInput['headers'],
  name: string,
): HeaderValue => {
  const record = headers as Record<string, string | string[] | undefined>
  const matchingKeys = Object.keys(record).filter((key) => key.toLowerCase() === name)
  if (matchingKeys.length === 0) {
    return { present: false, valid: true, value: '' }
  }
  if (matchingKeys.length > 1) {
    return { present: true, valid: false, value: '' }
  }
  const raw = record[matchingKeys[0]]
  if (raw === undefined) {
    return { present: false, valid: true, value: '' }
  }
  if (Array.isArray(raw)) {
    if (raw.length !== 1) {
      return { present: true, valid: false, value: '' }
    }
    return { present: true, valid: true, value: raw[0] ?? '' }
  }
  if (typeof raw !== 'string') {
    return { present: true, valid: false, value: '' }
  }
  return { present: true, valid: true, value: raw }
}

const deny = (code: LocalWorkerWriteDenyCode, message: string): LocalWorkerWriteAuthorizationDecision => ({
  allowed: false,
  statusCode: 403,
  code,
  message,
})

export const isStateChangingLocalApiMethod = (method?: string) => (
  STATE_CHANGING_METHODS.has((method ?? '').trim().toUpperCase())
)

export const isLoopbackLocalRequest = (remoteAddress?: string) => (
  LOOPBACK_ADDRESSES.has((remoteAddress ?? '').trim().toLowerCase())
)

const formatHostForOrigin = (hostname: string) => (hostname === '::1' ? '[::1]' : hostname)

export const parseLoopbackRequestHost = (
  hostHeader: string | undefined,
  localPort?: number,
): LoopbackRequestHost | null => {
  const trimmed = hostHeader?.trim() ?? ''
  if (!trimmed || /[\s/@?#\\,]/.test(trimmed)) {
    return null
  }

  let hostname = ''
  let portText = ''

  if (trimmed.startsWith('[')) {
    const closingIndex = trimmed.indexOf(']')
    if (closingIndex < 0) {
      return null
    }
    hostname = trimmed.slice(1, closingIndex).trim().toLowerCase()
    const rest = trimmed.slice(closingIndex + 1)
    if (rest) {
      if (!rest.startsWith(':')) {
        return null
      }
      portText = rest.slice(1)
      if (!portText) {
        return null
      }
    }
  } else {
    const firstColon = trimmed.indexOf(':')
    const lastColon = trimmed.lastIndexOf(':')
    if (firstColon !== lastColon) {
      return null
    }
    if (firstColon >= 0) {
      hostname = trimmed.slice(0, firstColon).trim().toLowerCase()
      portText = trimmed.slice(firstColon + 1)
      if (!portText) {
        return null
      }
    } else {
      hostname = trimmed.toLowerCase()
    }
  }

  if (!LOOPBACK_HOSTNAMES.has(hostname)) {
    return null
  }

  let port = 80
  if (portText) {
    if (!/^\d{1,5}$/.test(portText)) {
      return null
    }
    port = Number(portText)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return null
    }
  }

  if (typeof localPort === 'number' && Number.isInteger(localPort) && localPort > 0 && port !== localPort) {
    return null
  }

  const origin = `http://${formatHostForOrigin(hostname)}${port === 80 ? '' : `:${port}`}`
  return { hostname, port, origin }
}

const parseExplicitHttpOrigin = (rawOrigin: string): string | null => {
  const trimmed = rawOrigin.trim()
  if (!trimmed || trimmed === 'null') {
    return null
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:') {
      return null
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
      return null
    }
    if (!LOOPBACK_HOSTNAMES.has(normalizeHostname(parsed.hostname))) {
      return null
    }
    if (trimmed !== parsed.origin) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

const parseHttpRefererOrigin = (rawReferer: string): string | null => {
  const trimmed = rawReferer.trim()
  if (!trimmed) {
    return null
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' || parsed.username || parsed.password) {
      return null
    }
    if (!LOOPBACK_HOSTNAMES.has(normalizeHostname(parsed.hostname))) {
      return null
    }
    return parsed.origin
  } catch {
    return null
  }
}

const isAllowedWriteContentType = (value: string) => {
  const mediaType = value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!mediaType) {
    return true
  }
  return mediaType === 'application/json' || mediaType.endsWith('+json')
}

export const authorizeLocalWorkerWriteRequest = (
  input: LocalWorkerWriteAuthorizationInput,
): LocalWorkerWriteAuthorizationDecision => {
  const method = input.method?.trim().toUpperCase() ?? ''
  if (!isStateChangingLocalApiMethod(method)) {
    return { allowed: true, reason: 'safe_method' }
  }

  if (!isLoopbackLocalRequest(input.remoteAddress)) {
    return deny('non_loopback_remote', 'Local worker API writes require a loopback connection.')
  }

  const host = getSingleHeader(input.headers, 'host')
  const parsedHost = host.present && host.valid
    ? parseLoopbackRequestHost(host.value, input.localPort)
    : null
  if (!parsedHost) {
    return deny('invalid_host', 'Local worker API writes require a loopback Host header matching the local console port.')
  }

  const origin = getSingleHeader(input.headers, 'origin')
  const referer = getSingleHeader(input.headers, 'referer')
  const fetchSite = getSingleHeader(input.headers, 'sec-fetch-site')
  const fetchMode = getSingleHeader(input.headers, 'sec-fetch-mode')
  const contentType = getSingleHeader(input.headers, 'content-type')

  if (!origin.valid) {
    return deny('forbidden_origin', 'Cross-origin writes to the local worker API are not allowed.')
  }
  if (origin.present) {
    const originValue = parseExplicitHttpOrigin(origin.value)
    if (!originValue || originValue !== parsedHost.origin) {
      return deny('forbidden_origin', 'Cross-origin writes to the local worker API are not allowed.')
    }
  }

  if (!referer.valid) {
    return deny('forbidden_referer', 'Cross-origin writes to the local worker API are not allowed.')
  }
  if (referer.present) {
    const refererOrigin = parseHttpRefererOrigin(referer.value)
    if (!refererOrigin || refererOrigin !== parsedHost.origin) {
      return deny('forbidden_referer', 'Cross-origin writes to the local worker API are not allowed.')
    }
  }

  if (!fetchSite.valid) {
    return deny('cross_site_request', 'Cross-site writes to the local worker API are not allowed.')
  }
  if (fetchSite.present && !ALLOWED_FETCH_SITES.has(fetchSite.value.trim().toLowerCase())) {
    return deny('cross_site_request', 'Cross-site writes to the local worker API are not allowed.')
  }

  if (!fetchMode.valid) {
    return deny('forbidden_fetch_mode', 'Local worker API writes must use a same-origin CORS request.')
  }
  if (fetchMode.present && !ALLOWED_FETCH_MODES.has(fetchMode.value.trim().toLowerCase())) {
    return deny('forbidden_fetch_mode', 'Local worker API writes must use a same-origin CORS request.')
  }

  if (!contentType.valid) {
    return deny('unsupported_content_type', 'Local worker API writes require a JSON request Content-Type.')
  }
  if (contentType.present && !isAllowedWriteContentType(contentType.value)) {
    return deny('unsupported_content_type', 'Local worker API writes require a JSON request Content-Type.')
  }

  if (origin.present) {
    return { allowed: true, reason: 'same_origin_console' }
  }
  return { allowed: true, reason: 'trusted_local_no_origin' }
}

export type LocalActionEventSubscriptionDenyCode =
  | 'method_not_allowed'
  | 'non_loopback_remote'
  | 'invalid_host'
  | 'forbidden_origin'
  | 'forbidden_referer'
  | 'forbidden_fetch_metadata'
  | 'unsupported_accept'

export type LocalActionEventSubscriptionAuthorization =
  | { allowed: true; reason: 'loopback_action_subscriber' }
  | { allowed: false; statusCode: 403 | 405 | 406; code: LocalActionEventSubscriptionDenyCode; message: string }

const BROWSER_FETCH_METADATA_HEADERS = [
  'sec-fetch-site',
  'sec-fetch-dest',
  'sec-fetch-user',
] as const

const acceptEventStream = (headers: LocalWorkerWriteAuthorizationInput['headers']) => {
  const accept = getSingleHeader(headers, 'accept')
  if (!accept.present || !accept.valid) {
    return false
  }
  return accept.value
    .split(',')
    .map((entry) => entry.split(';', 1)[0]?.trim().toLowerCase())
    .includes('text/event-stream')
}

/**
 * Loopback-only subscriber gate for the read-only overlay action-event SSE stream.
 * The desktop main-process bridge (Node fetch) opens literal
 * `http://127.0.0.1:<port>/api/host/action-events` with `Accept: text/event-stream`,
 * `Sec-Fetch-Mode: cors` and no origin/browser metadata. Browsers attach `Origin` (plus
 * `Sec-Fetch-Site`/`Dest`), including DNS-rebound pages that hit loopback with a foreign `Host`;
 * those fail closed before any SSE headers or events are written.
 *
 * This filters browsers and rebound hosts only. It does not authenticate other same-user local
 * processes (no shared secret in the unchanged desktop bridge); event minimization is the boundary.
 */
export const authorizeLocalActionEventSubscription = (
  input: LocalWorkerWriteAuthorizationInput,
): LocalActionEventSubscriptionAuthorization => {
  if ((input.method ?? '').trim().toUpperCase() !== 'GET') {
    return {
      allowed: false,
      statusCode: 405,
      code: 'method_not_allowed',
      message: 'Local action event stream is read-only.',
    }
  }
  if (!isLoopbackLocalRequest(input.remoteAddress)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'non_loopback_remote',
      message: 'Local action event stream requires a loopback connection.',
    }
  }

  const host = getSingleHeader(input.headers, 'host')
  const parsedHost = host.present && host.valid
    ? parseLoopbackRequestHost(host.value, input.localPort)
    : null
  if (!parsedHost) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'invalid_host',
      message: 'Local action event stream requires a loopback Host matching the local port.',
    }
  }

  if (getSingleHeader(input.headers, 'origin').present) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'forbidden_origin',
      message: 'Browser-origin requests cannot subscribe to local action events.',
    }
  }
  if (getSingleHeader(input.headers, 'referer').present) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'forbidden_referer',
      message: 'Browser-origin requests cannot subscribe to local action events.',
    }
  }
  for (const header of BROWSER_FETCH_METADATA_HEADERS) {
    if (getSingleHeader(input.headers, header).present) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'forbidden_fetch_metadata',
        message: 'Browser fetch metadata is not accepted on local action events.',
      }
    }
  }
  const fetchMode = getSingleHeader(input.headers, 'sec-fetch-mode')
  if (fetchMode.present && (!fetchMode.valid || fetchMode.value.trim().toLowerCase() !== 'cors')) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'forbidden_fetch_metadata',
      message: 'Browser fetch metadata is not accepted on local action events.',
    }
  }

  if (!acceptEventStream(input.headers)) {
    return {
      allowed: false,
      statusCode: 406,
      code: 'unsupported_accept',
      message: 'Local action event stream requires Accept: text/event-stream.',
    }
  }

  return { allowed: true, reason: 'loopback_action_subscriber' }
}
