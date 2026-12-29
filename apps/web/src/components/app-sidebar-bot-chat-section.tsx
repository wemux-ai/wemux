// [INPUT]: Accessible Bot entries (one row per Bot), active Bot id, loading flag, unread hint and navigation callbacks.
// [OUTPUT]: Always-visible sidebar Bot list near Projects: header count/add action, compact empty/loading states, and single-row Bot buttons with optional primary badge. No per-Bot new-chat button, collapse chevron, or child-session tree is rendered.
// [POS]: Sidebar Bot chat group UI; each Bot maps to one conversation surface, matching the task list's single-entry interaction. Legacy expanded/session/creation props stay accepted for sidebar callers but are ignored.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { Plus } from 'lucide-react'
import { cn } from '../lib/utils'
import { resolveMediaUrl } from '../lib/api'
import { getAgentAvatarAccent } from '../lib/agent-avatar'
import { useTranslation } from '../lib/i18n/react'
import { Avatar, AvatarFallback, AvatarImage } from './ui/avatar'
import { Button } from './ui/button'
import type { SidebarBotChatEntry, SidebarBotChatSession } from './app-sidebar-bot-chat'

type AppSidebarBotChatSectionProps = {
  entries: SidebarBotChatEntry[]
  loading: boolean
  // Legacy group-collapse props stay optional so app-sidebar.tsx does not need to change.
  expanded?: boolean
  onToggleExpanded?: () => void
  activeBotId: string
  activeSessionId?: string
  hasUnread: boolean
  creatingSessionBotId?: string
  onSelectBot: (entry: SidebarBotChatEntry) => void
  onSelectSession?: (entry: SidebarBotChatEntry, session: SidebarBotChatSession) => void
  onStartNewSession?: (entry: SidebarBotChatEntry) => void
  onCreateBot: () => void
}

const getBotInitials = (name: string) => (name.trim() || 'Bot').slice(0, 2).toUpperCase()

export function AppSidebarBotChatSection({
  entries,
  loading,
  activeBotId,
  hasUnread,
  onSelectBot,
  onCreateBot,
}: AppSidebarBotChatSectionProps) {
  const { t, language } = useTranslation()
  const isZh = language === 'zh'
  const title = t('nav.projectManagerAgent')
  const newBotLabel = isZh ? '新建 Bot' : 'New Bot'

  return (
    <section className="space-y-1.5" data-testid="sidebar-bot-chat-section">
      <div className="flex items-center justify-between px-3">
        <div
          className="flex min-w-0 items-center gap-1.5 py-0.5 text-zinc-500"
          data-testid="sidebar-bot-chat-heading"
        >
          <span className="truncate text-[10px] font-semibold uppercase tracking-[0.24em]">{title}</span>
          <span
            data-testid="sidebar-bot-chat-count"
            title={isZh ? `${entries.length} 个 Bot` : `${entries.length} bots`}
            className="inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium leading-none text-zinc-400"
          >
            {entries.length}
          </span>
          {hasUnread ? (
            <span className="inline-flex size-1.5 shrink-0 rounded-full bg-rose-500" aria-label="unread" />
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onCreateBot}
          title={newBotLabel}
          data-testid="sidebar-bot-create"
          className="h-6 w-6 rounded-md text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <Plus size={13} />
          <span className="sr-only">{newBotLabel}</span>
        </Button>
      </div>

      <div id="sidebar-bot-chat-list" className="space-y-1" data-testid="sidebar-bot-chat-list">
        {loading && entries.length === 0 ? (
          <div className="space-y-1.5 px-3 py-1" data-testid="sidebar-bot-chat-loading">
            <div className="h-7 animate-pulse rounded-md bg-zinc-900/80" />
            <div className="h-7 animate-pulse rounded-md bg-zinc-900/60" />
          </div>
        ) : entries.length === 0 ? (
          <div
            data-testid="sidebar-bot-chat-empty"
            className="mx-3 rounded-lg border border-dashed border-zinc-800 bg-zinc-950/40 px-3 py-2.5 text-xs text-zinc-500"
          >
            <p>{isZh ? '还没有可用 Bot。' : 'No bots available yet.'}</p>
            <button
              type="button"
              onClick={onCreateBot}
              className="mt-1.5 inline-flex items-center gap-1 text-zinc-300 transition-colors hover:text-zinc-100"
            >
              <Plus size={12} />
              {newBotLabel}
            </button>
          </div>
        ) : (
          entries.map((entry) => {
            const isActiveBot = activeBotId === entry.id
            const subtitle = entry.isPrimary
              ? (isZh ? '组织级主 Bot' : 'Organization main Bot')
              : entry.role || (entry.isEnabled ? 'Bot' : (isZh ? '历史会话' : 'History'))

            return (
              <div
                key={entry.id}
                data-testid={`sidebar-bot-item-${entry.id}`}
                data-bot-primary={entry.isPrimary ? 'true' : undefined}
                className="px-2"
              >
                <button
                  type="button"
                  onClick={() => onSelectBot(entry)}
                  data-testid={`sidebar-bot-open-${entry.id}`}
                  aria-current={isActiveBot ? 'page' : undefined}
                  className={cn(
                    'flex h-auto w-full min-w-0 items-center justify-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-zinc-400 transition-colors duration-150 hover:bg-white/[0.06] hover:text-zinc-100',
                    isActiveBot && 'bg-white/[0.1] text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-white/[0.12]',
                  )}
                >
                  <Avatar className="h-6 w-6 shrink-0 rounded-full border border-zinc-800 bg-zinc-900">
                    <AvatarImage src={entry.avatarUrl ? resolveMediaUrl(entry.avatarUrl) : ''} />
                    <AvatarFallback className={cn(
                      'rounded-full bg-gradient-to-br text-[9px] font-black text-zinc-950',
                      getAgentAvatarAccent(entry.id),
                    )}>
                      {getBotInitials(entry.name)}
                    </AvatarFallback>
                  </Avatar>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="block truncate text-[13px] font-medium">{entry.name}</span>
                      {entry.isPrimary ? (
                        <span
                          data-testid="sidebar-bot-primary-badge"
                          className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1 py-px text-[10px] font-medium text-amber-300"
                        >
                          {isZh ? '主' : 'Main'}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] leading-3 text-zinc-500">{subtitle}</span>
                  </span>
                </button>
              </div>
            )
          })
        )}
      </div>
    </section>
  )
}
