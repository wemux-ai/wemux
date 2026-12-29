// [INPUT]: 主聊天 controller（timeline/messages/state/selectedChatAgent）、待我审批文档与回调
// [OUTPUT]: 右栏“主页/任务”面板：需要你处理（确认/提案/文档审批/待确认任务）+ 按状态分组的任务列表 + 侧栏任务详情
// [POS]: `/chat` 右栏任务/事项面板；不离开聊天即可处理交互、确认提案、查看与评论任务
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  ClipboardList,
  FileCheck2,
  Inbox,
  ListTodo,
} from 'lucide-react'
import type { DocumentApprovalView, Task } from '@shared/types'
import { api } from '../../../lib/api'
import { useApp } from '../../../lib/app-provider'
import { useAuth } from '../../../lib/auth-context'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { text } from '../chat-route-helpers'
import type { ChatRouteController } from '../use-chat-route-controller'
import { ChatRightInteractionCard } from './interaction-card'
import { ChatRightTaskDetail } from './task-detail'
import { ChatRightTaskProposalCard } from './task-proposal-card'
import {
  collectPendingInteractions,
  collectPendingTaskProposals,
  filterTasksForChatSidebar,
  flattenGroupedTasksForNavigation,
  formatSidebarTimestamp,
  groupTasksForSidebar,
  shortTaskNumber,
  type TaskGroupKey,
} from './model'
import { SidebarEmptyState, SidebarSectionTitle } from './shared'

const STATUS_DOT: Record<Task['status'], string> = {
  backlog: 'bg-zinc-600',
  todo: 'bg-blue-400',
  in_progress: 'bg-amber-400',
  in_review: 'bg-violet-400',
  done: 'bg-emerald-400',
  blocked: 'bg-rose-400',
  cancelled: 'bg-zinc-600',
}

const groupLabel = (key: TaskGroupKey, language: Language) => {
  if (key === 'active') return text(language, '进行中', 'Active')
  if (key === 'todo') return text(language, '待办', 'To do')
  return text(language, '已完成', 'Done')
}

export function ChatRightItemsPanel({
  controller,
  language,
  pendingApprovalsForMe,
  onOpenDocumentApproval,
}: {
  controller: ChatRouteController
  language: Language
  pendingApprovalsForMe: DocumentApprovalView[]
  onOpenDocumentApproval: (approvalId: string) => void
}) {
  const { user } = useAuth()
  const { runMutation, busy } = useApp()
  const [scope, setScope] = useState<'relevant' | 'all'>('relevant')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [confirmingProposalId, setConfirmingProposalId] = useState<string | null>(null)

  const pendingInteractions = useMemo(
    () => collectPendingInteractions(controller.timelineEntries),
    [controller.timelineEntries],
  )
  const pendingProposals = useMemo(
    () => collectPendingTaskProposals(controller.messages),
    [controller.messages],
  )
  const allTasks = controller.state.tasks
  const relevantTasks = useMemo(
    () => filterTasksForChatSidebar(allTasks, {
      agentId: controller.selectedChatAgent?.id,
      userId: user?.id,
    }),
    [allTasks, controller.selectedChatAgent?.id, user?.id],
  )
  const scopedTasks = useMemo(
    () => (scope === 'relevant' ? relevantTasks : filterTasksForChatSidebar(allTasks, {})),
    [allTasks, relevantTasks, scope],
  )
  const groupedTasks = useMemo(() => groupTasksForSidebar(scopedTasks), [scopedTasks])
  const orderedTasks = useMemo(() => flattenGroupedTasksForNavigation(scopedTasks), [scopedTasks])
  const projectNameById = useMemo(
    () => new Map(controller.state.projects.map((project) => [project.id, project.name])),
    [controller.state.projects],
  )

  const selectedTask = selectedTaskId
    ? allTasks.find((task) => task.id === selectedTaskId) ?? null
    : null
  const selectedIndex = selectedTask
    ? orderedTasks.findIndex((task) => task.id === selectedTask.id)
    : -1

  useEffect(() => {
    if (selectedTaskId && !selectedTask) {
      setSelectedTaskId(null)
    }
  }, [selectedTask, selectedTaskId])

  const handleConfirmProposal = async (messageId: string, proposal: Parameters<typeof api.confirmTask>[0]) => {
    if (confirmingProposalId) return
    setConfirmingProposalId(proposal.id)
    try {
      const existingTaskIds = new Set(allTasks.map((task) => task.id))
      const response = await runMutation(() => api.confirmTask(proposal))
      if (!response) return
      controller.clearTaskProposal(messageId)
      const createdTask = response.state.tasks.find((task) => (
        !existingTaskIds.has(task.id)
        && task.projectId === proposal.projectId
        && task.title === proposal.title
      )) ?? response.state.tasks.find((task) => !existingTaskIds.has(task.id))
      if (createdTask) {
        setSelectedTaskId(createdTask.id)
      }
    } finally {
      setConfirmingProposalId(null)
    }
  }

  if (selectedTask) {
    return (
      <ChatRightTaskDetail
        task={selectedTask}
        projectName={projectNameById.get(selectedTask.projectId)}
        language={language}
        canPrev={selectedIndex > 0}
        canNext={selectedIndex >= 0 && selectedIndex < orderedTasks.length - 1}
        onBack={() => setSelectedTaskId(null)}
        onPrev={() => {
          if (selectedIndex > 0) setSelectedTaskId(orderedTasks[selectedIndex - 1]?.id ?? null)
        }}
        onNext={() => {
          if (selectedIndex >= 0 && selectedIndex < orderedTasks.length - 1) {
            setSelectedTaskId(orderedTasks[selectedIndex + 1]?.id ?? null)
          }
        }}
      />
    )
  }

  const hasNeedsYou = pendingInteractions.length > 0
    || pendingProposals.length > 0
    || pendingApprovalsForMe.length > 0
    || groupedTasks.needsYou.length > 0
  const needsYouTotal = pendingInteractions.length
    + pendingProposals.length
    + pendingApprovalsForMe.length
    + groupedTasks.needsYou.length

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <ListTodo className="size-3.5 text-zinc-500" />
          <span className="truncate text-[11px] font-medium text-zinc-300">
            {text(language, '任务与事项', 'Tasks & items')}
          </span>
        </div>
        <div className="inline-flex h-6 shrink-0 items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          {(['relevant', 'all'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setScope(value)}
              className={cn(
                'h-5 rounded px-1.5 text-[10px] font-medium transition-colors',
                scope === value
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300',
              )}
            >
              {value === 'relevant'
                ? text(language, '相关', 'Related')
                : text(language, '全部', 'All')}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-subtle">
        <div className="space-y-4 px-2.5 py-3">
          {hasNeedsYou ? (
            <section className="space-y-2">
              <SidebarSectionTitle count={needsYouTotal}>
                {text(language, '需要你处理', 'Needs you')}
              </SidebarSectionTitle>
              <div className="space-y-2">
                {pendingInteractions.map((interaction) => (
                  <ChatRightInteractionCard
                    key={interaction.id}
                    interaction={interaction}
                    language={language}
                    onRespond={controller.respondToInteraction}
                  />
                ))}
                {pendingProposals.map((item) => (
                  <ChatRightTaskProposalCard
                    key={item.proposal.id}
                    proposal={item.proposal}
                    projectName={projectNameById.get(item.proposal.projectId)}
                    language={language}
                    busy={confirmingProposalId === item.proposal.id || busy}
                    onConfirm={() => void handleConfirmProposal(item.messageId, item.proposal)}
                    onCancel={() => controller.clearTaskProposal(item.messageId)}
                  />
                ))}
                {pendingApprovalsForMe.map((approval) => (
                  <button
                    key={approval.id}
                    type="button"
                    onClick={() => onOpenDocumentApproval(approval.id)}
                    className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-sky-500/25 bg-sky-500/[0.06] p-2.5 text-left text-xs transition-colors hover:border-sky-400/40 hover:bg-sky-500/[0.1]"
                  >
                    <FileCheck2 className="mt-0.5 size-3.5 shrink-0 text-sky-300" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="shrink-0 rounded-full border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-200">
                          {text(language, '文档待审批', 'Document approval')}
                        </span>
                        <span className="truncate text-[10px] text-zinc-500">{approval.fileName}</span>
                      </span>
                      <span className="mt-1 block truncate text-[12px] font-medium text-zinc-100">
                        {approval.title || approval.fileName}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-zinc-500">
                        {text(language, '来自', 'From')} {approval.requestedByName}
                        {approval.note ? ` · ${approval.note}` : ''}
                      </span>
                    </span>
                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                  </button>
                ))}
                {groupedTasks.needsYou.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    projectName={projectNameById.get(task.projectId)}
                    language={language}
                    onOpen={() => setSelectedTaskId(task.id)}
                    attention
                  />
                ))}
              </div>
            </section>
          ) : null}

          {groupedTasks.groups.map((group) => (
            <section key={group.key} className="space-y-1.5">
              <SidebarSectionTitle count={group.tasks.length}>
                {groupLabel(group.key, language)}
              </SidebarSectionTitle>
              <div className="space-y-1">
                {group.tasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    projectName={projectNameById.get(task.projectId)}
                    language={language}
                    onOpen={() => setSelectedTaskId(task.id)}
                  />
                ))}
              </div>
            </section>
          ))}

          {!hasNeedsYou && groupedTasks.groups.length === 0 ? (
            <SidebarEmptyState
              icon={<Inbox className="size-5" />}
              title={scope === 'relevant'
                ? text(language, '暂无与你相关的任务', 'No tasks related to you yet')
                : text(language, '暂无任务', 'No tasks yet')}
              description={scope === 'relevant' && allTasks.length > 0
                ? text(language, '切换到“全部”可以查看所有可见任务。', 'Switch to All to browse every visible task.')
                : text(language, 'Bot 创建任务或向你提出任务提案后会出现在这里。', 'Tasks created by your bot or proposed to you will show up here.')}
            />
          ) : null}

          {scope === 'relevant' && relevantTasks.length === 0 && allTasks.length > 0 ? (
            <button
              type="button"
              onClick={() => setScope('all')}
              className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-[11px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
            >
              {text(language, `查看全部任务 (${allTasks.length})`, `View all tasks (${allTasks.length})`)}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function TaskRow({
  task,
  projectName,
  language,
  onOpen,
  attention = false,
}: {
  task: Task
  projectName?: string
  language: Language
  onOpen: () => void
  attention?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full min-w-0 items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors',
        attention
          ? 'border-amber-500/25 bg-amber-500/[0.06] hover:border-amber-400/40 hover:bg-amber-500/[0.1]'
          : 'border-transparent hover:border-zinc-800 hover:bg-zinc-900/70',
      )}
    >
      <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', STATUS_DOT[task.status])} />
      <span className="min-w-0 flex-1 overflow-hidden">
        <span className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-zinc-200">{task.title}</span>
          <span className="shrink-0 whitespace-nowrap pt-0.5 text-[10px] text-zinc-600">
            {formatSidebarTimestamp(task.updatedAt, language)}
          </span>
        </span>
        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] text-zinc-500">
          <span className="shrink-0 font-mono text-zinc-600">{shortTaskNumber(task.id)}</span>
          {projectName ? <span className="min-w-0 max-w-full truncate">{projectName}</span> : null}
          {attention ? (
            <span className="inline-flex max-w-full shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-200">
              <ClipboardList className="size-2.5 shrink-0" />
              {text(language, '待确认', 'Confirm')}
            </span>
          ) : null}
        </span>
      </span>
    </button>
  )
}
