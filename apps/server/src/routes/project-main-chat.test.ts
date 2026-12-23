import assert from 'node:assert/strict'
import test from 'node:test'
import type { AppState, MainChatSession } from '@shared/types'
import {
  buildMainChatMissingWorkingDirectoryMessage,
  MAIN_CHAT_EXECUTOR_UNAVAILABLE_MESSAGE,
  normalizeMainChatPersistedReply,
  removeMainChatSessionsForDeletedAgent,
  resolveFallbackOnlineExecutor,
  resolveMainChatExecutorTarget,
  validateMainChatSessionCwdOnExecutor,
} from './project-main-chat'

test('executor-unavailable message is actionable and never leaks internal runtime config', () => {
  assert.match(MAIN_CHAT_EXECUTOR_UNAVAILABLE_MESSAGE, /执行节点/)
  assert.match(MAIN_CHAT_EXECUTOR_UNAVAILABLE_MESSAGE, /连接电脑|官方云节点/)
  assert.doesNotMatch(MAIN_CHAT_EXECUTOR_UNAVAILABLE_MESSAGE, /VIBEMUX_|boxlite-cli|Managed cloud runtime provider/i)
})

test('legacy persisted executor-unavailable assistant messages normalize to the friendly hint', () => {
  const legacy = '当前没有可用的执行节点（Managed cloud runtime provider is disabled. Set VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER=boxlite-cli and restart），请先连接一个执行器后再试。'
  assert.equal(normalizeMainChatPersistedReply(legacy, '你好'), MAIN_CHAT_EXECUTOR_UNAVAILABLE_MESSAGE)
})

test('resolveFallbackOnlineExecutor picks the first online executor', () => {
  const executors = [
    { executorId: 'e1', status: 'offline' as const },
    { executorId: 'e2', status: 'online' as const },
    { executorId: 'e3', status: 'online' as const },
  ]
  assert.equal(resolveFallbackOnlineExecutor(executors)?.executorId, 'e2')
})

test('resolveFallbackOnlineExecutor returns null when nothing is online', () => {
  const executors = [
    { executorId: 'e1', status: 'offline' as const },
    { executorId: 'e2', status: 'paired' as const },
  ]
  assert.equal(resolveFallbackOnlineExecutor(executors), null)
  assert.equal(resolveFallbackOnlineExecutor([]), null)
})

test('resolveMainChatExecutorTarget prefers an explicit local executor over session cloud binding', () => {
  const target = resolveMainChatExecutorTarget({
    sessionExecutorId: 'managed-cloud:auto',
    preferredLocalExecutorId: 'local-exec',
    isExecutorAvailable: (executorId) => executorId === 'local-exec',
  })

  assert.deepEqual(target, { kind: 'executor', executorId: 'local-exec', source: 'preferred-local' })
})

test('resolveMainChatExecutorTarget keeps a session bound to a local executor', () => {
  const target = resolveMainChatExecutorTarget({
    sessionExecutorId: 'local-session-exec',
    isExecutorAvailable: (executorId) => executorId === 'local-session-exec',
  })

  assert.deepEqual(target, { kind: 'executor', executorId: 'local-session-exec', source: 'session' })
})

test('resolveMainChatExecutorTarget fails instead of falling through to cloud when the preferred local is unavailable', () => {
  const target = resolveMainChatExecutorTarget({
    sessionExecutorId: 'managed-cloud:auto',
    preferredLocalExecutorId: 'offline-local',
    isExecutorAvailable: () => false,
  })

  assert.deepEqual(target, { kind: 'local-unavailable', executorId: 'offline-local' })
})

test('resolveMainChatExecutorTarget ignores managed cloud ids passed as local preference', () => {
  const target = resolveMainChatExecutorTarget({
    sessionExecutorId: 'managed-cloud:auto',
    preferredLocalExecutorId: 'managed-cloud-node',
    isExecutorAvailable: () => true,
    isManagedCloudExecutorId: (executorId) => executorId === 'managed-cloud-node',
  })

  assert.deepEqual(target, { kind: 'managed-cloud-auto' })
})

test('removeMainChatSessionsForDeletedAgent clears deleted Agent sessions and selects a remaining session', () => {
  const deletedSession = {
    id: 'session-deleted',
    title: 'Deleted Agent session',
    customAgentId: 'agent-deleted',
    messages: [{ id: 'deleted-message', role: 'assistant', content: 'old', createdAt: '2026-07-22T00:00:00.000Z' }],
    createdAt: '2026-07-22T00:00:00.000Z',
    updatedAt: '2026-07-22T00:00:00.000Z',
  } as MainChatSession
  const retainedSession = {
    id: 'session-retained',
    title: 'Retained Agent session',
    customAgentId: 'agent-retained',
    messages: [{ id: 'retained-message', role: 'assistant', content: 'keep', createdAt: '2026-07-22T00:01:00.000Z' }],
    createdAt: '2026-07-22T00:01:00.000Z',
    updatedAt: '2026-07-22T00:01:00.000Z',
  } as MainChatSession
  const state = {
    mainChatSessions: [deletedSession, retainedSession],
    selectedMainChatSessionId: deletedSession.id,
  } as AppState

  const nextState = removeMainChatSessionsForDeletedAgent(state, 'agent-deleted')

  assert.deepEqual(nextState.mainChatSessions.map((session) => session.id), [retainedSession.id])
  assert.equal(nextState.selectedMainChatSessionId, retainedSession.id)
})

test('validateMainChatSessionCwdOnExecutor skips validation when the session is not bound to a cwd', async () => {
  const result = await validateMainChatSessionCwdOnExecutor({
    executorName: 'executor-1',
    browseDirectory: async () => ({ ok: true }),
  })

  assert.deepEqual(result, { ok: true })
})

test('validateMainChatSessionCwdOnExecutor returns a helpful message when the bound cwd is missing', async () => {
  const result = await validateMainChatSessionCwdOnExecutor({
    boundCwd: '/tmp/project',
    executorName: 'executor-2',
    browseDirectory: async () => ({ ok: false, message: '目录不存在。' }),
  })

  assert.equal(result.ok, false)
  assert.match(result.message, /executor-2/)
  assert.match(result.message, /\/tmp\/project/)
  assert.match(result.message, /clone 或准备这个项目目录/)
  assert.match(result.message, /目录不存在/)
})

test('buildMainChatMissingWorkingDirectoryMessage includes the recovery hint', () => {
  const message = buildMainChatMissingWorkingDirectoryMessage({
    cwd: '/tmp/demo',
    executorName: 'executor-3',
    detail: '目录不存在。',
  })

  assert.match(message, /当前会话绑定的工作目录/)
  assert.match(message, /请先在该节点准备仓库/)
})

test('normalizeMainChatPersistedReply replaces raw Pi missing-key errors with friendly guidance', () => {
  const raw = 'No API key found for the selected model. Use /login to log into a provider via OAuth or API key. See: /opt/wemux-worker/lib/node_modules/wemux-worker/node_modules/@mariozechner/pi-coding-agent/docs/providers.md .../models.md'
  const reply = normalizeMainChatPersistedReply(raw, '你好', true)
  assert.equal(reply, '当前模型还没有配置可用的 API 密钥，请到「设置 → 模型」里配置后再重试。')
  assert.doesNotMatch(reply, /\/opt\/|node_modules|providers\.md|\/login/i)
})

test('normalizeMainChatPersistedReply leaves normal assistant replies intact', () => {
  const reply = '已为你检查项目结构，主要入口在 apps/web/src/routes/chat.tsx。'
  assert.equal(normalizeMainChatPersistedReply(reply, '看看项目', true), reply)
})
