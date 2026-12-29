// [INPUT]: Whether the collapsed desktop rail is rendered inside the native Mac shell.
// [OUTPUT]: Shared compact-rail metrics and Tailwind class tokens (Mac: 52px rail, 36px targets, 40px rhythm; web desktop keeps 64px/40px).
// [POS]: Pure layout tokens consumed by AppSidebar and AppSidebarRail.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type SidebarRailLayout = {
  widthPx: number
  targetPx: number
  gapPx: number
  rhythmPx: number
  asideClassName: string
  panelClassName: string
  targetSizeClassName: string
  topGroupClassName: string
  scrollListClassName: string
  footerClassName: string
  iconSize: number
}

export const getSidebarRailLayout = (isMacNative: boolean): SidebarRailLayout => {
  if (isMacNative) {
    return {
      widthPx: 52,
      targetPx: 36,
      gapPx: 4,
      rhythmPx: 40,
      asideClassName: 'w-[52px] min-w-[52px] max-w-[52px]',
      panelClassName: 'px-2 pb-2',
      targetSizeClassName: 'h-9 w-9',
      topGroupClassName: 'gap-1 pt-1',
      scrollListClassName: 'gap-1 pb-3 pt-2',
      footerClassName: 'gap-1',
      iconSize: 17,
    }
  }

  return {
    widthPx: 64,
    targetPx: 40,
    gapPx: 8,
    rhythmPx: 48,
    asideClassName: 'w-16 min-w-16 max-w-16',
    panelClassName: 'px-2 py-3',
    targetSizeClassName: 'h-10 w-10',
    topGroupClassName: 'gap-2',
    scrollListClassName: 'gap-2 py-3',
    footerClassName: 'gap-1',
    iconSize: 16,
  }
}
