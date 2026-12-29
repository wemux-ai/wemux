// [INPUT]: Native Mac vs web/Windows desktop shell flags and collapsed rail width.
// [OUTPUT]: Fixed titlebar geometry for the sidebar toggle, traffic-light inset, and collapsed header padding.
// [POS]: Shared layout constants so the toggle stays at one window coordinate in every sidebar state.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const TITLEBAR_HEIGHT_PX = 40
export const MAC_TRAFFIC_LIGHT_INSET_PX = 76
export const TITLEBAR_TOGGLE_SIZE_PX = 28
export const TITLEBAR_CONTROL_GAP_PX = 4
export const WEB_TITLEBAR_TOGGLE_LEFT_PX = 8
export const HISTORY_NAV_WIDTH_PX = 58
export const SIDEBAR_TOGGLE_MOTION_MS = 200
export const SIDEBAR_TOGGLE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export function getTitlebarToggleLeftPx(isMacNative: boolean) {
  return isMacNative ? MAC_TRAFFIC_LIGHT_INSET_PX : WEB_TITLEBAR_TOGGLE_LEFT_PX
}

export function getTitlebarChromeRightPx(isMacNative: boolean) {
  const toggleRight = getTitlebarToggleLeftPx(isMacNative) + TITLEBAR_TOGGLE_SIZE_PX
  if (!isMacNative) {
    return toggleRight + TITLEBAR_CONTROL_GAP_PX
  }
  return toggleRight + TITLEBAR_CONTROL_GAP_PX + HISTORY_NAV_WIDTH_PX
}

export function getCollapsedTitlebarHeaderPaddingLeftPx(isMacNative: boolean, railWidthPx: number) {
  return Math.max(8, getTitlebarChromeRightPx(isMacNative) - railWidthPx)
}

export function getExpandedSidebarHeaderPaddingLeftPx(isMacNative: boolean) {
  if (isMacNative) {
    return MAC_TRAFFIC_LIGHT_INSET_PX
  }
  return getTitlebarChromeRightPx(false)
}
