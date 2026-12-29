/**
 * [INPUT]: Agent / DM / 群聊三种目标状态（controller / dmState / groupState）、
 *          当前选中目标 selectedTarget、语言与移动端模式。
 * [OUTPUT]: `/chat` 中栏群聊会话列表；Agent 与 DM 目标是单会话，不渲染会话列表/新建会话入口。
 * [POS]: 群聊会话列表走 ChatSessionListSidebar；Agent 直接复用稳定主会话，新增单会话目标时不要补中栏列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { ReactNode } from 'react'
import { MoreHorizontal, Pin, PinOff, Plus, Trash2 } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { cn } from '../../lib/utils'
import {
  formatChatListTimestamp,
  text,
} from './chat-route-helpers'
import { ChatSessionListSidebar, type ChatSessionListItem } from './chat-session-list-sidebar'
import type { ChatRouteController } from './use-chat-route-controller'
import type { DmChatState } from './use-dm-chat-state'
import type { WorkspaceGroupChatState } from './workspace-group-chat-panel'
import type { Language } from '../../lib/i18n'

type ChatTarget = { kind: 'agent' | 'group' | 'dm'; id: string }

type ChatSessionSidebarProps = {
  controller: ChatRouteController
  groupState: WorkspaceGroupChatState
  dmState: DmChatState
  selectedTarget: ChatTarget
  language: Language
  isMobile?: boolean
  onSelectSession?: () => void
}

const CHANNEL_LABELS: Record<string, { zh: string; en: string }> = {
  telegram: { zh: 'Telegram', en: 'Telegram' },
  feishu: { zh: '飞书', en: 'Feishu' },
  wechat: { zh: '微信', en: 'WeChat' },
  discord: { zh: 'Discord', en: 'Discord' },
  slack: { zh: 'Slack', en: 'Slack' },
  wecom: { zh: '企业微信', en: 'WeCom' },
  whatsapp: { zh: 'WhatsApp', en: 'WhatsApp' },
  dingtalk: { zh: '钉钉', en: 'DingTalk' },
}

/**
 * 三种目标（Agent / DM / 群聊）会话行共用的行内操作：置顶 / 删除 / 更多。
 * 删除统一走 confirm（见各 state hook），按钮行为与视觉全端一致。
 */
const buildSessionRowActions = (params: {
  language: Language
  isPinned: boolean
  pinLabel: string
  onTogglePin: () => void
  onDelete: () => void
  disabled?: boolean
  canDelete?: boolean
  extraMenuItems?: ReactNode
}) => (
  <>
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        params.onTogglePin()
      }}
      disabled={params.disabled}
      title={params.pinLabel}
      aria-label={params.pinLabel}
      className={cn(
        'rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-50',
        params.isPinned && 'text-amber-300',
      )}
    >
      {params.isPinned ? <PinOff size={10} /> : <Pin size={10} />}
    </button>
    {params.canDelete !== false ? (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          params.onDelete()
        }}
        disabled={params.disabled}
        title={text(params.language, '删除会话', 'Delete session')}
        aria-label={text(params.language, '删除会话', 'Delete session')}
        className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Trash2 size={10} />
      </button>
    ) : null}
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          onClick={(event) => event.stopPropagation()}
          className="rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          title={text(params.language, '更多操作', 'More actions')}
          aria-label={text(params.language, '更多操作', 'More actions')}
        >
          <MoreHorizontal size={10} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuItem onSelect={params.onTogglePin}>
          {params.isPinned ? <PinOff /> : <Pin />}
          {params.pinLabel}
        </DropdownMenuItem>
        {params.extraMenuItems}
        {params.canDelete !== false ? (
          <DropdownMenuItem
            onSelect={params.onDelete}
            className="text-rose-300 focus:text-rose-200"
          >
            <Trash2 />
            {text(params.language, '删除会话', 'Delete session')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  </>
)

export function ChatSessionSidebar(props: ChatSessionSidebarProps) {
  if (props.selectedTarget.kind === 'group') {
    return <GroupTargetSessions {...props} />
  }
  // DM 与单 Bot 对话都是单会话：不渲染中栏会话列表、折叠箭头或新建会话入口。
  // 旧 ?sessionId= 链接仍由 chat-route 直接选中对应历史会话，不删除任何历史数据。
  return null
}

/** 群聊目标：当前群聊下的会话列表，版式与 Agent 一致。 */
function GroupTargetSessions({
  groupState,
  language,
  isMobile = false,
  onSelectSession,
}: ChatSessionSidebarProps) {
  const activeGroup = groupState.groups.find((group) => group.conversation.id === groupState.selectedGroupId) ?? null

  const items = activeGroup
    ? [...groupState.sessions].sort((a, b) => {
      const aPinnedAt = a.conversation.pinnedAt?.trim() || ''
      const bPinnedAt = b.conversation.pinnedAt?.trim() || ''
      if (aPinnedAt && !bPinnedAt) return -1
      if (!aPinnedAt && bPinnedAt) return 1
      if (aPinnedAt && bPinnedAt) return bPinnedAt.localeCompare(aPinnedAt)
      return 0
    }).map<ChatSessionListItem>((session, index) => {
      const isActive = session.conversation.id === groupState.selectedSessionId
      const unreadCount = groupState.unreadCountBySessionId[session.conversation.id] ?? 0
      const mentioned = (groupState.mentionUnreadBySessionId[session.conversation.id]?.length ?? 0) > 0
      const execution = groupState.sessionExecutionById[session.conversation.id]
      const isPinned = Boolean(session.conversation.pinnedAt?.trim())
      return {
        id: session.conversation.id,
        title: session.conversation.title
          || (index === 0
            ? text(language, '主会话', 'Main Session')
            : text(language, `会话 ${index + 1}`, `Session ${index + 1}`)),
        preview: mentioned
          ? text(language, '有人 @ 你', 'Someone mentioned you')
          : execution?.label || session.latestMessage?.content || text(language, '暂无消息', 'No messages yet'),
        previewTone: execution ? 'running' : mentioned ? 'mention' : unreadCount > 0 ? 'unread' : 'default',
        isActive,
        isPinned,
        unreadCount,
        mentioned,
        running: Boolean(execution),
        runningLabel: text(language, '执行中', 'Running'),
        onClick: () => {
          groupState.setSelectedSessionId(session.conversation.id)
        },
        actions: buildSessionRowActions({
          language,
          isPinned,
          pinLabel: isPinned
            ? text(language, '取消置顶', 'Unpin')
            : text(language, '置顶会话', 'Pin session'),
          onTogglePin: () => { void groupState.handleToggleSessionPinned(session.conversation.id, !isPinned) },
          onDelete: () => { void groupState.handleDeleteSession(session.conversation.id) },
        }),
      }
    })
    : []

  return (
    <ChatSessionListSidebar
      title={text(language, '会话', 'Sessions')}
      items={items}
      isMobile={isMobile}
      onSelectSession={onSelectSession}
      headerActions={(
        <>
          <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[10px] text-zinc-500">
            {groupState.sessions.length}
          </span>
          {activeGroup ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 rounded-md text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
              onClick={() => void groupState.handleCreateSession()}
              aria-label={text(language, '新建会话', 'New session')}
              title={text(language, '新建会话', 'New session')}
            >
              <Plus className="size-3.5" />
            </Button>
          ) : null}
        </>
      )}
      emptyState={(
        <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/70 px-3 py-8 text-center">
          <p className="text-xs text-zinc-500">{text(language, '还没有选中群聊', 'No group selected')}</p>
          <p className="mt-1 text-[11px] text-zinc-600">
            {text(language, '从左侧选择一个群聊。', 'Choose a group from the left.')}
          </p>
        </div>
      )}
    />
  )
}
