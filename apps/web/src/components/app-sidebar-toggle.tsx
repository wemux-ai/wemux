// [INPUT]: Sidebar collapsed state and a toggle callback from the shell titlebar.
// [OUTPUT]: Fixed PanelLeft button with expand/collapse labels, aria-expanded, and no-drag hit target.
// [POS]: Single desktop/web sidebar switch; stays in the titlebar instead of moving with the sidebar.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { PanelLeft } from 'lucide-react'
import { useTranslation } from '../lib/i18n/react'
import { cn } from '../lib/utils'
import { Button } from './ui/button'

type AppSidebarToggleProps = {
  collapsed: boolean
  onToggle: () => void
  className?: string
}

export function AppSidebarToggle({ collapsed, onToggle, className }: AppSidebarToggleProps) {
  const { t } = useTranslation()
  const label = collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onToggle}
      aria-label={label}
      aria-expanded={!collapsed}
      aria-controls="app-sidebar"
      title={label}
      data-testid="sidebar-titlebar-toggle"
      data-sidebar-toggle-state={collapsed ? 'collapsed' : 'expanded'}
      className={cn(
        'h-[26px] w-[26px] shrink-0 rounded-md text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100',
        '[-webkit-app-region:no-drag] [app-region:no-drag]',
        className,
      )}
    >
      <PanelLeft size={15} strokeWidth={1.8} aria-hidden="true" />
    </Button>
  )
}
