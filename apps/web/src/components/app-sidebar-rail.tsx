// [INPUT]: Collapsed sidebar navigation items, workspace/user data and sidebar actions from AppSidebar.
// [OUTPUT]: Compact icon rail for collapsed desktop sidebars: one continuous column (Bot -> workspace identity tile -> new task/work destinations -> More menu -> grouped tools dock with avatar), no conditioned separator lines, one selected state, 20px/1.75 icons on a 40px Mac rhythm.
// [POS]: Presentational rail + shared help menu; AppSidebar owns data and routing.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { Link } from '@tanstack/react-router'
import {
  Bot,
  Bug,
  Check,
  CircleHelp,
  Ellipsis,
  Languages,
  LogOut,
  MessageCircle,
  MessagesSquare,
  PanelLeftOpen,
  Plus,
  Search,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type AuthUser, type CollaborationWorkspace } from '../lib/api'
import { changeLanguage } from '../lib/i18n'
import { useTranslation } from '../lib/i18n/react'
import { cn } from '../lib/utils'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'
import { isSidebarRailBotEntryActive, isSidebarRailRouteActive } from './app-sidebar-rail-route'
import { AppSidebarWorkspaceSwitcher } from './app-sidebar-workspace-switcher'
import { FeedbackDialog } from './feedback/feedback-dialog'
import { UserMenuPopover } from './user-menu-popover'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { ScrollArea } from './ui/scroll-area'

export type SidebarRailNavItem = {
  label: string
  icon: LucideIcon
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

// Shared rail control states. Idle is transparent exactly like the original navigation
// items; only the single current destination receives the selected surface.
const railTargetBaseClassName = 'relative shrink-0 rounded-xl border-0 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/30'
const railIdleClassName = 'text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100 aria-expanded:bg-white/[0.07] aria-expanded:text-zinc-100 data-[state=open]:bg-white/[0.07] data-[state=open]:text-zinc-100'
const railActiveClassName = 'bg-white/[0.1] text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-white/[0.12] hover:text-zinc-50 aria-expanded:bg-white/[0.12] aria-expanded:text-zinc-50 data-[state=open]:bg-white/[0.12] data-[state=open]:text-zinc-50'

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
  icon: LucideIcon
  isAlpha?: boolean
  isActiveOverride?: boolean
  label: string
  onClick?: () => void
  path: string
  search?: Record<string, string | undefined>
}) {
  const { t } = useTranslation()
  const layout = getSidebarRailLayout(compact)
  const isActive = isActiveOverride ?? isSidebarRailRouteActive(currentPath, path)
  const title = isAlpha ? `${label} · ${t('sidebar.alphaBadge')}` : label

  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      title={title}
      data-testid={`sidebar-rail-link-${path}`}
      data-active={isActive ? 'true' : 'false'}
      className={cn(
        railTargetBaseClassName,
        layout.targetSizeClassName,
        isActive ? railActiveClassName : railIdleClassName,
      )}
    >
      <Link
        to={path as never}
        search={(search ?? {}) as never}
        onClick={onClick}
        activeOptions={{ exact: true } as never}
        activeProps={{ className: '' } as never}
        aria-current={isActive ? 'page' : undefined}
        title={title}
      >
        <Icon
          size={layout.iconSize}
          strokeWidth={layout.iconStrokeWidth}
          className={layout.iconClassName}
          aria-hidden="true"
        />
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
          <span className="pointer-events-none absolute right-1 top-1 size-2 rounded-full bg-rose-500" aria-hidden="true" />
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
  icon: LucideIcon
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
      aria-label={label}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        railTargetBaseClassName,
        layout.targetSizeClassName,
        railIdleClassName,
      )}
    >
      <Icon
        size={layout.iconSize}
        strokeWidth={layout.iconStrokeWidth}
        className={layout.iconClassName}
        aria-hidden="true"
      />
      <span className="sr-only">{label}</span>
    </Button>
  )
}

/** Low-frequency system destinations kept one click away in the rail's More menu. */
function SidebarRailMoreMenu({
  compact,
  currentPath,
  items,
}: {
  compact: boolean
  currentPath: string
  items: SidebarRailNavItem[]
}) {
  const { t } = useTranslation()
  const layout = getSidebarRailLayout(compact)
  const label = t('sidebar.more')
  const hasActiveItem = items.some((item) => item.isActiveOverride ?? isSidebarRailRouteActive(currentPath, item.path))

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={label}
          aria-label={label}
          data-testid="sidebar-rail-more"
          data-active={hasActiveItem ? 'true' : 'false'}
          className={cn(
            railTargetBaseClassName,
            layout.targetSizeClassName,
            hasActiveItem ? railActiveClassName : railIdleClassName,
          )}
        >
          <Ellipsis
            size={layout.iconSize}
            strokeWidth={layout.iconStrokeWidth}
            className={layout.iconClassName}
            aria-hidden="true"
          />
          <span className="sr-only">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="end"
        sideOffset={10}
        className="wemux-sidebar-menu-surface w-56 rounded-xl p-1.5"
      >
        <DropdownMenuLabel className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-500">
          {label}
        </DropdownMenuLabel>
        {items.map((item) => {
          const Icon = item.icon
          const active = item.isActiveOverride ?? isSidebarRailRouteActive(currentPath, item.path)
          return (
            <DropdownMenuItem
              key={`rail-more:${item.path}`}
              asChild
              className={cn(
                'gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium focus:bg-white/[0.07] focus:text-zinc-50',
                active ? 'bg-white/[0.07] text-zinc-50' : 'text-zinc-300',
              )}
            >
              <Link
                to={item.path as never}
                search={(item.search ?? {}) as never}
                onClick={item.onClick}
                aria-current={active ? 'page' : undefined}
                data-testid={`sidebar-rail-more-link-${item.path}`}
                data-active={active ? 'true' : 'false'}
              >
                <Icon
                  size={16}
                  strokeWidth={1.75}
                  className={cn('shrink-0', active ? 'text-zinc-100' : 'text-zinc-400')}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 ? (
                  <span className="ml-auto inline-flex min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-semibold leading-4 text-white">
                    {item.badgeCount > 9 ? '9+' : item.badgeCount}
                  </span>
                ) : null}
                {item.dot ? <span className="size-2 shrink-0 rounded-full bg-rose-500" aria-hidden="true" /> : null}
                {active ? <Check size={14} strokeWidth={2} className="ml-auto shrink-0 text-emerald-400" aria-hidden="true" /> : null}
              </Link>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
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
  const label = language === 'zh' ? '帮助与更多' : 'Help & more'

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
            title={label}
            aria-label={label}
            data-testid="sidebar-rail-help"
            className={cn(
              'relative',
              compact
                ? cn(railTargetBaseClassName, layout.targetSizeClassName, railIdleClassName)
                : 'rounded-full bg-transparent text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 h-8 w-8',
            )}
          >
            <CircleHelp
              size={compact ? layout.iconSize : 16}
              strokeWidth={compact ? layout.iconStrokeWidth : 2}
              className={compact ? layout.iconClassName : 'size-4'}
              aria-hidden="true"
            />
            {unreadReplies > 0 && (
              <span className="absolute right-0.5 top-0.5 flex h-2.5 min-w-2.5 items-center justify-center rounded-full bg-rose-500 px-0.5 text-[9px] font-semibold text-white">
                {unreadReplies > 9 ? '9+' : unreadReplies}
              </span>
            )}
            <span className="sr-only">{label}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={compact ? 'right' : 'top'}
          align="end"
          sideOffset={compact ? 10 : 4}
          className="wemux-sidebar-menu-surface w-48"
        >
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
  const botEntryActive = isSidebarRailBotEntryActive(currentPath)

  return (
    <div
      data-testid="sidebar-rail"
      className={cn(
        'flex min-w-0 flex-1 flex-col items-center bg-transparent',
        layout.panelClassName,
      )}
    >
      {isMacNative ? (
        <div
          data-native-drag-region="deep"
          data-testid="sidebar-rail-drag-strip"
          className="h-10 w-full shrink-0"
          aria-hidden="true"
        />
      ) : null}

      <nav
        aria-label={t('sidebar.railIdentity')}
        data-testid="sidebar-rail-identity"
        className={cn(
          'flex w-full shrink-0 flex-col items-center',
          layout.clusterClassName,
        )}
      >
        <Button
          asChild
          variant="ghost"
          size="icon"
          title={t('nav.agents')}
          data-testid="sidebar-rail-bot-entry"
          data-active={botEntryActive ? 'true' : 'false'}
          className={cn(
            railTargetBaseClassName,
            layout.targetSizeClassName,
            botEntryActive ? railActiveClassName : railIdleClassName,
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
              size={layout.botIconSize}
              strokeWidth={layout.iconStrokeWidth}
              className={layout.botIconClassName}
              aria-hidden="true"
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
      </nav>

      <ScrollArea className="w-full min-h-0 flex-1" data-testid="sidebar-rail-scroll">
        <nav
          aria-label={t('sidebar.railNavigation')}
          data-testid="sidebar-rail-nav"
          className={cn(
            'flex flex-col items-center',
            layout.scrollListClassName,
          )}
        >
          <SidebarRailActionButton
            compact={isMacNative}
            icon={Plus}
            label={t('sidebar.newTask')}
            onClick={onCreateTask}
            testId="sidebar-rail-new-task"
          />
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
          <SidebarRailMoreMenu
            compact={isMacNative}
            currentPath={currentPath}
            items={systemItems}
          />
        </nav>
      </ScrollArea>

      <div
        role="group"
        aria-label={t('sidebar.railTools')}
        data-testid="sidebar-rail-footer"
        className={cn(
          'mt-1 flex shrink-0 flex-col items-center rounded-[22px] border border-white/[0.06] bg-white/[0.035] p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]',
          layout.footerClassName,
        )}
      >
        <SidebarRailActionButton
          compact={isMacNative}
          icon={Search}
          label={language === 'zh' ? '搜索' : 'Search'}
          onClick={onOpenSearch}
          testId="sidebar-rail-search"
        />
        <SidebarRailActionButton
          compact={isMacNative}
          icon={PanelLeftOpen}
          label={t('sidebar.expandSidebar')}
          onClick={onExpand}
          testId="sidebar-rail-expand"
        />
        <SidebarHelpMenu
          compact
          language={language}
          onJoinCommunity={onCommunity}
          onLogout={onLogout}
        />
        {user ? (
          <>
            <div aria-hidden="true" data-testid="sidebar-rail-account-divider" className="my-0.5 h-px w-5 shrink-0 bg-white/[0.08]" />
            <UserMenuPopover
              railCompact={isMacNative}
              user={user}
              onLogout={onLogout}
              language={language}
            />
          </>
        ) : null}
      </div>
    </div>
  )
}
