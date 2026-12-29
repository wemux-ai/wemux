// [INPUT]: Collapsed sidebar navigation items, workspace/user data and sidebar actions from AppSidebar.
// [OUTPUT]: Compact icon rail for collapsed desktop sidebars (52px Mac rail with 36px targets at 40px rhythm), Bot entry first, workspace/expand/new-task/search/help still reachable, short windows scroll.
// [POS]: Presentational rail + shared help menu; AppSidebar owns data and routing.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { Link } from '@tanstack/react-router'
import { Bot, Bug, ChevronRight, CircleHelp, Languages, LayoutDashboard, LogOut, MessageCircle, MessagesSquare, Plus, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type AuthUser, type CollaborationWorkspace } from '../lib/api'
import { changeLanguage } from '../lib/i18n'
import { useTranslation } from '../lib/i18n/react'
import { cn } from '../lib/utils'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'
import { AppSidebarWorkspaceSwitcher } from './app-sidebar-workspace-switcher'
import { FeedbackDialog } from './feedback/feedback-dialog'
import { UserMenuPopover } from './user-menu-popover'
import { Button } from './ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu'
import { ScrollArea } from './ui/scroll-area'
import { Separator } from './ui/separator'

export type SidebarRailNavItem = {
  label: string
  icon: typeof LayoutDashboard
  path: string
  badgeCount?: number
  dot?: boolean
  isAlpha?: boolean
  meta?: React.ReactNode
  search?: Record<string, string | undefined>
  isActiveOverride?: boolean
  onClick?: () => void
}

type RailUser = AuthUser | null

const isRouteActive = (currentPath: string, path: string) => {
  return currentPath === path || (path === '/dashboard' && currentPath === '/')
}

function SidebarFeatureBadge({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation()

  return (
    <span
      className={cn(
        'shrink-0 rounded-full border border-amber-400/25 bg-amber-400/10 font-semibold uppercase text-amber-200',
        compact ? 'px-1 py-0 text-[8px] leading-3' : 'px-1.5 py-0 text-[9px] leading-4 tracking-[0.18em]',
      )}
    >
      {compact ? 'A' : t('sidebar.alphaBadge')}
    </span>
  )
}

function SidebarRailLink({
  badgeCount,
  compact,
  currentPath,
  dot,
  icon: Icon,
  isAlpha,
  isActiveOverride,
  label,
  onClick,
  path,
  search,
}: {
  badgeCount?: number
  compact: boolean
  currentPath: string
  dot?: boolean
  icon: typeof LayoutDashboard
  isAlpha?: boolean
  isActiveOverride?: boolean
  label: string
  onClick?: () => void
  path: string
  search?: Record<string, string | undefined>
}) {
  const { t } = useTranslation()
  const layout = getSidebarRailLayout(compact)
  const isActive = isActiveOverride ?? isRouteActive(currentPath, path)
  const title = isAlpha ? `${label} · ${t('sidebar.alphaBadge')}` : label

  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      title={title}
      data-testid={`sidebar-rail-link-${path}`}
      className={cn(
        'relative shrink-0 rounded-lg text-zinc-400 transition-colors duration-150 hover:bg-white/[0.07] hover:text-zinc-100',
        layout.targetSizeClassName,
        isActive && 'bg-white/[0.1] text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-white/[0.12]',
      )}
    >
      <Link
        to={path as never}
        search={(search ?? {}) as never}
        onClick={onClick}
        activeOptions={{ exact: true } as never}
        activeProps={{ className: '' } as never}
        aria-current={isActive ? 'page' : undefined}
      >
        <Icon size={layout.iconSize} className={compact ? 'size-[17px]' : 'size-4'} />
        <span className="sr-only">{title}</span>
        {isAlpha ? (
          <span className="pointer-events-none absolute bottom-1 right-1">
            <SidebarFeatureBadge compact />
          </span>
        ) : null}
        {typeof badgeCount === 'number' && badgeCount > 0 ? (
          <span className="pointer-events-none absolute right-0.5 top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-semibold leading-none text-white">
            {badgeCount > 9 ? '9+' : badgeCount}
          </span>
        ) : null}
        {dot ? (
          <span className="pointer-events-none absolute right-1 top-1 size-2 rounded-full bg-rose-500" />
        ) : null}
      </Link>
    </Button>
  )
}

function SidebarRailActionButton({
  compact,
  icon: Icon,
  label,
  onClick,
  testId,
}: {
  compact: boolean
  icon: typeof LayoutDashboard
  label: string
  onClick: () => void
  testId?: string
}) {
  const layout = getSidebarRailLayout(compact)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      title={label}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'shrink-0 rounded-lg text-zinc-400 transition-colors duration-150 hover:bg-white/[0.07] hover:text-zinc-100',
        layout.targetSizeClassName,
      )}
    >
      <Icon size={layout.iconSize} className={compact ? 'size-[17px]' : 'size-4'} />
      <span className="sr-only">{label}</span>
    </Button>
  )
}

export function SidebarHelpMenu({
  compact = false,
  language,
  onJoinCommunity,
  onLogout,
}: {
  compact?: boolean
  language: string
  onJoinCommunity: () => void
  onLogout: () => void
}) {
  const [supportOpen, setSupportOpen] = useState(false)
  const [supportTab, setSupportTab] = useState<'chat' | 'feedback'>('chat')
  const [unreadReplies, setUnreadReplies] = useState(0)
  const layout = getSidebarRailLayout(compact)
  const nextLanguage = language === 'zh' ? 'en' : 'zh'

  // 问号红点：未读创始人回复/升级提醒（不进全局收件箱，轮询保持同步）
  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      try {
        const response = await api.getFeedbackUnreadCount()
        if (!cancelled) setUnreadReplies(response.count)
      } catch {
        // 静默
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 60_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  // 打开弹窗后标已读，红点归零
  useEffect(() => {
    if (supportOpen) {
      void api.markFeedbackRepliesRead().then(() => setUnreadReplies(0)).catch(() => {})
    }
  }, [supportOpen])

  const openSupport = (tab: 'chat' | 'feedback') => {
    setSupportTab(tab)
    setSupportOpen(true)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={language === 'zh' ? '更多操作' : 'More actions'}
            className={cn(
              'relative rounded-full bg-transparent text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100',
              compact ? layout.targetSizeClassName : 'h-8 w-8',
            )}
          >
            <CircleHelp size={compact ? layout.iconSize : 16} className={compact ? 'size-[17px]' : 'size-4'} />
            {unreadReplies > 0 && (
              <span className="absolute right-0.5 top-0.5 flex h-2.5 min-w-2.5 items-center justify-center rounded-full bg-rose-500 px-0.5 text-[9px] font-semibold text-white">
                {unreadReplies > 9 ? '9+' : unreadReplies}
              </span>
            )}
            <span className="sr-only">{language === 'zh' ? '更多操作' : 'More actions'}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="wemux-sidebar-menu-surface w-48">
          <DropdownMenuItem onSelect={() => openSupport('chat')}>
            <MessagesSquare />
            {language === 'zh' ? '与创始人沟通' : 'Chat with founder'}
            {unreadReplies > 0 && (
              <span className="ml-auto rounded-full bg-rose-500 px-1.5 text-[10px] font-semibold text-white">
                {unreadReplies}
              </span>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onJoinCommunity}>
            <MessageCircle />
            {language === 'zh' ? '加入社群' : 'Join community'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openSupport('feedback')}>
            <Bug />
            {language === 'zh' ? '反馈与建议' : 'Feedback'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void changeLanguage(nextLanguage)}>
            <Languages />
            {language === 'zh' ? 'Switch to English' : '切换到中文'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onLogout} className="text-rose-300 focus:bg-rose-500/10 focus:text-rose-100">
            <LogOut />
            {language === 'zh' ? '退出登录' : 'Sign out'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FeedbackDialog open={supportOpen} onOpenChange={setSupportOpen} initialTab={supportTab} />
    </>
  )
}

export function AppSidebarRail({
  currentPath,
  currentWorkspace,
  isMacNative,
  onCommunity,
  onCreateTask,
  onCreateWorkspace,
  onExpand,
  onLogout,
  onOpenSearch,
  onOpenWorkspaceSettings,
  onSelectWorkspace,
  systemItems,
  user,
  workItems,
  workspaces,
}: {
  currentPath: string
  currentWorkspace: CollaborationWorkspace | null
  isMacNative: boolean
  onCommunity: () => void
  onCreateTask: () => void
  onCreateWorkspace: (name: string) => Promise<void>
  onExpand: () => void
  onLogout: () => void
  onOpenSearch: () => void
  onOpenWorkspaceSettings: () => void
  onSelectWorkspace: (workspaceId: string) => void
  systemItems: SidebarRailNavItem[]
  user: RailUser
  workItems: SidebarRailNavItem[]
  workspaces: CollaborationWorkspace[]
}) {
  const { language, t } = useTranslation()
  const layout = getSidebarRailLayout(isMacNative)
  const botEntryActive = currentPath === '/agents' || currentPath.startsWith('/agents/')

  return (
    <div className={cn(
      'flex min-w-0 flex-1 flex-col items-center bg-transparent',
      layout.panelClassName,
    )}>
      {isMacNative ? (
        <div data-native-drag-region="deep" className="h-10 w-full shrink-0" />
      ) : null}

      <div className={cn(
        'flex w-full shrink-0 flex-col items-center border-b border-white/[0.07] pb-2',
        layout.topGroupClassName,
      )}>
        <Button
          asChild
          variant="ghost"
          size="icon"
          title={t('nav.agents')}
          data-testid="sidebar-rail-bot-entry"
          className={cn(
            'relative shrink-0 rounded-xl border border-white/[0.06] bg-white/[0.06] text-zinc-200 transition-colors duration-150 hover:bg-white/[0.1] hover:text-zinc-50',
            layout.targetSizeClassName,
            botEntryActive && 'bg-white/[0.12] text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-white/[0.14]',
          )}
        >
          <Link
            to={"/agents" as never}
            search={{} as never}
            aria-label={t('nav.agents')}
            aria-current={botEntryActive ? 'page' : undefined}
            title={t('nav.agents')}
          >
            <Bot
              size={isMacNative ? 19 : 18}
              strokeWidth={1.9}
              className={isMacNative ? 'size-[19px]' : 'size-[18px]'}
            />
          </Link>
        </Button>

        <AppSidebarWorkspaceSwitcher
          collapsed
          compact={false}
          railCompact={isMacNative}
          currentWorkspace={currentWorkspace}
          user={user}
          workspaces={workspaces}
          onSelectWorkspace={onSelectWorkspace}
          onCreateWorkspace={onCreateWorkspace}
          onOpenSettings={onOpenWorkspaceSettings}
        />

        <SidebarRailActionButton
          compact={isMacNative}
          icon={ChevronRight}
          label={t('sidebar.expandSidebar')}
          onClick={onExpand}
          testId="sidebar-rail-expand"
        />
      </div>

      <ScrollArea className="w-full min-h-0 flex-1">
        <div className={cn(
          'flex flex-col items-center',
          layout.scrollListClassName,
        )}>
          <SidebarRailActionButton
            compact={isMacNative}
            icon={Plus}
            label={t('sidebar.newTask')}
            onClick={onCreateTask}
            testId="sidebar-rail-new-task"
          />
          <Separator className="my-1 w-6 bg-white/[0.07]" />
          {workItems.map((item) => (
            <SidebarRailLink
              key={`rail:${item.path}:${new URLSearchParams(
                Object.entries(item.search ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
              ).toString()}`}
              compact={isMacNative}
              badgeCount={item.badgeCount}
              currentPath={currentPath}
              dot={item.dot}
              icon={item.icon}
              isAlpha={item.isAlpha}
              isActiveOverride={item.isActiveOverride}
              label={item.label}
              path={item.path}
              search={item.search}
              onClick={item.onClick}
            />
          ))}
          <Separator className="my-1 w-6 bg-zinc-900" />
          {systemItems.map((item) => (
            <SidebarRailLink
              key={`rail:${item.path}`}
              compact={isMacNative}
              currentPath={currentPath}
              icon={item.icon}
              isAlpha={item.isAlpha}
              label={item.label}
              path={item.path}
            />
          ))}
        </div>
      </ScrollArea>

      <div className={cn(
        'flex w-full shrink-0 flex-col items-center border-t border-zinc-900 pt-2',
        layout.footerClassName,
      )}>
        <SidebarRailActionButton
          compact={isMacNative}
          icon={Search}
          label={language === 'zh' ? '搜索' : 'Search'}
          onClick={onOpenSearch}
        />
        <UserMenuPopover
          railCompact={isMacNative}
          user={user}
          onLogout={onLogout}
          language={language}
        />
        <SidebarHelpMenu
          compact={isMacNative}
          language={language}
          onJoinCommunity={onCommunity}
          onLogout={onLogout}
        />
      </div>
    </div>
  )
}
