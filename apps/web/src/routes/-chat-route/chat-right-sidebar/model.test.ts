import assert from 'node:assert/strict'
import test from 'node:test'
import type { DocumentApprovalView, DriveFileRecord, Task, TaskProposal } from '@shared/types'
import type { ChatBubbleMessage, ChatTimelineEntry } from '../chat-route-types'
import {
  collectPendingInteractions,
  collectPendingTaskProposals,
  filterTasksForChatSidebar,
  filterTextDocuments,
  flattenGroupedTasksForNavigation,
  groupTasksForSidebar,
  isTaskRelevantToChat,
  shortTaskNumber,
  splitDocumentApprovals,
  upsertApprovalView,
} from './model'

const now = '2026-12-18T00:00:00.000Z'

const createTask = (overrides: Partial<Task>): Task => ({
  id: 'task-1',
  projectId: 'project-1',
  title: 'Task',
  description: '',
  status: 'todo',
  priority: 'medium',
  retryCount: 0,
  agentType: 'OpenCode',
  executionMode: 'auto',
  agentManaged: 'none',
  needsHumanConfirm: false,
  agentRunningStatus: 'idle',
  currentStep: '',
  executionHistory: [],
  comments: [],
  toolCalls: [],
  logs: [],
  history: [],
  orchestration: [],
  validationChecks: [],
  createdAt: now,
  updatedAt: now,
  ...overrides,
})

const createDriveFile = (overrides: Partial<DriveFileRecord>): DriveFileRecord => ({
  id: 'file-1',
  workspaceId: null,
  parentId: null,
  name: 'notes.md',
  fileType: 'file',
  mimeType: 'text/markdown',
  sizeBytes: 10,
  s3Key: 'key',
  thumbnailS3Key: null,
  contentType: 'document',
  searchText: null,
  version: 1,
  visibility: 'private',
  deletedAt: null,
  createdBy: 'user-1',
  createdAt: now,
  updatedAt: now,
  ...overrides,
})

const createApproval = (overrides: Partial<DocumentApprovalView>): DocumentApprovalView => ({
  id: 'approval-1',
  fileId: 'file-1',
  workspaceId: null,
  fileName: 'notes.md',
  requestedBy: 'user-1',
  requestedByName: 'Requester',
  approverId: 'user-2',
  title: 'Approve notes',
  status: 'pending',
  createdAt: now,
  updatedAt: now,
  file: null,
  ...overrides,
})

test('collectPendingInteractions filters non-pending and dedupes by id', () => {
  const entries = [
    {
      id: 'interaction-1',
      kind: 'interaction',
      createdAt: now,
      timelineOrder: 1,
      interaction: { id: 'i1', type: 'approval', status: 'pending', title: 'Run command' },
    },
    {
      id: 'interaction-2',
      kind: 'interaction',
      createdAt: now,
      timelineOrder: 2,
      interaction: { id: 'i1', type: 'approval', status: 'pending', title: 'Run command' },
    },
    {
      id: 'interaction-3',
      kind: 'interaction',
      createdAt: now,
      timelineOrder: 3,
      interaction: { id: 'i2', type: 'permission', status: 'answered', title: 'Done' },
    },
  ] as ChatTimelineEntry[]

  assert.deepEqual(collectPendingInteractions(entries).map((item) => item.id), ['i1'])
})

test('collectPendingTaskProposals skips streaming messages and duplicate proposals', () => {
  const proposal = {
    id: 'proposal-1',
    projectId: 'project-1',
    title: 'Build feature',
    description: 'details',
    difficulty: 'medium',
    agentManaged: 'ai',
  } as TaskProposal
  const messages = [
    { id: 'm1', role: 'assistant', content: '', createdAt: now, timelineOrder: 1, streaming: true, taskProposal: proposal },
    { id: 'm2', role: 'assistant', content: '', createdAt: now, timelineOrder: 2, taskProposal: proposal },
    { id: 'm3', role: 'assistant', content: '', createdAt: now, timelineOrder: 3, taskProposal: { ...proposal, title: 'Duplicate id' } },
  ] as ChatBubbleMessage[]

  assert.deepEqual(collectPendingTaskProposals(messages), [
    { messageId: 'm2', proposal },
  ])
})

test('task relevance matches selected agent, current user, creator and subscribers', () => {
  const agentTask = createTask({ id: 'agent-task', assigneeAgentId: 'agent-1' })
  const userTask = createTask({ id: 'user-task', assigneeId: 'user-1' })
  const createdTask = createTask({ id: 'created-task', createdBy: { id: 'user-1', name: 'Me' } as Task['createdBy'] })
  const subscribedTask = createTask({ id: 'subscribed-task', subscriberIds: ['user-1'] })
  const unrelated = createTask({ id: 'unrelated', assigneeAgentId: 'agent-2' })

  for (const task of [agentTask, userTask, createdTask, subscribedTask]) {
    assert.equal(isTaskRelevantToChat(task, { agentId: 'agent-1', userId: 'user-1' }), true, task.id)
  }
  assert.equal(isTaskRelevantToChat(unrelated, { agentId: 'agent-1', userId: 'user-1' }), false)
  assert.equal(isTaskRelevantToChat(unrelated, {}), true)
})

test('filterTasksForChatSidebar sorts relevant tasks by updatedAt desc', () => {
  const tasks = [
    createTask({ id: 'old', assigneeAgentId: 'agent-1', updatedAt: '2026-01-01T00:00:00.000Z' }),
    createTask({ id: 'new', assigneeAgentId: 'agent-1', updatedAt: '2026-03-01T00:00:00.000Z' }),
    createTask({ id: 'other', assigneeAgentId: 'agent-2', updatedAt: '2026-04-01T00:00:00.000Z' }),
  ]
  assert.deepEqual(
    filterTasksForChatSidebar(tasks, { agentId: 'agent-1' }).map((task) => task.id),
    ['new', 'old'],
  )
})

test('groupTasksForSidebar puts awaiting-confirmation tasks in needsYou and groups statuses', () => {
  const tasks = [
    createTask({ id: 'confirm', status: 'in_review', needsHumanConfirm: true }),
    createTask({ id: 'active', status: 'in_progress' }),
    createTask({ id: 'todo', status: 'backlog' }),
    createTask({ id: 'done', status: 'done' }),
  ]
  const grouped = groupTasksForSidebar(tasks)
  assert.deepEqual(grouped.needsYou.map((task) => task.id), ['confirm'])
  assert.deepEqual(grouped.groups.map((group) => ({ key: group.key, ids: group.tasks.map((task) => task.id) })), [
    { key: 'active', ids: ['active'] },
    { key: 'todo', ids: ['todo'] },
    { key: 'done', ids: ['done'] },
  ])
  assert.deepEqual(flattenGroupedTasksForNavigation(tasks).map((task) => task.id), ['confirm', 'active', 'todo', 'done'])
  assert.equal(shortTaskNumber('task-12345678'), '#TASK12')
})

test('filterTextDocuments keeps readable files and excludes folders/deleted/binary', () => {
  const files = [
    createDriveFile({ id: 'md' }),
    createDriveFile({ id: 'code', name: 'index.ts', contentType: 'code', mimeType: 'video/mp2t' }),
    createDriveFile({ id: 'folder', fileType: 'folder', name: 'docs' }),
    createDriveFile({ id: 'deleted', deletedAt: '2026-12-01T00:00:00.000Z' }),
    createDriveFile({ id: 'image', name: 'photo.png', contentType: 'image', mimeType: 'image/png' }),
  ]
  assert.deepEqual(filterTextDocuments(files).map((file) => file.id), ['md', 'code'])
})

test('splitDocumentApprovals separates pending-for-me from submitted requests', () => {
  const approvals = [
    createApproval({ id: 'a1', approverId: 'me', requestedBy: 'other', status: 'pending' }),
    createApproval({ id: 'a2', approverId: 'other', requestedBy: 'me', status: 'pending' }),
    createApproval({ id: 'a3', approverId: 'other', requestedBy: 'me', status: 'approved' }),
    createApproval({ id: 'a4', approverId: 'me', requestedBy: 'other', status: 'rejected' }),
    createApproval({ id: 'a5', approverId: 'x', requestedBy: 'y', status: 'pending' }),
  ]
  const buckets = splitDocumentApprovals(approvals, 'me')
  assert.deepEqual(buckets.pendingForMe.map((item) => item.id), ['a1'])
  assert.deepEqual(buckets.awaitingOthers.map((item) => item.id), ['a2'])
  assert.deepEqual(buckets.submittedByMe.map((item) => item.id).sort(), ['a2', 'a3'])
  assert.deepEqual(buckets.reviewedByMe.map((item) => item.id), ['a4'])
})

test('upsertApprovalView replaces existing approval or prepends new one', () => {
  const original = createApproval({ id: 'a1', status: 'pending' })
  const decided = createApproval({ id: 'a1', status: 'approved' })
  const next = createApproval({ id: 'a2' })
  assert.deepEqual(upsertApprovalView([original], decided).map((item) => item.status), ['approved'])
  assert.deepEqual(upsertApprovalView([original], next).map((item) => item.id), ['a2', 'a1'])
})
