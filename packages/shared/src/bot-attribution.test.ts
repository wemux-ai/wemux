// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Shared placement snapshot helper, thread mirror sync, and workspace session merge.
// [OUTPUT]: Verifies Bot placement snapshot metadata survives main-chat thread roundtrip and workspace session merge.
// [POS]: Pure shared regression tests for A3 attribution persistence contracts.
import assert from 'node:assert/strict'
import test from 'node:test'

import { createBotPlacementSnapshot } from './bot-placement'
import { buildMainChatSessionFromThread, planThreadMirror } from './thread-message-sync'
import { mergeWorkspaceSession } from './task-workspace'
import type { MainChatSession, WorkspaceSession } from './types'

const NOW = '2026-12-28T00:00:00.000Z'

const snapshot = createBotPlacementSnapshot({
  botId: 'bot-a',
  ownerUserId: 'user-a',
  entry: 'main-chat',
  workItemKind: 'chat-turn',
  workItemId: 'session-1',
  decidedAt: NOW,
  decision: {
    target: { kind: 'executor', executorId: 'exec-1' },
    source: 'explicit-user',
    fallback: false,
    why: 'Explicit user placement override.',
    resolved: { nodeId: 'exec-1', kind: 'executor', displayName: 'Office worker' },
  },
})

test('createBotPlacementSnapshot captures botId, target, node, source, entry and decision time', () => {
  assert.equal(snapshot.botId, 'bot-a')
  assert.equal(snapshot.ownerUserId, 'user-a')
  assert.equal(snapshot.entry, 'main-chat')
  assert.equal(snapshot.workItemKind, 'chat-turn')
  assert.equal(snapshot.workItemId, 'session-1')
  assert.deepEqual(snapshot.target, { kind: 'executor', executorId: 'exec-1' })
  assert.equal(snapshot.resolvedNode.nodeId, 'exec-1')
  assert.equal(snapshot.source, 'explicit-user')
  assert.equal(snapshot.decidedAt, NOW)
})

test('main chat placement snapshot roundtrips through thread mirror plan and row rebuild', () => {
  const session: MainChatSession = {
    id: 'session-1',
    title: '主会话',
    customAgentId: 'bot-a',
    botId: 'bot-a',
    ownerUserId: 'user-a',
    executorId: 'exec-1',
    placement: snapshot,
    messages: [],
    createdAt: NOW,
    updatedAt: NOW,
  }
  const plan = planThreadMirror([session], {})
  assert.equal(plan.threads.length, 1)
  const planThread = plan.threads[0]!
  assert.equal(planThread.runtime?.placement?.botId, 'bot-a')
  assert.equal(planThread.placement?.source, 'explicit-user')

  const rebuilt = buildMainChatSessionFromThread({
    id: planThread.threadId,
    title: planThread.title,
    ownerUserId: planThread.ownerUserId,
    orchestratorAgentId: planThread.customAgentId,
    executorId: planThread.executorId,
    runtime: planThread.runtime,
    createdAt: planThread.createdAt,
    updatedAt: planThread.updatedAt,
  }, [])
  assert.equal(rebuilt.placement?.botId, 'bot-a')
  assert.equal(rebuilt.placement?.resolvedNode.nodeId, 'exec-1')
  assert.equal(rebuilt.placement?.source, 'explicit-user')
})

test('workspace session merge preserves placement snapshot when not explicitly patched', () => {
  const session = {
    id: 'ws-session-1',
    workspaceId: 'ws-1',
    title: '工作区会话',
    titleOrigin: 'manual',
    status: 'active',
    sessionKind: 'primary',
    sessionRole: 'general',
    sessionOrigin: 'manual',
    customAgentId: 'bot-a',
    placement: snapshot,
    worktreeId: 'wt-1',
    branchName: 'main',
    worktreeStatus: 'created',
    workingDirectoryMode: 'worktree',
    needsHumanConfirm: false,
    agentRunningStatus: 'idle',
    runtimeStatus: 'idle',
    runtimeSequence: 0,
    currentStep: '',
    lastActiveAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
  } as WorkspaceSession
  const merged = mergeWorkspaceSession(null, session, { currentStep: 'updated', updatedAt: '2026-12-28T00:00:01.000Z' })
  assert.equal(merged.placement?.botId, 'bot-a')
  assert.equal(merged.placement?.resolvedNode.nodeId, 'exec-1')
  assert.equal(merged.placement?.source, 'explicit-user')
})
