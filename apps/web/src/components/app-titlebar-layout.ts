// [INPUT]: Native Mac vs web/Windows desktop shell flags and collapsed rail width.
// [OUTPUT]: Fixed compact titlebar geometry (34px row, 26px controls, 72px traffic-light inset) shared by the toggle, history nav, collapsed header padding and expanded header chrome offset.
// [POS]: Shared layout constants so the toggle stays at one window coordinate in every sidebar state.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const TITLEBAR_HEIGHT_PX = 34
export const MAC_TRAFFIC_LIGHT_INSET_PX = 72
export const TITLEBAR_TOGGLE_SIZE_PX = 26
export const TITLEBAR_CONTROL_GAP_PX = 4
export const WEB_TITLEBAR_TOGGLE_LEFT_PX = 8
export const HISTORY_BUTTON_SIZE_PX = 26
export const HISTORY_BUTTON_GAP_PX = 2
export const HISTORY_NAV_WIDTH_PX = HISTORY_BUTTON_SIZE_PX * 2 + HISTORY_BUTTON_GAP_PX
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
