// [INPUT]: 当前任务（来自 AppState tasks，含 comments/history）、上下条导航与项目名
// [OUTPUT]: 侧栏内任务详情：编号/标题/状态切换/描述/链接/待确认提示/状态历史/评论时间线/评论输入
// [POS]: `/chat` 右栏任务详情视图；不离开聊天即可处理任务，复用既有任务 API 与 Markdown 渲染
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  FolderKanban,
  GitPullRequest,
  Loader2,
  MessageSquare,
  Paperclip,
  Send,
} from 'lucide-react'
import type { Task } from '@shared/types'
import type { TaskChatAttachment } from '@shared/task-chat-attachment'
import { api, resolveMediaUrl } from '../../../lib/api'
import { useApp } from '../../../lib/app-provider'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { StatusSelect } from '../../../components/kanban/create-task-modal-controls'
import { TaskCommentMarkdown } from '../../../components/kanban/task-comment-markdown'
import { text } from '../chat-route-helpers'
import { formatSidebarTimestamp, shortTaskNumber } from './model'
import { SidebarIconButton } from './shared'

const STATUS_LABELS: Record<Task['status'], [string, string]> = {
  backlog: ['待规划', 'Backlog'],
  todo: ['待办', 'To do'],
  in_progress: ['进行中', 'In progress'],
  in_review: ['审核中', 'In review'],
  done: ['已完成', 'Done'],
  blocked: ['已阻塞', 'Blocked'],
  cancelled: ['已取消', 'Cancelled'],
}

const statusLabel = (status: string, language: Language) => {
  const entry = STATUS_LABELS[status as Task['status']]
  return entry ? text(language, entry[0], entry[1]) : status
}

const attachmentHref = (attachment: TaskChatAttachment) => {
  if (!attachment.url) return ''
  return resolveMediaUrl(attachment.url)
}

export function ChatRightTaskDetail({
  task,
  projectName,
  language,
  canPrev,
  canNext,
  onBack,
  onPrev,
  onNext,
}: {
  task: Task
  projectName?: string
  language: Language
  canPrev: boolean
  canNext: boolean
  onBack: () => void
  onPrev: () => void
  onNext: () => void
}) {
  const navigate = useNavigate()
  const { runMutation, busy } = useApp()
  const [commentText, setCommentText] = useState('')
  const [submittingComment, setSubmittingComment] = useState(false)
  const [updatingStatus, setUpdatingStatus] = useState(false)
  const [acknowledging, setAcknowledging] = useState(false)

  useEffect(() => {
    setCommentText('')
  }, [task.id])

  const sortedComments = useMemo(() => (
    task.comments
      .filter((comment) => !comment.deletedAt)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  ), [task.comments])

  const recentHistory = useMemo(() => {
    return [...task.history]
      .sort((left, right) => left.at.localeCompare(right.at))
      .slice(-6)
  }, [task.history])

  const prUrl = task.result?.delivery?.pullRequest?.url?.trim() || ''
  const attachments = task.attachments ?? []
  const hasLinks = Boolean(projectName || prUrl || attachments.length > 0)

  const openInKanban = () => {
    void navigate({
      to: '/kanban' as never,
      params: {} as never,
      search: { projectId: task.projectId, taskId: task.id } as never,
    })
  }

  const handleStatusChange = async (nextStatus: Task['status']) => {
    if (nextStatus === task.status || updatingStatus) return
    setUpdatingStatus(true)
    try {
      await runMutation(() => api.moveTask(task.id, nextStatus))
    } finally {
      setUpdatingStatus(false)
    }
  }

  const handleAcknowledge = async () => {
    if (acknowledging) return
    setAcknowledging(true)
    try {
      await runMutation(() => api.acknowledgeTaskConfirmation(task.id))
    } finally {
      setAcknowledging(false)
    }
  }

  const submitComment = async () => {
    const content = commentText.trim()
    if (!content || submittingComment) return
    setSubmittingComment(true)
    try {
      const response = await runMutation(() => api.addTaskComment(task.id, {
        content,
        idempotencyKey: crypto.randomUUID(),
      }))
      if (response) {
        setCommentText('')
      }
    } finally {
      setSubmittingComment(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-zinc-900 px-2.5 py-2">
        <div className="flex items-center gap-1">
          <SidebarIconButton label={text(language, '返回任务列表', 'Back to tasks')} onClick={onBack}>
            <ArrowLeft className="size-3.5" />
          </SidebarIconButton>
          <span className="font-mono text-[10px] font-medium text-zinc-500">{shortTaskNumber(task.id)}</span>
          <div className="flex-1" />
          <SidebarIconButton
            label={text(language, '上一个任务', 'Previous task')}
            onClick={onPrev}
            disabled={!canPrev}
          >
            <ChevronLeft className="size-4" />
          </SidebarIconButton>
          <SidebarIconButton
            label={text(language, '下一个任务', 'Next task')}
            onClick={onNext}
            disabled={!canNext}
          >
            <ChevronRight className="size-4" />
          </SidebarIconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-subtle px-3 py-3">
        <div className="space-y-3">
          <div>
            <h2 className="break-words text-sm font-semibold leading-5 text-zinc-100">{task.title}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <StatusSelect
                value={task.status}
                disabled={busy || updatingStatus}
                onChange={(next) => void handleStatusChange(next)}
                triggerClassName="h-6 rounded-md border-zinc-800 bg-zinc-950 px-2 text-[11px] [&_span]:text-[11px]"
              />
              {updatingStatus ? <Loader2 className="size-3 animate-spin text-zinc-500" /> : null}
            </div>
          </div>

          {task.needsHumanConfirm ? (
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.07] p-2.5 text-[11px] text-amber-100">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-amber-100">
                    {text(language, 'Agent 正在等待你的确认', 'Agent is waiting for your confirmation')}
                  </p>
                  <p className="mt-1 leading-4 text-amber-100/70">
                    {text(language, '确认后任务将收起待确认状态并继续后续流程。', 'Confirm to clear the pending confirmation and continue.')}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleAcknowledge()}
                    disabled={acknowledging || busy}
                    className="mt-2 inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {acknowledging ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />}
                    {text(language, '确认继续', 'Confirm')}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {hasLinks ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {projectName ? (
                <button
                  type="button"
                  onClick={openInKanban}
                  className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                  title={text(language, '在看板打开', 'Open in Kanban')}
                >
                  <FolderKanban className="size-3 shrink-0" />
                  <span className="truncate">{projectName}</span>
                  <ExternalLink className="size-2.5 shrink-0 opacity-60" />
                </button>
              ) : null}
              {prUrl ? (
                <a
                  href={prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-sky-300 transition-colors hover:border-zinc-700"
                >
                  <GitPullRequest className="size-3 shrink-0" />
                  <span className="truncate">{text(language, '拉取请求', 'Pull request')}</span>
                </a>
              ) : null}
              {attachments.map((attachment) => (
                <a
                  key={attachment.id}
                  href={attachmentHref(attachment)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                >
                  {attachment.kind === 'drive' ? <FileText className="size-3 shrink-0" /> : <Paperclip className="size-3 shrink-0" />}
                  <span className="truncate">{attachment.filename}</span>
                </a>
              ))}
            </div>
          ) : null}

          <div>
            <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              {text(language, '描述', 'Description')}
            </h3>
            {task.description?.trim() ? (
              <TaskCommentMarkdown content={task.description} />
            ) : (
              <p className="text-[11px] text-zinc-600">{text(language, '暂无描述', 'No description')}</p>
            )}
          </div>

          {recentHistory.length > 0 ? (
            <div>
              <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                {text(language, '状态历史', 'Status history')}
              </h3>
              <div className="space-y-1">
                {recentHistory.map((entry) => (
                  <div key={entry.id} className="flex items-center gap-2 text-[11px] text-zinc-500">
                    <span className="size-1 shrink-0 rounded-full bg-zinc-700" />
                    <span className="min-w-0 flex-1 truncate text-zinc-400">
                      {statusLabel(entry.label, language)}
                      {entry.kind === 'assignment' && entry.assignee?.name ? ` · ${entry.assignee.name}` : ''}
                    </span>
                    <span className="shrink-0 text-[10px] text-zinc-600">{formatSidebarTimestamp(entry.at, language)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              <MessageSquare className="size-3" />
              {text(language, '评论', 'Comments')}
              <span className="font-normal tracking-normal text-zinc-600">{sortedComments.length}</span>
            </h3>
            {sortedComments.length === 0 ? (
              <p className="text-[11px] text-zinc-600">{text(language, '还没有评论，发送第一条消息。', 'No comments yet. Start the conversation.')}</p>
            ) : (
              <div className="space-y-2.5">
                {sortedComments.map((comment) => {
                  const authorName = comment.authorName?.trim()
                    || (comment.authorType === 'agent' ? text(language, 'Agent', 'Agent') : text(language, '成员', 'Member'))
                  const initial = authorName.slice(0, 2).toUpperCase()
                  return (
                    <div key={comment.id} className="rounded-lg border border-zinc-900 bg-zinc-950/60 p-2.5">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            'inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold',
                            comment.authorType === 'agent'
                              ? 'bg-violet-500/15 text-violet-200'
                              : 'bg-zinc-800 text-zinc-300',
                          )}
                        >
                          {initial}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-300">{authorName}</span>
                        <span className="shrink-0 text-[10px] text-zinc-600">{formatSidebarTimestamp(comment.createdAt, language)}</span>
                      </div>
                      <TaskCommentMarkdown content={comment.content} />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="shrink-0 border-t border-zinc-900 bg-[#0b0b0d] p-2">
        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 focus-within:border-zinc-700">
          <textarea
            value={commentText}
            onChange={(event) => setCommentText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void submitComment()
              }
            }}
            rows={2}
            placeholder={text(language, '写评论…', 'Write a comment…')}
            className="max-h-32 min-h-[40px] w-full resize-none bg-transparent px-1 py-0.5 text-xs leading-5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="truncate pl-1 text-[10px] text-zinc-600">
              {text(language, '⌘/Ctrl + Enter 发送', '⌘/Ctrl + Enter to send')}
            </span>
            <button
              type="button"
              onClick={() => void submitComment()}
              disabled={!commentText.trim() || submittingComment || busy}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[11px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {submittingComment ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
              {text(language, '发送', 'Send')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
