// [INPUT]: Accessible Bot chat entries, active Bot/session ids, expanded state, loading/creating flags and navigation callbacks.
// [OUTPUT]: Collapsible sidebar Bot chat group near Projects: header chevron/count/add action, compact empty/loading states, Bot rows with sessions and quick new-chat actions.
// [POS]: Sidebar Bot chat group UI; keeps the flat /chat nav entry removed and mirrors the Projects section header language.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { ChevronRight, MessageSquarePlus, Plus } from 'lucide-react'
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
  expanded: boolean
  activeBotId: string
  activeSessionId: string
  hasUnread: boolean
  creatingSessionBotId?: string
  onToggleExpanded: () => void
  onSelectBot: (entry: SidebarBotChatEntry) => void
  onSelectSession: (entry: SidebarBotChatEntry, session: SidebarBotChatSession) => void
  onStartNewSession: (entry: SidebarBotChatEntry) => void
  onCreateBot: () => void
}

const getBotInitials = (name: string) => (name.trim() || 'Bot').slice(0, 2).toUpperCase()

export function AppSidebarBotChatSection({
  entries,
  loading,
  expanded,
  activeBotId,
  activeSessionId,
  hasUnread,
  creatingSessionBotId = '',
  onToggleExpanded,
  onSelectBot,
  onSelectSession,
  onStartNewSession,
  onCreateBot,
}: AppSidebarBotChatSectionProps) {
  const { t, language } = useTranslation()
  const isZh = language === 'zh'
  const title = t('nav.projectManagerAgent')
  const newBotLabel = isZh ? '新建 Bot' : 'New Bot'
  const totalSessions = entries.reduce((sum, entry) => sum + entry.sessions.length, 0)

  return (
    <section className="space-y-1.5" data-testid="sidebar-bot-chat-section">
      <div className="flex items-center justify-between px-3">
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          aria-controls="sidebar-bot-chat-list"
          data-testid="sidebar-bot-chat-toggle"
          className="flex min-w-0 items-center gap-1.5 rounded-md py-0.5 text-left text-zinc-500 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-600"
        >
          <ChevronRight
            size={12}
            className={cn('shrink-0 transition-transform duration-150', expanded && 'rotate-90')}
          />
          <span className="truncate text-[10px] font-semibold uppercase tracking-[0.24em]">{title}</span>
          <span
            data-testid="sidebar-bot-chat-count"
            title={isZh ? `${entries.length} 个 Bot · ${totalSessions} 个会话` : `${entries.length} bots · ${totalSessions} sessions`}
            className="inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium leading-none text-zinc-400"
          >
            {entries.length}
          </span>
          {hasUnread ? (
            <span className="inline-flex size-1.5 shrink-0 rounded-full bg-rose-500" aria-label="unread" />
          ) : null}
        </button>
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

      {expanded ? (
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
              const creating = creatingSessionBotId === entry.id
              const newSessionLabel = isZh ? `新建 ${entry.name} 会话` : `New chat with ${entry.name}`
              const subtitle = entry.isPrimary
                ? (isZh ? '组织级主 Bot' : 'Organization main Bot')
                : entry.role || (entry.canCreateSession
                  ? (isZh ? 'Bot' : 'Bot')
                  : (isZh ? '历史会话' : 'History'))

              return (
                <div
                  key={entry.id}
                  data-testid={`sidebar-bot-item-${entry.id}`}
                  data-bot-primary={entry.isPrimary ? 'true' : undefined}
                  className="space-y-0.5"
                >
                  <div className="group flex items-center gap-0.5 pr-2">
                    <button
                      type="button"
                      onClick={() => onSelectBot(entry)}
                      data-testid={`sidebar-bot-open-${entry.id}`}
                      aria-current={isActiveBot ? 'page' : undefined}
                      className={cn(
                        'flex h-auto min-w-0 flex-1 items-center justify-start gap-2 rounded-lg px-3 py-1.5 text-left text-zinc-400 transition-colors duration-150 hover:bg-white/[0.06] hover:text-zinc-100',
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
                    {entry.canCreateSession ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={(event) => {
                          event.stopPropagation()
                          onStartNewSession(entry)
                        }}
                        disabled={Boolean(creatingSessionBotId)}
                        title={newSessionLabel}
                        aria-label={newSessionLabel}
                        data-testid={`sidebar-bot-new-session-${entry.id}`}
                        className="h-7 w-7 shrink-0 rounded-lg text-zinc-500 hover:bg-zinc-900 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <MessageSquarePlus size={13} />
                      </Button>
                    ) : null}
                  </div>

                  {entry.sessions.length > 0 ? (
                    <div
                      className="ml-5 space-y-0.5 border-l border-white/[0.06] pl-1.5 pr-2"
                      data-testid={`sidebar-bot-sessions-${entry.id}`}
                    >
                      {entry.sessions.map((session) => {
                        const isActiveSession = activeSessionId === session.id
                        return (
                          <button
                            key={session.id}
                            type="button"
                            onClick={() => onSelectSession(entry, session)}
                            data-testid={`sidebar-bot-session-${session.id}`}
                            aria-current={isActiveSession ? 'page' : undefined}
                            title={session.preview || session.title || undefined}
                            className={cn(
                              'flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-zinc-500 transition-colors duration-150 hover:bg-white/[0.05] hover:text-zinc-200',
                              isActiveSession && 'bg-white/[0.1] text-zinc-50 ring-1 ring-inset ring-white/[0.06] hover:bg-white/[0.12]',
                            )}
                          >
                            {session.running ? (
                              <span className="inline-flex size-1.5 shrink-0 animate-pulse rounded-full bg-sky-400" aria-hidden="true" />
                            ) : null}
                            <span className="min-w-0 flex-1 truncate">
                              {session.title || (isZh ? '新会话' : 'New session')}
                            </span>
                            {session.pinned ? (
                              <span className="shrink-0 text-[9px] text-amber-300/80" aria-hidden="true">★</span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              )
            })
          )}
        </div>
      ) : null}
    </section>
  )
}
