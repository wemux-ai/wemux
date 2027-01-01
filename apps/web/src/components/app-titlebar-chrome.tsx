// [INPUT]: Desktop sidebar collapse state, Mac native inset, and in-app history navigation.
// [OUTPUT]: Window-fixed titlebar cluster: sidebar toggle (and Mac history) in an explicit no-drag container that never moves with the sidebar; the overlay itself paints no drag region.
// [POS]: Overlay on the 34px shell titlebar; the sidebar/header layers own the drag hotzones outside this cluster. Mobile keeps the SiteHeader drawer button instead.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { isMacNativeClient } from '../lib/native-client'
import { AppHistoryNav } from './app-history-nav'
import { AppSidebarToggle } from './app-sidebar-toggle'
import { getTitlebarToggleLeftPx } from './app-titlebar-layout'
import { useSidebar } from './ui/sidebar'

export function AppTitlebarChrome() {
  const { collapsed, setCollapsed, isMobile } = useSidebar()
  const isMacNative = !isMobile && isMacNativeClient()

  if (isMobile) {
    return null
  }

  return (
    <div
      data-testid="app-titlebar-chrome"
      className="pointer-events-none absolute inset-x-0 top-0 z-30 flex h-[34px] items-center"
    >
      {/* Spacer keeps the cluster at the fixed window coordinate; it must not
          paint a drag region because the overlay sits above the sidebar/header
          layers that own the draggable titlebar surface. */}
      <div
        aria-hidden="true"
        className="shrink-0"
        style={{ width: getTitlebarToggleLeftPx(isMacNative) }}
      />
      {/* Explicit no-drag container + buttons: the buttons stay clickable on
          macOS hiddenInset/vibrancy windows even when an underlying titlebar
          drag region overlaps this row. */}
      <div className="pointer-events-auto flex items-center gap-1 [-webkit-app-region:no-drag] [app-region:no-drag]">
        <AppSidebarToggle
          collapsed={collapsed}
          onToggle={() => setCollapsed(!collapsed)}
        />
        {isMacNative ? <AppHistoryNav /> : null}
      </div>
    </div>
  )
}
