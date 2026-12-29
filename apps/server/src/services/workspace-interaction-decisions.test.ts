import assert from 'node:assert/strict'
import test from 'node:test'
import type { ChatTimelineEvent, ChatTimelineInteraction } from '@shared/timeline'
import type { WorkspaceSessionEventRecord } from '@shared/workspace-session-history'
import {
  applyWorkspaceInteractionDecisionsToHistoryEvents,
  applyWorkspaceInteractionDecisionsToTimeline,
  clearWorkspaceInteractionDecisionsForTests,
  rememberWorkspaceInteractionDecision,
  resolveWorkspaceInteractionDecision,
} from './workspace-interaction-decisions'

const now = '2026-07-06T00:00:00.000Z'

const createInteraction = (
  id: string,
  status: ChatTimelineInteraction['status'],
): ChatTimelineInteraction => ({
  id,
  type: 'permission',
  status,
  title: '执行 npm install',
})

const createTimelineInteractionEvent = (
  id: string,
  status: ChatTimelineInteraction['status'],
): ChatTimelineEvent => ({
  id: `turn:turn-1:interaction:${id}`,
  ts: now,
  turnId: 'turn-1',
  seq: 3,
  kind: 'interaction',
  interaction: createInteraction(id, status),
})

const createHistoryInteractionEvent = (
  sessionId: string,
  id: string,
  status: ChatTimelineInteraction['status'],
): WorkspaceSessionEventRecord => ({
  id: `turn:turn-1:interaction:${id}`,
  sessionId,
  turnId: 'turn-1',
  sessionSeq: 3,
  turnSeq: 3,
  createdAt: now,
  visibility: 'transcript',
  kind: 'interaction',
  payload: {
    interaction: createInteraction(id, status),
  },
})

test.beforeEach(() => {
  clearWorkspaceInteractionDecisionsForTests()
})

test('workspace interaction approved before persistence is persisted and read back as answered', () => {
  const sessionId = 'workspace-session-approve'
  rememberWorkspaceInteractionDecision({
    sessionId,
    interactionId: 'interaction-1',
    status: 'answered',
  })

  const persistedTimeline = applyWorkspaceInteractionDecisionsToTimeline(sessionId, [
    createTimelineInteractionEvent('interaction-1', 'pending'),
  ])
  assert.equal(persistedTimeline[0]?.kind, 'interaction')
  if (persistedTimeline[0]?.kind !== 'interaction') {
    throw new Error('expected interaction timeline event')
  }
  assert.equal(persistedTimeline[0].interaction.status, 'answered')

  const readEvents = applyWorkspaceInteractionDecisionsToHistoryEvents(sessionId, [
    createHistoryInteractionEvent(sessionId, 'interaction-1', 'pending'),
  ])
  assert.equal(readEvents[0]?.kind, 'interaction')
  if (readEvents[0]?.kind !== 'interaction') {
    throw new Error('expected interaction history event')
  }
  assert.equal(readEvents[0].payload.interaction.status, 'answered')
  assert.notEqual(readEvents[0].payload.interaction.status, 'pending')
})

test('workspace interaction rejected before persistence is persisted and read back as cancelled', () => {
  const sessionId = 'workspace-session-reject'
  rememberWorkspaceInteractionDecision({
    sessionId,
    interactionId: 'interaction-2',
    status: 'cancelled',
  })

  const persistedTimeline = applyWorkspaceInteractionDecisionsToTimeline(sessionId, [
    createTimelineInteractionEvent('interaction-2', 'pending'),
  ])
  assert.equal(persistedTimeline[0]?.kind, 'interaction')
  if (persistedTimeline[0]?.kind !== 'interaction') {
    throw new Error('expected interaction timeline event')
  }
  assert.equal(persistedTimeline[0].interaction.status, 'cancelled')

  const readEvents = applyWorkspaceInteractionDecisionsToHistoryEvents(sessionId, [
    createHistoryInteractionEvent(sessionId, 'interaction-2', 'pending'),
  ])
  assert.equal(readEvents[0]?.kind, 'interaction')
  if (readEvents[0]?.kind !== 'interaction') {
    throw new Error('expected interaction history event')
  }
  assert.equal(readEvents[0].payload.interaction.status, 'cancelled')
})

test('workspace interaction without a decision stays pending after persistence and read', () => {
  const sessionId = 'workspace-session-pending'
  const timelineEvent = createTimelineInteractionEvent('interaction-3', 'pending')
  const historyEvent = createHistoryInteractionEvent(sessionId, 'interaction-3', 'pending')

  assert.equal(resolveWorkspaceInteractionDecision({
    sessionId,
    interactionId: 'interaction-3',
  }), undefined)

  const persistedTimeline = applyWorkspaceInteractionDecisionsToTimeline(sessionId, [timelineEvent])
  assert.equal(persistedTimeline[0], timelineEvent)

  const readEvents = applyWorkspaceInteractionDecisionsToHistoryEvents(sessionId, [historyEvent])
  assert.equal(readEvents[0], historyEvent)
  assert.equal(readEvents[0]?.kind, 'interaction')
  if (readEvents[0]?.kind !== 'interaction') {
    throw new Error('expected interaction history event')
  }
  assert.equal(readEvents[0].payload.interaction.status, 'pending')
})

test('workspace interaction decisions do not leak across workspace sessions', () => {
  rememberWorkspaceInteractionDecision({
    sessionId: 'workspace-session-a',
    interactionId: 'shared-interaction-id',
    status: 'answered',
  })

  const otherSessionEvent = createHistoryInteractionEvent(
    'workspace-session-b',
    'shared-interaction-id',
    'pending',
  )
  const readEvents = applyWorkspaceInteractionDecisionsToHistoryEvents(
    'workspace-session-b',
    [otherSessionEvent],
  )

  assert.equal(readEvents[0], otherSessionEvent)
  assert.equal(readEvents[0]?.kind, 'interaction')
  if (readEvents[0]?.kind !== 'interaction') {
    throw new Error('expected interaction history event')
  }
  assert.equal(readEvents[0].payload.interaction.status, 'pending')
})
