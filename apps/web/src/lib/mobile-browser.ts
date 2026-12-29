// [INPUT]: Browser navigator user agent / User-Agent Client Hints hints and React Native WebView shell detection.
// [OUTPUT]: Pure detection for ordinary mobile browsers (phones/tablets) and a combined mobile web client guard.
// [POS]: Web-side device-class detection used to skip computer-local worker probes on mobile browsers and WebView shells.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { isReactNativeMobileClient } from './native-client'

const MOBILE_BROWSER_UA_PATTERN = /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile|Windows Phone/i
const APPLE_DESKTOP_UA_PATTERN = /Macintosh/i

export interface MobileBrowserProbe {
  userAgent?: string | null
  userAgentDataMobile?: boolean
  maxTouchPoints?: number
}

/**
 * Phones/tablets only. Desktop browsers (including narrow windows or touch laptops)
 * stay enabled for local worker probing; iPadOS desktop-mode Safari reports a
 * Macintosh UA with multi-touch, so it is treated as a tablet.
 */
export const isMobileBrowserProbe = (probe: MobileBrowserProbe = {}): boolean => {
  if (probe.userAgentDataMobile === true) {
    return true
  }
  const userAgent = probe.userAgent?.trim() ?? ''
  if (!userAgent) {
    return false
  }
  if (MOBILE_BROWSER_UA_PATTERN.test(userAgent)) {
    return true
  }
  return APPLE_DESKTOP_UA_PATTERN.test(userAgent) && (probe.maxTouchPoints ?? 0) > 1
}

export const isMobileBrowserClient = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false
  }
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  return isMobileBrowserProbe({
    userAgent: nav.userAgent,
    userAgentDataMobile: nav.userAgentData?.mobile,
    maxTouchPoints: nav.maxTouchPoints,
  })
}

/** Any mobile web renderer: React Native WebView shell or an ordinary mobile/tablet browser. */
export const isMobileWebClient = (): boolean => isReactNativeMobileClient() || isMobileBrowserClient()
