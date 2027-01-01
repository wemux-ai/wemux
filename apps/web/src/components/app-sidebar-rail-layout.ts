// [INPUT]: Whether the collapsed desktop rail is rendered inside the native Mac shell.
// [OUTPUT]: Shared compact-rail metrics and Tailwind class tokens (Mac: 44px rail, 32px targets, 34px rhythm, 18px icons at 1.75 stroke; web desktop keeps a slightly roomier 56px/36px).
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
  clusterClassName: string
  scrollListClassName: string
  footerClassName: string
  iconSize: number
  iconStrokeWidth: number
  iconClassName: string
  /** Bot identity glyph has more built-in padding in its 24px viewBox, so it gets +2px for optical parity. */
  botIconSize: number
  botIconClassName: string
}

export const getSidebarRailLayout = (isMacNative: boolean): SidebarRailLayout => {
  if (isMacNative) {
    return {
      widthPx: 44,
      targetPx: 32,
      gapPx: 2,
      rhythmPx: 34,
      asideClassName: 'w-11 min-w-11 max-w-11',
      // The 34px drag strip above replaces top padding so the first target starts
      // on the same line as the main content frame, right below the window controls.
      panelClassName: 'pb-2',
      targetSizeClassName: 'h-8 w-8',
      clusterClassName: 'gap-0.5',
      scrollListClassName: 'gap-0.5 pb-2 pt-2',
      footerClassName: 'gap-0.5',
      iconSize: 18,
      iconStrokeWidth: 1.75,
      iconClassName: 'size-[18px]',
      botIconSize: 20,
      botIconClassName: 'size-5',
    }
  }

  return {
    widthPx: 56,
    targetPx: 36,
    gapPx: 4,
    rhythmPx: 40,
    asideClassName: 'w-14 min-w-14 max-w-14',
    panelClassName: 'pb-2 pt-2',
    targetSizeClassName: 'h-9 w-9',
    clusterClassName: 'gap-1',
    scrollListClassName: 'gap-1 pb-2 pt-2.5',
    footerClassName: 'gap-1',
    iconSize: 18,
    iconStrokeWidth: 1.75,
    iconClassName: 'size-[18px]',
    botIconSize: 20,
    botIconClassName: 'size-5',
  }
}
