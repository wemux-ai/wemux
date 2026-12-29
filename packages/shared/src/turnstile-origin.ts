// [INPUT]: Browser or request origin strings from web, desktop, and the control plane.
// [OUTPUT]: Whether Cloudflare Turnstile can run on that origin, and whether the server should enforce it.
// [POS]: Shared Turnstile origin policy. Custom schemes such as wemux-app:// have no FQDN hostname, so widgets cannot load there.
// [PROTOCOL]: Update this header when the origin policy changes, then check packages/shared/AGENTS.md.

export const ELECTRON_APP_ORIGIN = 'wemux-app://local'

const HTTP_PROTOCOLS = new Set(['http:', 'https:'])

const parseOriginUrl = (origin?: string | null) => {
  const value = origin?.trim() ?? ''
  if (!value) {
    return null
  }

  try {
    return new URL(value)
  } catch {
    return null
  }
}

const canonicalizeOrigin = (value?: string | null) => {
  const url = parseOriginUrl(value)
  if (!url) {
    return ''
  }

  if (HTTP_PROTOCOLS.has(url.protocol)) {
    return url.hostname ? url.origin : ''
  }

  return url.host ? `${url.protocol}//${url.host.toLowerCase()}` : ''
}

/** Turnstile hostname management only accepts http(s) pages with a real host. */
export const isTurnstileSupportedOrigin = (origin?: string | null) => {
  const url = parseOriginUrl(origin)
  if (!url || !HTTP_PROTOCOLS.has(url.protocol)) {
    return false
  }

  return Boolean(url.hostname)
}

export const isTurnstileUnsupportedOrigin = (origin?: string | null) => {
  const value = origin?.trim() ?? ''
  if (!value) {
    return false
  }

  return !isTurnstileSupportedOrigin(value)
}

/**
 * Enforce Turnstile only when it is configured and the caller is a supported
 * http(s) origin. Missing origin fails closed so a web client cannot skip the
 * check by omitting Origin. Custom-protocol desktop origins skip enforcement
 * because the widget cannot load there.
 */
export const shouldEnforceTurnstileForClientOrigin = (params: {
  turnstileEnabled: boolean
  origin?: string | null
}) => {
  if (!params.turnstileEnabled) {
    return false
  }

  const origin = params.origin?.trim() ?? ''
  if (!origin) {
    return true
  }

  return isTurnstileSupportedOrigin(origin)
}

export const resolveTurnstileClientOrigin = (params: {
  origin?: string | null
  referer?: string | null
}) => {
  const origin = canonicalizeOrigin(params.origin)
  if (origin) {
    return origin
  }

  return canonicalizeOrigin(params.referer)
}
