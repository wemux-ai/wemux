// [INPUT]: Desktop sidebar collapse state, Mac native inset, and in-app history navigation.
// [OUTPUT]: Window-fixed titlebar cluster: sidebar toggle (and Mac history) that never moves with the sidebar.
// [POS]: Overlay on the 40px shell titlebar; mobile keeps the SiteHeader drawer button instead.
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
      data-native-drag-region={isMacNative ? 'deep' : undefined}
      className="pointer-events-none absolute inset-x-0 top-0 z-30 flex h-10 items-center"
    >
      <div
        aria-hidden="true"
        className="shrink-0"
        style={{ width: getTitlebarToggleLeftPx(isMacNative) }}
      />
      <div className="pointer-events-auto flex items-center gap-1">
        <AppSidebarToggle
          collapsed={collapsed}
          onToggle={() => setCollapsed(!collapsed)}
        />
        {isMacNative ? <AppHistoryNav /> : null}
      </div>
    </div>
  )
}
