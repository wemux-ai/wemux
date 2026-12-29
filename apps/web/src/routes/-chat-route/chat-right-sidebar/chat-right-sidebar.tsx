// [INPUT]: Agent Chat controller、语言、当前激活 tab 与开关回调
// [OUTPUT]: Orca 风格右侧栏壳：顶部图标+标签+徽标 tab 条、关闭按钮、懒加载并保活的面板（主页/任务、文档）
// [POS]: `/chat` Agent 会话右侧栏容器；审批列表轮询/聚焦同步，数据来自现有主聊天状态与文档协作 API
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FileText, House, Loader2, PanelRightClose } from 'lucide-react'
import type { DocumentApprovalView } from '@shared/types'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth-context'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { text } from '../chat-route-helpers'
import type { ChatRouteController } from '../use-chat-route-controller'
import {
  collectPendingInteractions,
  collectPendingTaskProposals,
  filterTasksForChatSidebar,
  groupTasksForSidebar,
  splitDocumentApprovals,
  upsertApprovalView,
} from './model'
import type { ChatRightSidebarTab } from './preferences'
import { SidebarCountBadge } from './shared'

const ChatRightItemsPanel = lazy(() => import('./items-panel').then((module) => ({
  default: module.ChatRightItemsPanel,
})))

const ChatRightDocsPanel = lazy(() => import('./docs-panel').then((module) => ({
  default: module.ChatRightDocsPanel,
})))

const APPROVAL_POLL_INTERVAL_MS = 15_000

export function ChatRightSidebar({
  controller,
  language,
  activeTab,
  onActiveTabChange,
  onClose,
}: {
  controller: ChatRouteController
  language: Language
  activeTab: ChatRightSidebarTab
  onActiveTabChange: (tab: ChatRightSidebarTab) => void
  onClose: () => void
}) {
  const { user } = useAuth()
  const [approvals, setApprovals] = useState<DocumentApprovalView[]>([])
  const [approvalsLoading, setApprovalsLoading] = useState(true)
  const [approvalsError, setApprovalsError] = useState('')
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(null)
  const [visitedTabs, setVisitedTabs] = useState<Set<ChatRightSidebarTab>>(() => new Set([activeTab]))
  const loadedRef = useRef(false)

  const refreshApprovals = useCallback(async () => {
    if (!loadedRef.current) {
      setApprovalsLoading(true)
    }
    try {
      const response = await api.listMyDocumentApprovals()
      setApprovals(response.approvals)
      setApprovalsError('')
      loadedRef.current = true
    } catch (error) {
      setApprovalsError(error instanceof Error ? error.message : String(error))
    } finally {
      setApprovalsLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshApprovals()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshApprovals()
      }
    }, APPROVAL_POLL_INTERVAL_MS)
    const handleFocus = () => {
      void refreshApprovals()
    }
    window.addEventListener('focus', handleFocus)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', handleFocus)
    }
  }, [refreshApprovals, user?.id])

  useEffect(() => {
    setVisitedTabs((current) => {
      if (current.has(activeTab)) return current
      const next = new Set(current)
      next.add(activeTab)
      return next
    })
  }, [activeTab])

  const handleApprovalUpsert = useCallback((approval: DocumentApprovalView) => {
    setApprovals((current) => upsertApprovalView(current, approval))
  }, [])

  const handleOpenDocumentApproval = useCallback((approvalId: string) => {
    setFocusApprovalId(approvalId)
    onActiveTabChange('docs')
  }, [onActiveTabChange])

  const handleFocusApprovalHandled = useCallback(() => {
    setFocusApprovalId(null)
  }, [])

  const pendingApprovalsForMe = useMemo(
    () => splitDocumentApprovals(approvals, user?.id).pendingForMe,
    [approvals, user?.id],
  )

  const itemsBadgeCount = useMemo(() => {
    const pendingInteractions = collectPendingInteractions(controller.timelineEntries).length
    const pendingProposals = collectPendingTaskProposals(controller.messages).length
    const relevantTasks = filterTasksForChatSidebar(controller.state.tasks, {
      agentId: controller.selectedChatAgent?.id,
      userId: user?.id,
    })
    const needsYouTasks = groupTasksForSidebar(relevantTasks).needsYou.length
    return pendingInteractions + pendingProposals + pendingApprovalsForMe.length + needsYouTasks
  }, [
    controller.messages,
    controller.selectedChatAgent?.id,
    controller.state.tasks,
    controller.timelineEntries,
    pendingApprovalsForMe.length,
    user?.id,
  ])
  const docsBadgeCount = pendingApprovalsForMe.length

  const tabs: Array<{
    id: ChatRightSidebarTab
    label: string
    icon: typeof House
    count: number
    tone: 'attention' | 'neutral'
  }> = [
    {
      id: 'items',
      label: text(language, '主页', 'Home'),
      icon: House,
      count: itemsBadgeCount,
      tone: 'attention',
    },
    {
      id: 'docs',
      label: text(language, '文档', 'Docs'),
      icon: FileText,
      count: docsBadgeCount,
      tone: 'attention',
    },
  ]

  const itemsPanel = text(language, '正在加载任务面板…', 'Loading tasks panel…')
  const docsPanel = text(language, '正在加载文档面板…', 'Loading docs panel…')

  return (
    <aside
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[#09090b] text-zinc-100"
      aria-label={text(language, '会话右侧栏', 'Conversation right sidebar')}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-zinc-900 bg-[#0b0b0d] px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden" role="tablist">
          {tabs.map((tab) => {
            const Icon = tab.icon
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.label}
                onClick={() => onActiveTabChange(tab.id)}
                className={cn(
                  'inline-flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-zinc-800/80 text-zinc-100'
                    : 'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300',
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
                <SidebarCountBadge count={tab.count} tone={tab.tone} />
              </button>
            )
          })}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={text(language, '关闭右侧栏', 'Close right sidebar')}
          title={text(language, '关闭右侧栏', 'Close right sidebar')}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
        >
          <PanelRightClose className="size-3.5" />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {visitedTabs.has('items') ? (
          <div className={cn(
            'flex min-h-0 flex-1 flex-col overflow-hidden',
            activeTab === 'items' ? 'flex' : 'hidden',
          )}>
            <Suspense fallback={(
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" />
                {itemsPanel}
              </div>
            )}>
              <ChatRightItemsPanel
                controller={controller}
                language={language}
                pendingApprovalsForMe={pendingApprovalsForMe}
                onOpenDocumentApproval={handleOpenDocumentApproval}
              />
            </Suspense>
          </div>
        ) : null}
        {visitedTabs.has('docs') ? (
          <div className={cn(
            'flex min-h-0 flex-1 flex-col overflow-hidden',
            activeTab === 'docs' ? 'flex' : 'hidden',
          )}>
            <Suspense fallback={(
              <div className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" />
                {docsPanel}
              </div>
            )}>
              <ChatRightDocsPanel
                language={language}
                approvals={approvals}
                approvalsLoading={approvalsLoading}
                approvalsError={approvalsError}
                refreshApprovals={refreshApprovals}
                onApprovalUpsert={handleApprovalUpsert}
                focusApprovalId={focusApprovalId}
                onFocusApprovalHandled={handleFocusApprovalHandled}
              />
            </Suspense>
          </div>
        ) : null}
      </div>
    </aside>
  )
}
