// [INPUT]: Agent Chat timeline / messages / tasks / Drive 文件与文档审批记录
// [OUTPUT]: 右侧栏“主页/任务”“文档”两个面板的纯投影：待处理事项、相关任务分组、文档筛选与审批分组
// [POS]: `/chat` 右侧栏纯数据模型；不依赖 React 或网络，便于 node:test 覆盖
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ChatTimelineInteraction } from '@shared/timeline'
import type {
  DocumentApprovalView,
  DriveFileRecord,
  Task,
  TaskProposal,
} from '@shared/types'
import type { Language } from '../../../lib/i18n'
import { isTaskAwaitingConfirmation } from '../../../lib/runtime-status'
import type { ChatBubbleMessage, ChatTimelineEntry } from '../chat-route-types'

export type SidebarTaskProposal = {
  messageId: string
  proposal: TaskProposal
}

export const collectPendingInteractions = (entries: ChatTimelineEntry[]): ChatTimelineInteraction[] => {
  const seen = new Set<string>()
  const result: ChatTimelineInteraction[] = []
  for (const entry of entries) {
    if (entry.kind !== 'interaction') continue
    const interaction = entry.interaction
    if (interaction.status !== 'pending') continue
    if (seen.has(interaction.id)) continue
    seen.add(interaction.id)
    result.push(interaction)
  }
  return result
}

export const collectPendingTaskProposals = (messages: ChatBubbleMessage[]): SidebarTaskProposal[] => {
  const seen = new Set<string>()
  const result: SidebarTaskProposal[] = []
  for (const message of messages) {
    const proposal = message.taskProposal
    if (!proposal || message.streaming) continue
    if (seen.has(proposal.id)) continue
    seen.add(proposal.id)
    result.push({ messageId: message.id, proposal })
  }
  return result
}

export const isTaskRelevantToChat = (
  task: Task,
  params: { agentId?: string; userId?: string },
): boolean => {
  const agentId = params.agentId?.trim()
  const userId = params.userId?.trim()
  const ids = [agentId, userId].filter((value): value is string => Boolean(value))
  if (ids.length === 0) {
    return true
  }
  if (task.assigneeAgentId && ids.includes(task.assigneeAgentId)) return true
  if (task.assigneeId && ids.includes(task.assigneeId)) return true
  if (task.createdBy?.id && ids.includes(task.createdBy.id)) return true
  if (userId && task.subscriberIds?.includes(userId)) return true
  return false
}

const sortByUpdatedAtDesc = <T extends { updatedAt: string }>(items: T[]): T[] => {
  return [...items].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export const filterTasksForChatSidebar = (
  tasks: Task[],
  params: { agentId?: string; userId?: string },
): Task[] => {
  return sortByUpdatedAtDesc(tasks.filter((task) => isTaskRelevantToChat(task, params)))
}

export type TaskGroupKey = 'active' | 'todo' | 'done'

export type TaskStatusGroup = {
  key: TaskGroupKey
  tasks: Task[]
}

export const groupTasksForSidebar = (tasks: Task[]): {
  needsYou: Task[]
  groups: TaskStatusGroup[]
} => {
  const needsYou: Task[] = []
  const active: Task[] = []
  const todo: Task[] = []
  const done: Task[] = []

  for (const task of tasks) {
    if (isTaskAwaitingConfirmation(task)) {
      needsYou.push(task)
      continue
    }
    if (task.status === 'in_progress' || task.status === 'in_review' || task.status === 'blocked') {
      active.push(task)
    } else if (task.status === 'done' || task.status === 'cancelled') {
      done.push(task)
    } else {
      todo.push(task)
    }
  }

  const allGroups: TaskStatusGroup[] = [
    { key: 'active', tasks: sortByUpdatedAtDesc(active) },
    { key: 'todo', tasks: sortByUpdatedAtDesc(todo) },
    { key: 'done', tasks: sortByUpdatedAtDesc(done) },
  ]
  const groups = allGroups.filter((group) => group.tasks.length > 0)

  return {
    needsYou: sortByUpdatedAtDesc(needsYou),
    groups,
  }
}

export const flattenGroupedTasksForNavigation = (tasks: Task[]): Task[] => {
  const grouped = groupTasksForSidebar(tasks)
  return [
    ...grouped.needsYou,
    ...grouped.groups.flatMap((group) => group.tasks),
  ]
}

export const shortTaskNumber = (taskId: string): string => {
  const compact = taskId.replace(/[^a-zA-Z0-9]/g, '')
  return `#${(compact.slice(0, 6) || 'TASK').toUpperCase()}`
}

export const isTextDocumentFile = (file: DriveFileRecord): boolean => {
  if (file.fileType !== 'file' || file.deletedAt) {
    return false
  }
  if (file.contentType === 'document' || file.contentType === 'code') {
    return true
  }
  if (file.mimeType?.startsWith('text/')) {
    return true
  }
  return /\.(md|markdown|txt|json|csv|ts|tsx|js|jsx|py|go|rs|java|c|cpp|sh|yaml|yml|toml|html?)$/i.test(file.name)
}

export const filterTextDocuments = (files: DriveFileRecord[]): DriveFileRecord[] => {
  return files
    .filter(isTextDocumentFile)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export type DocumentApprovalBuckets = {
  pendingForMe: DocumentApprovalView[]
  awaitingOthers: DocumentApprovalView[]
  submittedByMe: DocumentApprovalView[]
  reviewedByMe: DocumentApprovalView[]
}

const sortApprovals = (items: DocumentApprovalView[]): DocumentApprovalView[] => {
  return [...items].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export const splitDocumentApprovals = (
  approvals: DocumentApprovalView[],
  userId?: string,
): DocumentApprovalBuckets => {
  const currentUserId = userId?.trim() ?? ''
  if (!currentUserId) {
    return { pendingForMe: [], awaitingOthers: [], submittedByMe: [], reviewedByMe: [] }
  }
  return {
    pendingForMe: sortApprovals(approvals.filter((item) => (
      item.status === 'pending' && item.approverId === currentUserId
    ))),
    awaitingOthers: sortApprovals(approvals.filter((item) => (
      item.status === 'pending' && item.requestedBy === currentUserId && item.approverId !== currentUserId
    ))),
    submittedByMe: sortApprovals(approvals.filter((item) => item.requestedBy === currentUserId)),
    reviewedByMe: sortApprovals(approvals.filter((item) => (
      item.approverId === currentUserId && item.status !== 'pending'
    ))),
  }
}

export const upsertApprovalView = (
  approvals: DocumentApprovalView[],
  next: DocumentApprovalView,
): DocumentApprovalView[] => {
  const existingIndex = approvals.findIndex((item) => item.id === next.id)
  if (existingIndex === -1) {
    return [next, ...approvals]
  }
  return approvals.map((item) => (item.id === next.id ? next : item))
}

export const formatSidebarTimestamp = (iso: string | undefined, language: Language): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return date.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

export const documentApprovalStatusLabel = (
  status: DocumentApprovalView['status'],
  language: Language,
): string => {
  switch (status) {
    case 'approved':
      return language === 'zh' ? '已通过' : 'Approved'
    case 'rejected':
      return language === 'zh' ? '已拒绝' : 'Rejected'
    case 'cancelled':
      return language === 'zh' ? '已取消' : 'Cancelled'
    default:
      return language === 'zh' ? '待审批' : 'Pending'
  }
}
