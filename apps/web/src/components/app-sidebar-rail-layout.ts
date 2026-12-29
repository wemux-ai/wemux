// [INPUT]: Whether the collapsed desktop rail is rendered inside the native Mac shell.
// [OUTPUT]: Shared compact-rail metrics and Tailwind class tokens (Mac: 52px rail, 36px targets, 40px rhythm, 20px icons at 1.75 stroke; web desktop keeps 64px/40px).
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
      widthPx: 52,
      targetPx: 36,
      gapPx: 4,
      rhythmPx: 40,
      asideClassName: 'w-[52px] min-w-[52px] max-w-[52px]',
      // The 40px drag strip above replaces top padding so the first target starts
      // on the same line as the main content frame, right below the window controls.
      panelClassName: 'pb-2',
      targetSizeClassName: 'h-9 w-9',
      clusterClassName: 'gap-1',
      scrollListClassName: 'gap-1 pb-2 pt-3',
      footerClassName: 'gap-0.5',
      iconSize: 20,
      iconStrokeWidth: 1.75,
      iconClassName: 'size-5',
      botIconSize: 22,
      botIconClassName: 'size-[22px]',
    }
  }

  return {
    widthPx: 64,
    targetPx: 40,
    gapPx: 8,
    rhythmPx: 48,
    asideClassName: 'w-16 min-w-16 max-w-16',
    panelClassName: 'pb-3 pt-3',
    targetSizeClassName: 'h-10 w-10',
    clusterClassName: 'gap-2',
    scrollListClassName: 'gap-2 pb-3 pt-3',
    footerClassName: 'gap-1',
    iconSize: 20,
    iconStrokeWidth: 1.75,
    iconClassName: 'size-5',
    botIconSize: 22,
    botIconClassName: 'size-[22px]',
  }
}
