import assert from 'node:assert/strict'
import test from 'node:test'
import type { AppState, MainChatSession } from '@shared/types'
import {
  coalesceEnsureDefaultChatSession,
  createCustomAgentChatSession,
  createMainChatSession,
  resolveNewCustomAgentChatSessionDefaults,
  resolveNewMainChatSessionDefaults,
  setMainChatSessionRuntimeStatus,
  ensureDefaultCustomAgentChatSession,
} from './project-main-chat-session'

const createSession = (overrides: Partial<MainChatSession>): MainChatSession => ({
  id: overrides.id ?? crypto.randomUUID(),
  title: overrides.title ?? '会话',
  customAgentId: overrides.customAgentId,
  pinnedAt: overrides.pinnedAt,
  ownerUserId: overrides.ownerUserId,
  executorId: overrides.executorId,
  executionModel: overrides.executionModel,
  messages: overrides.messages ?? [],
  createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
  updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
  runtimeSessionIds: overrides.runtimeSessionIds,
  runtimeContinuations: overrides.runtimeContinuations,
  handoffSnapshot: overrides.handoffSnapshot,
  sourceChannel: overrides.sourceChannel,
  externalConversationId: overrides.externalConversationId,
  externalUserId: overrides.externalUserId,
  externalChatId: overrides.externalChatId,
  externalThreadId: overrides.externalThreadId,
  agentRunningStatus: overrides.agentRunningStatus,
  currentStep: overrides.currentStep,
})

test('createMainChatSession applies inherited executor and model defaults', () => {
  const session = createMainChatSession('新会话', {
    executorId: 'executor-1',
    executionModel: 'openai/gpt-5',
  })

  assert.equal(session.executorId, 'executor-1')
  assert.equal(session.executionModel, 'openai/gpt-5')
  assert.equal(session.agentRunningStatus, 'idle')
  assert.equal(session.currentStep, '')
})

test('resolveNewMainChatSessionDefaults prefers the currently selected session when the agent matches', () => {
  const sessions = [
    createSession({
      id: 'session-primary',
      executorId: 'executor-primary',
      executionModel: 'openai/gpt-5',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
    createSession({
      id: 'session-custom',
      customAgentId: 'agent-1',
      executorId: 'executor-custom',
      executionModel: 'openrouter/deepseek-r1',
      updatedAt: '2026-01-02T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewMainChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-custom',
    customAgentId: 'agent-1',
  })

  assert.equal(defaults.customAgentId, 'agent-1')
  assert.equal(defaults.executorId, undefined)
  assert.equal(defaults.executionModel, 'openrouter/deepseek-r1')
})

test('resolveNewMainChatSessionDefaults falls back to the latest session for the target agent', () => {
  const sessions = [
    createSession({
      id: 'session-older',
      customAgentId: 'agent-2',
      executorId: 'executor-old',
      executionModel: 'openai/gpt-4.1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
    createSession({
      id: 'session-newer',
      customAgentId: 'agent-2',
      executorId: 'executor-new',
      executionModel: 'openai/gpt-5',
      updatedAt: '2026-01-03T00:00:00.000Z',
    }),
    createSession({
      id: 'session-other-agent',
      customAgentId: 'agent-3',
      executorId: 'executor-other',
      executionModel: 'anthropic/claude-sonnet-4',
      updatedAt: '2026-01-04T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewMainChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-other-agent',
    customAgentId: 'agent-2',
  })

  assert.equal(defaults.customAgentId, 'agent-2')
  assert.equal(defaults.executorId, undefined)
  assert.equal(defaults.executionModel, 'openai/gpt-5')
})

test('resolveNewMainChatSessionDefaults does not inherit a cloud executor for desktop local sessions', () => {
  const sessions = [
    createSession({
      id: 'session-cloud',
      customAgentId: 'agent-local',
      executorId: 'managed-cloud:auto',
      executionModel: 'openai/gpt-5',
      updatedAt: '2026-01-03T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewMainChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-cloud',
    customAgentId: 'agent-local',
    preferLocalExecution: true,
    preferredLocalExecutorId: 'local-exec',
  })

  assert.equal(defaults.executorId, 'local-exec')
  assert.equal(defaults.executionModel, undefined)
})

test('resolveNewMainChatSessionDefaults leaves executor empty for desktop local sessions without a local worker', () => {
  const sessions = [
    createSession({
      id: 'session-cloud',
      customAgentId: 'agent-local',
      executorId: 'managed-cloud:auto',
      updatedAt: '2026-01-03T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewMainChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-cloud',
    customAgentId: 'agent-local',
    preferLocalExecution: true,
  })

  assert.equal(defaults.executorId, undefined)
})

test('createCustomAgentChatSession keeps the target agent while inheriting the model defaults', () => {
  const session = createCustomAgentChatSession('agent-9', '新会话', {
    executorId: 'executor-9',
    executionModel: 'openrouter/gemini-2.5-pro',
  })

  assert.equal(session.customAgentId, 'agent-9')
  assert.equal(session.executorId, 'executor-9')
  assert.equal(session.executionModel, 'openrouter/gemini-2.5-pro')
})

test('setMainChatSessionRuntimeStatus updates the persisted session runtime state', () => {
  const session = createSession({
    id: 'session-runtime',
    agentRunningStatus: 'idle',
    currentStep: '',
  })

  const runningSession = setMainChatSessionRuntimeStatus(session, 'executing', 'Agent 正在运行')
  assert.equal(runningSession.agentRunningStatus, 'executing')
  assert.equal(runningSession.currentStep, 'Agent 正在运行')

  const unchangedSession = setMainChatSessionRuntimeStatus(runningSession, 'executing', 'Agent 正在运行')
  assert.equal(unchangedSession, runningSession)
})

test('resolveNewCustomAgentChatSessionDefaults keeps the current session model even when the agent has its own default model', () => {
  const sessions = [
    createSession({
      id: 'session-agent-1',
      customAgentId: 'agent-1',
      executorId: 'executor-agent-1',
      executionModel: 'openrouter/deepseek-r1',
      updatedAt: '2026-01-03T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewCustomAgentChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-agent-1',
    customAgentId: 'agent-1',
  })

  assert.equal(defaults.customAgentId, 'agent-1')
  assert.equal(defaults.executorId, undefined)
  assert.equal(defaults.executionModel, 'openrouter/deepseek-r1')
})

test('resolveNewCustomAgentChatSessionDefaults keeps the inherited model when the agent has no default model', () => {
  const sessions = [
    createSession({
      id: 'session-agent-2',
      customAgentId: 'agent-2',
      executorId: 'executor-agent-2',
      executionModel: 'anthropic/claude-sonnet-4',
      updatedAt: '2026-01-04T00:00:00.000Z',
    }),
  ]

  const defaults = resolveNewCustomAgentChatSessionDefaults({
    sessions,
    selectedSessionId: 'session-agent-2',
    customAgentId: 'agent-2',
  })

  assert.equal(defaults.customAgentId, 'agent-2')
  assert.equal(defaults.executorId, undefined)
  assert.equal(defaults.executionModel, 'anthropic/claude-sonnet-4')
})

test('ensureDefaultCustomAgentChatSession reuses pinned/default session without creating another', () => {
  const existing = createSession({
    id: 'session-existing',
    customAgentId: 'agent-ensure',
    pinnedAt: '2026-01-05T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  })
  const older = createSession({
    id: 'session-older',
    customAgentId: 'agent-ensure',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  const state = {
    mainChatSessions: [older, existing],
    selectedMainChatSessionId: older.id,
  } as unknown as AppState

  const first = ensureDefaultCustomAgentChatSession({
    state,
    agentId: 'agent-ensure',
    ownerUserId: 'user-1',
  })
  assert.equal(first.created, false)
  assert.equal(first.session.id, 'session-existing')
  assert.equal(first.state.selectedMainChatSessionId, 'session-existing')
  assert.equal(first.state.mainChatSessions.length, 2)

  const second = ensureDefaultCustomAgentChatSession({
    state: first.state,
    agentId: 'agent-ensure',
    ownerUserId: 'user-1',
  })
  assert.equal(second.created, false)
  assert.equal(second.session.id, 'session-existing')
  assert.equal(second.state.mainChatSessions.length, 2)
})

test('ensureDefaultCustomAgentChatSession creates once when agent has no sessions', () => {
  const state = {
    mainChatSessions: [],
    selectedMainChatSessionId: '',
  } as unknown as AppState

  const first = ensureDefaultCustomAgentChatSession({
    state,
    agentId: 'agent-new',
    ownerUserId: 'user-1',
    executorId: 'executor-1',
    executionModel: 'openai/gpt-5',
    workspaceId: 'ws-1',
  })
  assert.equal(first.created, true)
  assert.equal(first.session.customAgentId, 'agent-new')
  assert.equal(first.session.ownerUserId, 'user-1')
  assert.equal(first.session.executorId, 'executor-1')
  assert.equal(first.state.mainChatSessions.length, 1)
  assert.equal(first.state.selectedMainChatSessionId, first.session.id)

  const second = ensureDefaultCustomAgentChatSession({
    state: first.state,
    agentId: 'agent-new',
    ownerUserId: 'user-1',
  })
  assert.equal(second.created, false)
  assert.equal(second.session.id, first.session.id)
  assert.equal(second.state.mainChatSessions.length, 1)
})

test('coalesceEnsureDefaultChatSession runs one ensure per Bot and reuses its in-flight result', async () => {
  const inFlight = new Map<string, Promise<{ sessionId: string }>>()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let calls = 0
  const ensure = async () => {
    calls += 1
    await gate
    return { sessionId: 'session-only' }
  }

  const first = coalesceEnsureDefaultChatSession(inFlight, 'user-1:agent-1', ensure)
  const second = coalesceEnsureDefaultChatSession(inFlight, 'user-1:agent-1', ensure)
  const otherBot = coalesceEnsureDefaultChatSession(inFlight, 'user-1:agent-2', async () => ({ sessionId: 'session-other' }))
  assert.equal(calls, 1)
  release()

  const [firstResult, secondResult, otherResult] = await Promise.all([first, second, otherBot])
  assert.equal(calls, 1)
  assert.equal(firstResult, secondResult)
  assert.equal(firstResult.sessionId, 'session-only')
  assert.equal(otherResult.sessionId, 'session-other')
  assert.equal(inFlight.size, 0)
})

test('coalesceEnsureDefaultChatSession clears a failed ensure so a later retry can run', async () => {
  const inFlight = new Map<string, Promise<{ sessionId: string }>>()
  let calls = 0
  const failed = coalesceEnsureDefaultChatSession(inFlight, 'user-1:agent-1', async () => {
    calls += 1
    throw new Error('model unavailable')
  })
  await assert.rejects(failed, /model unavailable/)
  assert.equal(inFlight.size, 0)

  const retried = await coalesceEnsureDefaultChatSession(inFlight, 'user-1:agent-1', async () => {
    calls += 1
    return { sessionId: 'session-retry' }
  })
  assert.equal(calls, 2)
  assert.equal(retried.sessionId, 'session-retry')
  assert.equal(inFlight.size, 0)
})
