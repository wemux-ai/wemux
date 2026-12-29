/**
 * [INPUT]: Selected Kanban task, collaboration options, realtime workspace invalidations, and task mutation APIs.
 * [OUTPUT]: Editable task drawer with assignment, execution logs, read-only workspace results, subtasks, and comments, without session controls.
 * [POS]: Kanban task-detail composition root; execution remains delegated to server/worker flows.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
} from '@shared/task-input-limits'
import { sortWorkspaceSessions } from '@shared/task-workspace'
import type { TaskCommentReactionEmoji } from '@shared/task-comment-reaction'
import { TASK_COMMENT_ATTACHMENT_MAX_BYTES, type TaskChatAttachment } from '@shared/task-chat-attachment'
import { MoreHorizontal, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, getAuthHeaders, resolveApiUrl } from '../../lib/api'
import { Button } from '../../components/ui/button'
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from '../../components/ui/drawer'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../components/ui/dropdown-menu'
import { ScrollArea } from '../../components/ui/scroll-area'
import { Textarea } from '../../components/ui/textarea'
import { useApp } from '../../lib/app-provider'
import { useAuth } from '../../lib/auth-context'
import { useProjectWorkspacesData } from '../../lib/use-project-workspaces-data'
import { isTaskAwaitingConfirmation } from '../../lib/runtime-status'
import { getTaskAssigneeOptionId } from '../../lib/project-collaboration-data'
import { shouldShowWorkspaceInUserLists } from '../../lib/workspace-visibility'
import { CreateTaskModal, type CreateTaskFormPayload } from './create-task-modal'
import { TaskDeleteDialog } from './task-detail-panel-dialogs'
import { TaskEnhancementSection } from './task-enhancement-section'
import {
  TaskDetailCommentsSection,
  TaskDetailHero,
  TaskDetailSubtasksSection,
  TaskDetailWorkspaceSection,
  workspacePendingKeyframes,
} from './task-detail-panel-sections'
import { parseTaskAgentActivityStreamEvent, TaskAgentExecutionLog } from './task-agent-execution-log'
import { TaskTimeline } from './task-timeline'
import {
  resolvePreferredExecutorId,
  type TaskDetailPanelProps,
} from './task-detail-panel-helpers'
import type { Task, TaskCommentMention } from '@shared/types'
import type { ApiResponse, TaskAgentActivityRecord, TaskAgentRetrySessionMode, UpdateTaskPayload } from '../../lib/api'

const formatDateTimeInputPart = (value: number) => String(value).padStart(2, '0')

const readFileAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
  reader.onerror = () => reject(reader.error ?? new Error('附件读取失败。'))
  reader.readAsDataURL(file)
})

const toDateTimeLocalInputValue = (value?: string) => {
  if (!value) {
    return ''
  }

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }

  return [
    date.getFullYear(),
    formatDateTimeInputPart(date.getMonth() + 1),
    formatDateTimeInputPart(date.getDate()),
  ].join('-') + `T${formatDateTimeInputPart(date.getHours())}:${formatDateTimeInputPart(date.getMinutes())}`
}

const resolveTaskDateTimeUpdate = (inputValue: string, currentValue?: string) => {
  if (inputValue === toDateTimeLocalInputValue(currentValue)) {
    return undefined
  }

  if (!inputValue.trim()) {
    return null
  }

  const date = new Date(inputValue)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const buildTaskUpdatePayload = (params: {
  task: Task
  taskTitleInput: string
  taskDescriptionInput: string
  taskPriorityInput: Task['priority']
  taskStartedAtInput: string
  taskDueAtInput: string
}): UpdateTaskPayload => {
  const startedAtUpdate = resolveTaskDateTimeUpdate(params.taskStartedAtInput, params.task.startedAt)
  const dueAtUpdate = resolveTaskDateTimeUpdate(params.taskDueAtInput, params.task.dueAt)

  return {
    title: params.taskTitleInput.trim() || undefined,
    description: params.taskDescriptionInput.trim(),
    priority: params.taskPriorityInput,
    ...(startedAtUpdate !== undefined ? { startedAt: startedAtUpdate } : {}),
    ...(dueAtUpdate !== undefined ? { dueAt: dueAtUpdate } : {}),
  }
}

type TaskDraftSnapshot = {
  taskId: string
  title: string
  description: string
  status: Task['status']
  priority: Task['priority']
  startedAtInput: string
  dueAtInput: string
}

const createTaskDraftSnapshot = (task: Task): TaskDraftSnapshot => ({
  taskId: task.id,
  title: task.title,
  description: task.description,
  status: task.status,
  priority: task.priority,
  startedAtInput: toDateTimeLocalInputValue(task.startedAt),
  dueAtInput: toDateTimeLocalInputValue(task.dueAt),
})

const areTaskDraftsEqual = (left: TaskDraftSnapshot, right: TaskDraftSnapshot) => (
  left.taskId === right.taskId
  && left.title === right.title
  && left.description === right.description
  && left.status === right.status
  && left.priority === right.priority
  && left.startedAtInput === right.startedAtInput
  && left.dueAtInput === right.dueAtInput
)

export function TaskDetailPanel({
  project,
  task,
  tasks,
  projectPullRequests,
  projectPullRequestBindings,
  assignees,
  executors,
  open,
  onClose,
  onDelete,
  onTaskUpdate,
  onAssignTask,
  onCreateSubtask,
  busy,
}: TaskDetailPanelProps) {
  const { projectWorkspacesRevision, runMutation, state, setState } = useApp()
  const { user } = useAuth()
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [deleteTaskChecked, setDeleteTaskChecked] = useState(true)
  const [deleteTaskWorkspaces, setDeleteTaskWorkspaces] = useState(false)
  const [showSubtaskCreateModal, setShowSubtaskCreateModal] = useState(false)
  const [taskTitleInput, setTaskTitleInput] = useState(task.title)
  const [taskDescriptionInput, setTaskDescriptionInput] = useState(task.description)
  const [taskStatusInput, setTaskStatusInput] = useState<Task['status']>(task.status)
  const [taskPriorityInput, setTaskPriorityInput] = useState<Task['priority']>(task.priority)
  const [taskStartedAtInput, setTaskStartedAtInput] = useState(toDateTimeLocalInputValue(task.startedAt))
  const [taskDueAtInput, setTaskDueAtInput] = useState(toDateTimeLocalInputValue(task.dueAt))
  const [commentInput, setCommentInput] = useState('')
  const [pendingAgentAssigneeId, setPendingAgentAssigneeId] = useState('')
  const [assignmentHandoffPrompt, setAssignmentHandoffPrompt] = useState('')
  const [assignmentSubmitting, setAssignmentSubmitting] = useState(false)
  const [showAssignedAgentStart, setShowAssignedAgentStart] = useState(false)
  const [assignedAgentStartPrompt, setAssignedAgentStartPrompt] = useState('')
  const [assignedAgentStarting, setAssignedAgentStarting] = useState(false)
  const [agentActivities, setAgentActivities] = useState<TaskAgentActivityRecord[]>([])
  const [agentActivitiesLoading, setAgentActivitiesLoading] = useState(false)
  const [agentActivityActionId, setAgentActivityActionId] = useState('')
  const [agentTranscriptEventId, setAgentTranscriptEventId] = useState('')
  const [agentTranscriptSignals, setAgentTranscriptSignals] = useState<Record<string, string>>({})
  const {
    refreshProjectWorkspaces,
    workspaces,
    workspacesLoading,
  } = useProjectWorkspacesData(open ? task.projectId : '')
  const [taskSaving, setTaskSaving] = useState(false)
  const latestDraftRef = useRef<TaskDraftSnapshot>(createTaskDraftSnapshot(task))
  const savedDraftRef = useRef<TaskDraftSnapshot>(createTaskDraftSnapshot(task))
  const autoSaveTimerRef = useRef<number | null>(null)
  const autoSaveInFlightRef = useRef(false)
  const autoSaveQueuedRef = useRef(false)
  const taskSaveErrorToastIdRef = useRef<string | number | null>(null)
  const projectWorkspacesRevisionRef = useRef(projectWorkspacesRevision)
  const awaitingConfirmation = isTaskAwaitingConfirmation(task)
  const taskBindings = useMemo(
    () => state.taskWorkspaceBindings.filter((binding) => binding.taskId === task.id && binding.status === 'active'),
    [state.taskWorkspaceBindings, task.id],
  )
  const taskSessions = useMemo(
    () => {
      const workspaceIds = new Set(taskBindings.map((binding) => binding.workspaceId))
      return sortWorkspaceSessions(
        state.workspaceSessions.filter((session) => workspaceIds.has(session.workspaceId)),
      )
    },
    [state.workspaceSessions, taskBindings],
  )
  const primarySession = useMemo(() => taskSessions[0] ?? null, [taskSessions])
  const workspaceOptions = useMemo(
    () => workspaces.filter((workspace) => shouldShowWorkspaceInUserLists(
      workspace,
      taskBindings.some((binding) => binding.workspaceId === workspace.id),
    )),
    [taskBindings, workspaces],
  )
  const preferredExecutorId = useMemo(
    () => resolvePreferredExecutorId({
      project,
      taskExecutorId: primarySession?.executorNodeId,
      workspaces: workspaceOptions,
      executors,
    }),
    [executors, primarySession?.executorNodeId, project, workspaceOptions],
  )
  const preferredExecutorName = useMemo(
    () => executors.find((executor) => executor.executorId === preferredExecutorId)?.name ?? '未选择节点',
    [executors, preferredExecutorId],
  )
  const pendingConfirmationWorkspace = useMemo(
    () => (awaitingConfirmation && primarySession?.workspaceId
      ? workspaceOptions.find((workspace) => workspace.id === primarySession.workspaceId) ?? null
      : null),
    [awaitingConfirmation, primarySession?.workspaceId, workspaceOptions],
  )
  const childTasks = useMemo(
    () => tasks.filter((item) => item.parentTaskId === task.id),
    [task.id, tasks],
  )
  const pendingAgentAssignee = useMemo(
    () => assignees.find((assignee) => (
      assignee.id === pendingAgentAssigneeId
      && assignee.kind === 'agent'
    )) ?? null,
    [assignees, pendingAgentAssigneeId],
  )
  const taskDirty = useMemo(() => (
    (taskTitleInput.trim() || '') !== (task.title.trim() || '')
      || taskDescriptionInput.trim() !== task.description.trim()
      || taskStatusInput !== task.status
      || taskPriorityInput !== task.priority
      || taskStartedAtInput !== toDateTimeLocalInputValue(task.startedAt)
      || taskDueAtInput !== toDateTimeLocalInputValue(task.dueAt)
  ), [task.description, task.dueAt, task.priority, task.startedAt, task.status, task.title, taskDescriptionInput, taskDueAtInput, taskPriorityInput, taskStartedAtInput, taskStatusInput, taskTitleInput])
  const boundWorkspaces = useMemo(
    () => workspaceOptions
      .filter((workspace) => workspace.status !== 'archived')
      .filter((workspace) => taskBindings.some((binding) => binding.workspaceId === workspace.id))
      .sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()),
    [taskBindings, workspaceOptions],
  )

  useEffect(() => {
    if (!open) {
      projectWorkspacesRevisionRef.current = projectWorkspacesRevision
      return
    }
  }, [open, projectWorkspacesRevision, task.id, task.projectId])

  useEffect(() => {
    if (!open || projectWorkspacesRevisionRef.current === projectWorkspacesRevision) {
      return
    }

    projectWorkspacesRevisionRef.current = projectWorkspacesRevision
    const refreshTimer = window.setTimeout(() => {
      void refreshProjectWorkspaces(true)
    }, 120)

    return () => window.clearTimeout(refreshTimer)
  }, [open, projectWorkspacesRevision, refreshProjectWorkspaces, task.projectId])

  useEffect(() => {
    if (!open) return

    let cancelled = false
    let reconnectTimer: number | undefined
    let abortController: AbortController | undefined
    let pageHidden = false
    const handlePageHide = () => {
      pageHidden = true
      abortController?.abort()
    }
    window.addEventListener('pagehide', handlePageHide)
    const refresh = async (showLoading = false) => {
      if (showLoading) setAgentActivitiesLoading(true)
      try {
        const response = await api.getTaskAgentActivities(task.id)
        if (!cancelled) setAgentActivities(response.activities)
      } catch {
        if (!cancelled) setAgentActivities([])
      } finally {
        if (!cancelled && showLoading) setAgentActivitiesLoading(false)
      }
    }

    const connect = async () => {
      if (pageHidden) return
      abortController = new AbortController()
      try {
        const response = await fetch(resolveApiUrl(`/api/tasks/${task.id}/agent-activities/stream`), {
          headers: getAuthHeaders(),
          signal: abortController.signal,
        })
        if (!response.ok || !response.body) throw new Error(`Bot activity stream failed: ${response.status}`)
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (!cancelled) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const events = buffer.split('\n\n')
          buffer = events.pop() ?? ''
          for (const eventBlock of events) {
            const event = parseTaskAgentActivityStreamEvent(eventBlock)
            if (event?.event === 'activity') void refresh()
            if (event?.event === 'transcript' && typeof event.data.eventId === 'string') {
              void refresh()
              setAgentTranscriptSignals((current) => ({
                ...current,
                [event.data.eventId as string]: typeof event.data.updatedAt === 'string'
                  ? event.data.updatedAt
                  : new Date().toISOString(),
              }))
            }
          }
        }
      } catch {
        // Reconnect below unless the drawer intentionally closed the stream.
      }
      if (!cancelled && !pageHidden) reconnectTimer = window.setTimeout(() => void connect(), 1_500)
    }

    setAgentActivities([])
    setAgentTranscriptEventId('')
    setAgentTranscriptSignals({})
    void refresh(true)
    void connect()
    return () => {
      cancelled = true
      window.removeEventListener('pagehide', handlePageHide)
      abortController?.abort()
      if (reconnectTimer) window.clearTimeout(reconnectTimer)
    }
  }, [open, task.id])

  useEffect(() => {
    if (!open) {
      return
    }

    const nextSavedDraft = createTaskDraftSnapshot(task)
    const isNewTask = latestDraftRef.current.taskId !== task.id
    const hasPendingLocalChanges = !areTaskDraftsEqual(latestDraftRef.current, savedDraftRef.current)

    savedDraftRef.current = nextSavedDraft

    if (isNewTask || (!taskSaving && !hasPendingLocalChanges)) {
      setTaskTitleInput(nextSavedDraft.title)
      setTaskDescriptionInput(nextSavedDraft.description)
      setTaskStatusInput(nextSavedDraft.status)
      setTaskPriorityInput(nextSavedDraft.priority)
      setTaskStartedAtInput(nextSavedDraft.startedAtInput)
      setTaskDueAtInput(nextSavedDraft.dueAtInput)
      latestDraftRef.current = nextSavedDraft
    }

    if (isNewTask) {
      autoSaveQueuedRef.current = false
      autoSaveInFlightRef.current = false
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      setTaskSaving(false)
    }
  }, [open, task.description, task.dueAt, task.id, task.priority, task.startedAt, task.status, task.title, taskSaving])

  useEffect(() => () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!showDeleteConfirm) {
      return
    }

    setDeleteTaskChecked(true)
    setDeleteTaskWorkspaces(false)
  }, [showDeleteConfirm])

  const handleSubmitComment = async (payload: {
    parentCommentId?: string
    mentions: Array<Pick<TaskCommentMention, 'targetType' | 'targetId'>>
    attachments: TaskChatAttachment[]
  }) => {
    if (!commentInput.trim() && payload.attachments.length === 0) {
      return false
    }

    const response = await runMutation(() => api.addTaskComment(task.id, {
      content: commentInput.trim(),
      parentCommentId: payload.parentCommentId,
      mentions: payload.mentions,
      attachments: payload.attachments,
      idempotencyKey: crypto.randomUUID(),
    }))
    if (!response) return false

    const nextTask = response?.state.tasks.find((item) => item.id === task.id)
    if (nextTask) {
      onTaskUpdate(nextTask)
    }
    const blocked = response.commentDispatches.filter((outcome) => outcome.status === 'blocked')
    if (blocked.length > 0) {
      toast.warning(blocked.map((outcome) => outcome.message).filter(Boolean).join('；') || '部分 Mention 未能触发。')
    }
    setCommentInput('')
    return true
  }

  const handleEditComment = async (payload: {
    commentId: string
    content: string
    mentions: Array<Pick<TaskCommentMention, 'targetType' | 'targetId'>>
    attachments: TaskChatAttachment[]
  }) => {
    const response = await runMutation(() => api.updateTaskComment(task.id, payload.commentId, {
      content: payload.content.trim(),
      mentions: payload.mentions,
      attachments: payload.attachments,
    }))
    if (!response) return false

    const nextTask = response.state.tasks.find((item) => item.id === task.id)
    if (nextTask) {
      onTaskUpdate(nextTask)
    }
    return true
  }

  const handleDeleteComment = async (commentId: string) => {
    const response = await runMutation(() => api.deleteTaskComment(task.id, commentId))
    if (!response) return false

    const nextTask = response.state.tasks.find((item) => item.id === task.id)
    if (nextTask) {
      onTaskUpdate(nextTask)
    }
    return true
  }

  const handleCommentReaction = async (commentId: string, emoji: TaskCommentReactionEmoji, active: boolean) => {
    const response = await runMutation(() => api.setTaskCommentReaction(task.id, commentId, { emoji, active }))
    if (!response) return false

    const nextTask = response.state.tasks.find((item) => item.id === task.id)
    if (nextTask) {
      onTaskUpdate(nextTask)
    }
    return true
  }

  const handleCommentResolution = async (commentId: string, resolved: boolean) => {
    const response = await runMutation(() => api.setTaskCommentResolution(task.id, commentId, { resolved }))
    if (!response) return false

    const nextTask = response.state.tasks.find((item) => item.id === task.id)
    if (nextTask) onTaskUpdate(nextTask)
    return true
  }

  const handleSubscriberChange = async (userId: string, subscribed: boolean) => {
    const response = await runMutation(() => api.setTaskSubscriber(task.id, { userId, subscribed }))
    if (!response) return false

    const nextTask = response.state.tasks.find((item) => item.id === task.id)
    if (nextTask) {
      onTaskUpdate(nextTask)
    }
    return true
  }

  const handleCommentAttachmentUpload = async (file: File) => {
    if (file.size > TASK_COMMENT_ATTACHMENT_MAX_BYTES) {
      toast.error('单个附件不能超过 20MB。')
      return null
    }

    try {
      const fileBase64 = await readFileAsDataUrl(file)
      return await api.uploadTaskCommentAttachment(task.id, fileBase64, file.name, file.type || undefined)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '附件上传失败。')
      return null
    }
  }

  const handleTaskAssigneeChange = (assigneeId?: string) => {
    const assignee = assignees.find((item) => item.id === assigneeId)
    if (assignee?.kind === 'agent' && assignee.id !== getTaskAssigneeOptionId(task)) {
      setPendingAgentAssigneeId(assignee.id)
      setAssignmentHandoffPrompt('')
      return
    }

    void onAssignTask(task.id, assigneeId)
  }

  const handleConfirmAgentAssignment = async (startMode: 'now' | 'parked') => {
    if (!pendingAgentAssigneeId || assignmentSubmitting) return

    setAssignmentSubmitting(true)
    try {
      const response = await onAssignTask(task.id, pendingAgentAssigneeId, {
        startMode: task.status === 'backlog' ? 'parked' : startMode,
        handoffPrompt: startMode === 'now' ? assignmentHandoffPrompt.trim() || undefined : undefined,
        idempotencyKey: crypto.randomUUID(),
      })
      if (response) {
        setPendingAgentAssigneeId('')
        setAssignmentHandoffPrompt('')
      }
    } finally {
      setAssignmentSubmitting(false)
    }
  }

  const handleCancelAgentActivity = async (eventId: string) => {
    if (agentActivityActionId) return
    setAgentActivityActionId(eventId)
    try {
      const response = await api.cancelTaskAgentActivity(task.id, eventId)
      setAgentActivities(response.activities)
      toast.success('已取消 Bot 执行。')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '取消 Bot 执行失败。')
    } finally {
      setAgentActivityActionId('')
    }
  }

  const handleStartAssignedAgent = async () => {
    if (!task.assigneeAgentId || assignedAgentStarting) return
    setAssignedAgentStarting(true)
    try {
      const response = await api.startTaskAssignedAgent(task.id, {
        handoffPrompt: assignedAgentStartPrompt.trim() || undefined,
        idempotencyKey: crypto.randomUUID(),
      })
      setAgentActivities(response.activities)
      setShowAssignedAgentStart(false)
      setAssignedAgentStartPrompt('')
      toast.success(response.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '启动 Bot 失败。')
    } finally {
      setAssignedAgentStarting(false)
    }
  }

  const handleRetryAgentActivity = async (eventId: string, sessionMode: TaskAgentRetrySessionMode) => {
    if (agentActivityActionId) return false
    setAgentActivityActionId(eventId)
    try {
      const response = await api.retryTaskAgentActivity(task.id, eventId, sessionMode)
      setAgentActivities(response.activities)
      toast.success('已重新加入 Bot 队列。')
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重试 Bot 执行失败。')
      return false
    } finally {
      setAgentActivityActionId('')
    }
  }

  const handleCreateSubtaskFromModal = async (payload: CreateTaskFormPayload) => {
    await onCreateSubtask(task.id, {
      ...payload,
      projectId: task.projectId,
      parentTaskId: task.id,
      requirementType: 'task',
    })
    return true
  }

  const syncTaskInputsFromTask = (nextTask: Task) => {
    const nextDraft = createTaskDraftSnapshot(nextTask)
    setTaskTitleInput(nextDraft.title)
    setTaskDescriptionInput(nextDraft.description)
    setTaskStatusInput(nextDraft.status)
    setTaskPriorityInput(nextDraft.priority)
    setTaskStartedAtInput(nextDraft.startedAtInput)
    setTaskDueAtInput(nextDraft.dueAtInput)
    latestDraftRef.current = nextDraft
  }

  const applyTaskSaveResponse = (response: ApiResponse, taskId: string) => {
    const nextTask = response.state.tasks.find((item) => item.id === taskId)
    if (!nextTask) {
      return
    }

    setState(response.state)
    onTaskUpdate(nextTask)
    savedDraftRef.current = createTaskDraftSnapshot(nextTask)
  }

  const saveTaskDraft = async () => {
    if (autoSaveInFlightRef.current) {
      autoSaveQueuedRef.current = true
      return
    }

    const latestDraft = latestDraftRef.current
    const savedDraft = savedDraftRef.current
    if (latestDraft.taskId !== task.id || !open) {
      return
    }
    const draftAtSaveStart = { ...latestDraft }

    const statusChanged = latestDraft.status !== savedDraft.status
    const contentChanged = (
      latestDraft.title.trim() !== savedDraft.title.trim()
      || latestDraft.description.trim() !== savedDraft.description.trim()
      || latestDraft.priority !== savedDraft.priority
      || latestDraft.startedAtInput !== savedDraft.startedAtInput
      || latestDraft.dueAtInput !== savedDraft.dueAtInput
    )

    if (!statusChanged && !contentChanged) {
      return
    }

    autoSaveInFlightRef.current = true
    autoSaveQueuedRef.current = false
    setTaskSaving(true)
    let finalSavedTask: Task | null = null

    try {
      if (statusChanged) {
        const moveResponse = await api.moveTask(task.id, latestDraft.status)
        const movedTask = moveResponse.state.tasks.find((item) => item.id === task.id) ?? null
        if (movedTask) {
          finalSavedTask = movedTask
          applyTaskSaveResponse(moveResponse, task.id)
        }
      }

      if (contentChanged) {
        const updatePayload = buildTaskUpdatePayload({
          task,
          taskTitleInput: latestDraft.title,
          taskDescriptionInput: latestDraft.description,
          taskPriorityInput: latestDraft.priority,
          taskStartedAtInput: latestDraft.startedAtInput,
          taskDueAtInput: latestDraft.dueAtInput,
        })
        const updateResponse = await api.updateTask(task.id, updatePayload)
        const updatedTask = updateResponse.state.tasks.find((item) => item.id === task.id) ?? null
        if (updatedTask) {
          finalSavedTask = updatedTask
          applyTaskSaveResponse(updateResponse, task.id)
        }
      }

      if (finalSavedTask && areTaskDraftsEqual(latestDraftRef.current, draftAtSaveStart)) {
        syncTaskInputsFromTask(finalSavedTask)
      }

      taskSaveErrorToastIdRef.current = null
    } catch (error) {
      const message = error instanceof Error ? error.message : '自动保存失败'
      if (taskSaveErrorToastIdRef.current !== message) {
        toast.error(message)
        taskSaveErrorToastIdRef.current = message
      }
    } finally {
      autoSaveInFlightRef.current = false
      setTaskSaving(false)

      if (autoSaveQueuedRef.current) {
        void saveTaskDraft()
      }
    }
  }

  useEffect(() => {
    latestDraftRef.current = {
      taskId: task.id,
      title: taskTitleInput,
      description: taskDescriptionInput,
      status: taskStatusInput,
      priority: taskPriorityInput,
      startedAtInput: taskStartedAtInput,
      dueAtInput: taskDueAtInput,
    }

    if (!open || !taskDirty) {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      return
    }

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
    }

    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null
      void saveTaskDraft()
    }, 600)

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
    }
  }, [open, task.id, taskDescriptionInput, taskDirty, taskDueAtInput, taskPriorityInput, taskStartedAtInput, taskStatusInput, taskTitleInput])

  const handleConfirmDelete = async () => {
    await onDelete({
      deleteTask: deleteTaskChecked,
      deleteTaskWorkspaces,
    })
    setShowDeleteConfirm(false)

    if (deleteTaskChecked) {
      onClose()
    }
  }

  return (
    <Drawer open={open} onOpenChange={(isOpen) => !isOpen && onClose()} direction="right" modal={false}>
      <DrawerContent
        overlayClassName="pointer-events-none bg-transparent backdrop-blur-none"
        className="dark data-[vaul-drawer-direction=right]:max-w-[456px] border-l !border-zinc-900 bg-[#0c0c0e] text-zinc-100 shadow-[-12px_0_28px_rgba(0,0,0,0.28)] backdrop-blur-none"
      >
        <DrawerTitle className="sr-only">任务详情</DrawerTitle>
        <DrawerDescription className="sr-only">查看任务详情、执行结果、子任务和评论。</DrawerDescription>
        <style>{workspacePendingKeyframes}</style>

        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-800/40 px-4 py-3">
            <div className="flex min-w-0 items-center">
              <span className="shrink-0 rounded-md bg-zinc-800/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">
                VMX-{task.id.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || 'TASK'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="任务操作"
                    className="h-7 w-7 rounded-md text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem
                    onSelect={() => setShowDeleteConfirm(true)}
                    disabled={busy}
                    className="text-rose-300 focus:text-rose-200"
                  >
                    <Trash2 className="h-4 w-4" />
                    删除任务
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DrawerClose asChild>
                <Button
                  autoFocus
                  variant="ghost"
                  size="icon"
                  aria-label="关闭任务详情面板"
                  className="h-7 w-7 rounded-md text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </DrawerClose>
            </div>
          </div>

          <div className="min-h-0 flex-1 bg-[#0c0c0e]">
            <ScrollArea className="h-full">
                <div className="space-y-6 px-5 py-5">
                  <TaskDetailHero
                    task={task}
                    taskTitleInput={taskTitleInput}
                    taskDescriptionInput={taskDescriptionInput}
                    taskStatusInput={taskStatusInput}
                    taskPriorityInput={taskPriorityInput}
                    taskStartedAtInput={taskStartedAtInput}
                    taskDueAtInput={taskDueAtInput}
                    currentUserId={user?.id}
                    pendingConfirmationWorkspaceName={pendingConfirmationWorkspace?.name}
                    awaitingConfirmation={awaitingConfirmation}
                    onAssignTask={handleTaskAssigneeChange}
                    onTitleChange={(value) => setTaskTitleInput(value.slice(0, TASK_TITLE_MAX_LENGTH))}
                    onDescriptionChange={(value) => setTaskDescriptionInput(value.slice(0, TASK_DESCRIPTION_MAX_LENGTH))}
                    onStatusChange={setTaskStatusInput}
                    onPriorityChange={setTaskPriorityInput}
                    onStartedAtChange={setTaskStartedAtInput}
                    onDueAtChange={setTaskDueAtInput}
                    onSubscriberChange={handleSubscriberChange}
                    assignees={assignees}
                    busy={busy}
                  />

                  <TaskTimeline
                    task={task}
                    activities={agentActivities}
                    workspaces={boundWorkspaces}
                    loading={agentActivitiesLoading || workspacesLoading}
                    onOpenAgentActivity={setAgentTranscriptEventId}
                  />

                  <TaskAgentExecutionLog
                    taskId={task.id}
                    activities={agentActivities}
                    loading={agentActivitiesLoading}
                    actionEventId={agentActivityActionId}
                    transcriptEventId={agentTranscriptEventId}
                    transcriptSignals={agentTranscriptSignals}
                    canStartAssignedAgent={Boolean(task.assigneeAgentId) && task.status !== 'backlog'}
                    startAssignedAgentDisabled={busy || assignedAgentStarting}
                    onStartAssignedAgent={() => setShowAssignedAgentStart(true)}
                    onCancel={(eventId) => void handleCancelAgentActivity(eventId)}
                    onRetry={handleRetryAgentActivity}
                    onTranscriptEventIdChange={setAgentTranscriptEventId}
                  />

                  <TaskDetailWorkspaceSection
                    project={project}
                    task={task}
                    projectPullRequests={projectPullRequests}
                    projectPullRequestBindings={projectPullRequestBindings}
                    taskBindings={taskBindings}
                    executors={executors}
                    preferredExecutorName={preferredExecutorName}
                    workspaces={boundWorkspaces}
                    workspaceSessions={taskSessions}
                    pendingConfirmationWorkspaceId={pendingConfirmationWorkspace?.id}
                    loading={workspacesLoading}
                  />

                  <TaskDetailSubtasksSection
                    childTasks={childTasks}
                    busy={busy}
                    onCreate={() => setShowSubtaskCreateModal(true)}
                  />

                  <TaskDetailCommentsSection
                    taskId={task.id}
                    comments={task.comments}
                    agentActivities={agentActivities}
                    currentUserId={user?.id}
                    commentInput={commentInput}
                    mentionOptions={assignees}
                    busy={busy}
                    onCommentChange={setCommentInput}
                    onCommentSubmit={handleSubmitComment}
                    onCommentEdit={handleEditComment}
                    onCommentDelete={handleDeleteComment}
                    onCommentReaction={handleCommentReaction}
                    onCommentResolution={handleCommentResolution}
                    onCommentAttachmentUpload={handleCommentAttachmentUpload}
                    onOpenAgentActivity={setAgentTranscriptEventId}
                  />

                  <TaskEnhancementSection
                    taskId={task.id}
                    projectId={task.projectId}
                    currentUserId={user?.id}
                    initialReactions={task.reactions}
                    initialAttachments={task.attachments}
                  />
                </div>
              </ScrollArea>
          </div>

          <CreateTaskModal
            open={showSubtaskCreateModal}
            onOpenChange={setShowSubtaskCreateModal}
            project={project}
            projects={project ? [project] : []}
            assignees={assignees}
            onCreate={handleCreateSubtaskFromModal}
            busy={busy}
            initialProjectId={task.projectId}
            projectLocked
            initialRequirementType="task"
            initialPriority="none"
            initialAssigneeId={getTaskAssigneeOptionId(task)}
            initialAcceptanceCriteria={task.acceptanceCriteria}
            parentTask={task}
            draftScope={`subtask:${task.id}`}
          />

          <Dialog
            open={Boolean(pendingAgentAssignee)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen && !assignmentSubmitting) {
                setPendingAgentAssigneeId('')
                setAssignmentHandoffPrompt('')
              }
            }}
          >
            <DialogContent className="max-w-md border-zinc-800 bg-[#09090b] text-zinc-100">
              <DialogBody className="space-y-3">
              <DialogTitle className="text-sm font-semibold">指派给 {pendingAgentAssignee?.name}</DialogTitle>
              <DialogDescription className="text-xs text-zinc-500">
                {task.status === 'backlog'
                  ? 'Backlog 任务只保存负责人，移出 Backlog 后才会启动 Bot。'
                  : '可以立即启动 Bot，也可以先只保存负责人。'}
              </DialogDescription>

              {task.status !== 'backlog' ? (
                <Textarea
                  value={assignmentHandoffPrompt}
                  onChange={(event) => setAssignmentHandoffPrompt(event.target.value.slice(0, 4000))}
                  placeholder="给 Bot 的补充指令（可选）"
                  className="min-h-[96px] resize-y border-zinc-800 bg-zinc-950 text-sm text-zinc-200 placeholder:text-zinc-600"
                />
              ) : null}

              <div className="flex justify-end gap-2">
                {task.status !== 'backlog' ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={assignmentSubmitting || busy}
                    onClick={() => void handleConfirmAgentAssignment('parked')}
                    className="h-8 border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-300 hover:bg-zinc-900"
                  >
                    仅指派
                  </Button>
                ) : null}
                <Button
                  type="button"
                  disabled={assignmentSubmitting || busy}
                  onClick={() => void handleConfirmAgentAssignment(task.status === 'backlog' ? 'parked' : 'now')}
                  className="h-8 bg-zinc-100 px-3 text-xs text-zinc-950 hover:bg-zinc-200"
                >
                  {task.status === 'backlog' ? '保存负责人' : '指派并启动'}
                </Button>
              </div>
              </DialogBody>
            </DialogContent>
          </Dialog>

          <Dialog
            open={showAssignedAgentStart}
            onOpenChange={(nextOpen) => {
              if (!assignedAgentStarting) {
                setShowAssignedAgentStart(nextOpen)
                if (!nextOpen) setAssignedAgentStartPrompt('')
              }
            }}
          >
            <DialogContent className="max-w-md border-zinc-800 bg-[#09090b] text-zinc-100">
              <DialogBody className="space-y-3">
              <DialogTitle className="text-sm font-semibold">启动已指派的 Bot</DialogTitle>
              <DialogDescription className="text-xs text-zinc-500">
                不改变任务负责人，为当前任务创建一轮新的 Bot 执行。
              </DialogDescription>
              <Textarea
                value={assignedAgentStartPrompt}
                onChange={(event) => setAssignedAgentStartPrompt(event.target.value.slice(0, 4000))}
                placeholder="给本轮 Bot 的补充指令（可选）"
                className="min-h-[96px] resize-y border-zinc-800 bg-zinc-950 text-sm text-zinc-200 placeholder:text-zinc-600"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={assignedAgentStarting}
                  onClick={() => setShowAssignedAgentStart(false)}
                  className="h-8 border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-300 hover:bg-zinc-900"
                >
                  取消
                </Button>
                <Button
                  type="button"
                  disabled={assignedAgentStarting || busy}
                  onClick={() => void handleStartAssignedAgent()}
                  className="h-8 bg-zinc-100 px-3 text-xs text-zinc-950 hover:bg-zinc-200"
                >
                  {assignedAgentStarting ? '正在启动…' : '启动 Bot'}
                </Button>
              </div>
              </DialogBody>
            </DialogContent>
          </Dialog>

          <TaskDeleteDialog
            open={showDeleteConfirm}
            onOpenChange={setShowDeleteConfirm}
            deleteTaskChecked={deleteTaskChecked}
            deleteTaskWorkspaces={deleteTaskWorkspaces}
            busy={busy}
            onDeleteTaskChange={setDeleteTaskChecked}
            onDeleteTaskWorkspacesChange={setDeleteTaskWorkspaces}
            onSubmit={() => void handleConfirmDelete()}
          />
        </div>
      </DrawerContent>
    </Drawer>
  )
}
