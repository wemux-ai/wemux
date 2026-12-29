import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TaskAgentActivityRecord } from '../../lib/api'
import {
  formatAgentActivityElapsed,
  parseTaskAgentActivityStreamEvent,
  resolveAgentActivityRetryDefault,
  splitTaskAgentActivities,
  TaskAgentExecutionLog,
} from './task-agent-execution-log'

const activity = (
  id: string,
  status: TaskAgentActivityRecord['status'],
  createdAt: string,
  overrides: Partial<TaskAgentActivityRecord> = {},
): TaskAgentActivityRecord => ({
  id,
  agentId: 'agent-1',
  agentName: 'Agent',
  eventType: 'task.comment.created',
  triggerKind: 'assignee',
  triggerActorType: 'user',
  triggerActorId: 'user-1',
  triggerActorName: 'Alice',
  actingUserId: 'user-1',
  actingUserName: 'Alice',
  includedCommentIds: [],
  coalescedCommentCount: 0,
  attempt: 1,
  retrySource: 'initial',
  status,
  result: null,
  startedAt: null,
  completedAt: null,
  createdAt,
  ...overrides,
})

test('puts active runs first by execution state and keeps past runs newest first', () => {
  const split = splitTaskAgentActivities([
    activity('completed-old', 'completed', '2026-07-20T00:00:00.000Z'),
    activity('pending', 'pending', '2026-07-21T00:01:00.000Z'),
    activity('running', 'running', '2026-07-21T00:00:00.000Z'),
    activity('failed-new', 'failed', '2026-07-21T00:02:00.000Z'),
  ])

  assert.deepEqual(split.active.map((item) => item.id), ['running', 'pending'])
  assert.deepEqual(split.past.map((item) => item.id), ['failed-new', 'completed-old'])
})

test('formats a running duration as a stable elapsed clock', () => {
  assert.equal(formatAgentActivityElapsed('2026-07-21T00:00:00.000Z', Date.parse('2026-07-21T01:02:03.000Z')), '1:02:03')
})

test('uses the server retry recommendation and keeps context-poisoned retries fresh by default', () => {
  assert.equal(resolveAgentActivityRetryDefault({}), 'resume')
  assert.equal(resolveAgentActivityRetryDefault({ recommendedRetrySessionMode: 'fresh' }), 'fresh')
  assert.equal(resolveAgentActivityRetryDefault({ failureCode: 'context_poisoned' }), 'fresh')
  assert.equal(resolveAgentActivityRetryDefault({ failureCode: 'context_poisoned', recommendedRetrySessionMode: 'resume' }), 'fresh')
})

test('parses transcript invalidations from the task Agent SSE stream', () => {
  assert.deepEqual(parseTaskAgentActivityStreamEvent('event: transcript\ndata: {"taskId":"task-1","eventId":"event-1","updatedAt":"now"}'), {
    event: 'transcript',
    data: { taskId: 'task-1', eventId: 'event-1', updatedAt: 'now' },
  })
  assert.equal(parseTaskAgentActivityStreamEvent('event: transcript\ndata: not-json'), null)
})

test('task execution log keeps transcript/retry controls but hides chat jumps and session wording', () => {
  const running = activity('event-running', 'running', '2026-07-21T00:00:00.000Z', {
    startedAt: '2026-07-21T00:00:00.000Z',
    transcriptAvailable: true,
    conversationSessionId: 'session-should-not-link',
    retrySessionMode: 'resume',
  })
  const html = renderToStaticMarkup(
    React.createElement(TaskAgentExecutionLog, {
      taskId: 'task-1',
      activities: [running],
      loading: false,
      transcriptEventId: '',
      onCancel: () => {},
      onRetry: async () => true,
      onTranscriptEventIdChange: () => {},
    }),
  )

  assert.match(html, /查看实时过程/)
  assert.match(html, /取消/)
  assert.doesNotMatch(html, /打开对话|打开 Bot Chat|会话|续接原会话|新开干净会话/)
})

test('task detail execution UI has no session selection or main-chat mutation path', () => {
  const source = readFileSync(new URL('./task-agent-execution-log.tsx', import.meta.url), 'utf8')
  const panelSource = readFileSync(new URL('./task-detail-panel.tsx', import.meta.url), 'utf8')

  assert.doesNotMatch(source, /打开 Bot Chat|打开对话|续接原会话|新开干净会话|干净会话|续接会话|onOpenConversation|会话/)
  assert.doesNotMatch(source, /onSessionModeChange|aria-pressed=\{selected\}/)
  assert.doesNotMatch(panelSource, /onOpenWorkspaceSession|onOpenConversation|selectMainChatSession|handleOpenAgentConversation|打开 Bot Chat|打开对话|工作区会话/)
  const timelineStart = panelSource.indexOf('<TaskTimeline')
  const timelineTag = timelineStart >= 0 ? panelSource.slice(timelineStart, panelSource.indexOf('/>', timelineStart)) : ''
  assert.doesNotMatch(timelineTag, /workspaceSessions=|onOpenWorkspace=/)
  assert.match(panelSource, /TaskWorkspaceCreatePanel/)
  assert.match(panelSource, /DeleteWorkspaceDialog/)
  assert.match(panelSource, /onArchiveWorkspace=\{handleArchiveWorkspace\}/)
  assert.match(panelSource, /onDeleteWorkspace=\{handleDeleteWorkspace\}/)
  assert.match(panelSource, /bindTaskWorkspace/)
  assert.doesNotMatch(panelSource, /buildWorkspaceLaunchPrompt|crypto\.randomUUID\(\)\n\s*setShowWorkspaceCreate/)
})
