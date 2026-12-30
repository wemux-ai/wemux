// [INPUT]: Desktop overlay bridge availability and the stored auth token.
// [OUTPUT]: Whether the overlay may call authenticated /api/agents.
// [POS]: Guards public pages from unauthenticated overlay catalog fetches.
// [PROTOCOL]: Update this header when responsibilities change, then check AGENTS.md.

import { getDesktopOverlayBridge } from './native-client'

export function shouldFetchDesktopOverlayAgents(options?: {
  hasOverlayBridge?: boolean
  authToken?: string | null
}) {
  const hasOverlayBridge = options?.hasOverlayBridge ?? Boolean(getDesktopOverlayBridge())
  if (!hasOverlayBridge) {
    return false
  }

  if (options && 'authToken' in options) {
    return Boolean(options.authToken)
  }

  if (typeof window === 'undefined') {
    return false
  }

  try {
    return Boolean(window.localStorage.getItem('auth_token'))
  } catch {
    return false
  }
}
