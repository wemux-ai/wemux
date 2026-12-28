// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Hono app with bot routes, in-memory attribution store/sources, and owner-scoped fixtures.
// [OUTPUT]: Verifies /api/bots/:botId/work-items|approvals|audit projections, pagination, filters, and cross-account isolation.
// [POS]: A3 projection API regression tests.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'

import { writeCustomAgentConfig } from '@shared/custom-agent'
import { createBotPlacementSnapshot, type BotPlacementSource, type BotTarget } from '@shared/bot-placement'
import type { AgentRecord, MainChatSession, Task, WorkspaceSession } from '@shared/types'
import type { AgentTask } from '../storage/postgres/agent-store'
import { createInMemoryBotAttributionStore } from '../storage/postgres/bot-attribution-memory.test-helper'
import type { ApprovalRequestRecord } from '../storage/postgres/governance-store'
import type { ComputerAuditLogRecord } from '../storage/postgres/computer-store'
import { createBotAttributionService, type BotAttributionSources } from '../services/bot-attribution-service'
import { registerBotRoutes, type BotCrudAdapter } from './bot-routes'

const NOW = '2026-12-28T00:00:00.000Z'

const createAgentRecord = (id: string, ownerUserId: string, name = '狸猫'): AgentRecord => ({
  id,
  name,
  type: 'custom',
  status: 'online',
  endpoint: null,
  config: writeCustomAgentConfig({}, { role: 'Coordinator', summary: '测试 Bot', preferredRuntime: 'Pi', preferredModel: 'gpt-test' }),
  ownerUserId,
  createdAt: NOW,
  updatedAt: NOW,
  lastHeartbeatAt: null,
  workDir: '',
  workDirStatus: 'missing',
})

const snapshot = (params: {
  botId: string
  ownerUserId: string
  entry: 'main-chat' | 'channel' | 'workspace' | 'task' | 'agent-event' | 'cron'
  source: BotPlacementSource
  target: BotTarget
  nodeId: string
  decidedAt: string
  workItemKind?: import('@shared/bot').BotWorkItemKind
}): import('@shared/bot-placement').BotPlacementSnapshot => createBotPlacementSnapshot({
  botId: params.botId,
  ownerUserId: params.ownerUserId,
  entry: params.entry,
  workItemKind: params.workItemKind,
  decidedAt: params.decidedAt,
  decision: {
    target: params.target,
    source: params.source,
    fallback: false,
    why: 'test placement',
    resolved: {
      nodeId: params.nodeId,
      kind: params.target.kind,
      displayName: params.nodeId,
    },
  },
})

const requireAuthFromHeader: MiddlewareHandler = async (c, next) => {
  const header = c.req.header('x-test-user')
  if (header) c.set('userId', header)
  await next()
}

const authHeaders = (userId: string): Record<string, string> => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

const createFixtures = () => {
  const memory = createInMemoryBotAttributionStore()
  const agentA = createAgentRecord('bot-a', 'user-a', 'Bot A')
  const agentB = createAgentRecord('bot-b', 'user-b', 'Bot B')

  const mainChatA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'main-chat', source: 'bot-default',
    target: { kind: 'cloud-headless' }, nodeId: 'cloud-exec-1',
    decidedAt: '2026-12-27T00:00:01.000Z', workItemKind: 'chat-turn',
  })
  const channelA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'channel', source: 'binding-compat',
    target: { kind: 'computer', computerId: 'computer-1' }, nodeId: 'computer-1',
    decidedAt: '2026-12-27T00:00:02.000Z', workItemKind: 'chat-turn',
  })
  const workspaceA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'workspace', source: 'session',
    target: { kind: 'executor', executorId: 'exec-1' }, nodeId: 'exec-1',
    decidedAt: '2026-12-27T00:00:03.000Z', workItemKind: 'workspace-session-turn',
  })
  const taskA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'task', source: 'bot-default',
    target: { kind: 'cloud-headless' }, nodeId: 'cloud-exec-1',
    decidedAt: '2026-12-27T00:00:04.000Z', workItemKind: 'project-task',
  })
  const agentEventA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'agent-event', source: 'system-default',
    target: { kind: 'cloud-headless' }, nodeId: 'cloud-exec-1',
    decidedAt: '2026-12-27T00:00:05.000Z', workItemKind: 'inbox-event',
  })
  const cronA = snapshot({
    botId: 'bot-a', ownerUserId: 'user-a', entry: 'cron', source: 'explicit-user',
    target: { kind: 'executor', executorId: 'exec-1' }, nodeId: 'exec-1',
    decidedAt: '2026-12-27T00:00:06.000Z', workItemKind: 'cron',
  })

  const mainChatSessions: MainChatSession[] = [
    {
      id: 'session-main-a', title: '主聊天工作项', customAgentId: 'bot-a', botId: 'bot-a',
      ownerUserId: 'user-a', placement: mainChatA, executorId: 'cloud-exec-1',
      agentRunningStatus: 'complete', messages: [],
      createdAt: '2026-12-27T00:00:01.000Z', updatedAt: '2026-12-27T00:00:01.000Z',
    },
    {
      id: 'session-channel-a', title: '渠道会话工作项', customAgentId: 'bot-a', botId: 'bot-a',
      ownerUserId: 'user-a', placement: channelA, executorId: 'computer-1',
      sourceChannel: 'telegram', externalConversationId: 'telegram:1',
      agentRunningStatus: 'idle', messages: [],
      createdAt: '2026-12-27T00:00:02.000Z', updatedAt: '2026-12-27T00:00:02.000Z',
    },
    {
      // Legacy/broken row claiming user-b owner for bot-a must never leak to user-b.
      id: 'session-leak-a', title: '不应泄露', customAgentId: 'bot-a',
      ownerUserId: 'user-b', placement: mainChatA, messages: [],
      createdAt: '2026-12-27T00:00:07.000Z', updatedAt: '2026-12-27T00:00:07.000Z',
    },
    {
      id: 'session-main-b', title: 'Bot B 工作项', customAgentId: 'bot-b', botId: 'bot-b',
      ownerUserId: 'user-b',
      placement: snapshot({
        botId: 'bot-b', ownerUserId: 'user-b', entry: 'main-chat', source: 'system-default',
        target: { kind: 'cloud-headless' }, nodeId: 'cloud-exec-b',
        decidedAt: '2026-12-27T00:00:08.000Z', workItemKind: 'chat-turn',
      }),
      agentRunningStatus: 'idle', messages: [],
      createdAt: '2026-12-27T00:00:08.000Z', updatedAt: '2026-12-27T00:00:08.000Z',
    },
  ]

  const workspaceSessions = [
    {
      id: 'ws-session-a', workspaceId: 'ws-a', title: '工作区会话工作项', customAgentId: 'bot-a',
      placement: workspaceA, executorNodeId: 'exec-1',
      status: 'active', sessionKind: 'primary', sessionRole: 'general', sessionOrigin: 'manual',
      titleOrigin: 'manual', worktreeId: 'worktree-a', branchName: 'main',
      worktreeStatus: 'created', workingDirectoryMode: 'worktree', needsHumanConfirm: false,
      agentRunningStatus: 'running', runtimeStatus: 'running', runtimeSequence: 1, currentStep: '',
      lastActiveAt: '2026-12-27T00:00:03.000Z', createdAt: '2026-12-27T00:00:03.000Z', updatedAt: '2026-12-27T00:00:03.000Z',
    } as unknown as WorkspaceSession,
  ]

  const tasks = [
    {
      id: 'task-a', projectId: 'project-a', title: '任务工作项', description: '',
      assigneeAgentId: 'bot-a', botId: 'bot-a', placement: taskA,
      status: 'todo', agentType: 'OpenCode', executionMode: 'auto', agentManaged: 'none',
      priority: 'medium', retryCount: 0, needsHumanConfirm: false, agentRunningStatus: 'idle',
      currentStep: '', executionHistory: [], comments: [], subscriberIds: [], toolCalls: [],
      history: [], orchestration: [], validationChecks: [], logs: [],
      createdAt: '2026-12-27T00:00:04.000Z', updatedAt: '2026-12-27T00:00:04.000Z',
    } as Task,
  ]

  const agentTasks: AgentTask[] = [
    {
      id: 'agent-event-a', agentId: 'bot-a', type: 'task.assigned', status: 'completed',
      payload: { botId: 'bot-a', placement: agentEventA, scope: { workspaceId: 'ws-a', taskId: 'task-a' }, payload: { title: '事件工作项' } },
      result: null, startedAt: '2026-12-27T00:00:05.000Z', completedAt: '2026-12-27T00:00:05.500Z',
      createdAt: '2026-12-27T00:00:05.000Z',
    },
    {
      id: 'cron-a', agentId: 'bot-a', type: 'agent.heartbeat.tick', status: 'running',
      payload: { botId: 'bot-a', placement: cronA, scope: { workspaceId: 'ws-a' }, payload: { name: '每日心跳' } },
      result: null, startedAt: '2026-12-27T00:00:06.000Z', completedAt: null,
      createdAt: '2026-12-27T00:00:06.000Z',
    },
    {
      id: 'agent-event-b', agentId: 'bot-b', type: 'task.assigned', status: 'pending',
      payload: { botId: 'bot-b', scope: {} }, result: null,
      startedAt: null, completedAt: null, createdAt: '2026-12-27T00:00:09.000Z',
    },
  ]

  const approvalRequests: ApprovalRequestRecord[] = [
    {
      id: 'approval-request-a', workspaceId: 'ws-a', agentActionId: 'action-a',
      requestedByAgentSessionId: 'session-channel-a', approverUserId: 'user-a',
      title: '渠道审批', detail: '需要确认', status: 'pending', riskLevel: 'medium',
      createdAt: '2026-12-27T00:00:10.000Z', updatedAt: '2026-12-27T00:00:10.000Z',
    },
    {
      // Owner mismatch must be filtered out even though session belongs to bot-a.
      id: 'approval-request-foreign', workspaceId: 'ws-a', agentActionId: 'action-x',
      requestedByAgentSessionId: 'session-channel-a', approverUserId: 'user-b',
      title: '跨账号审批', status: 'pending', riskLevel: 'high',
      createdAt: '2026-12-27T00:00:11.000Z', updatedAt: '2026-12-27T00:00:11.000Z',
    },
    {
      id: 'approval-request-b', agentActionId: 'action-b',
      requestedByAgentSessionId: 'session-main-b', approverUserId: 'user-b',
      title: 'Bot B 审批', status: 'approved', riskLevel: 'low',
      createdAt: '2026-12-27T00:00:12.000Z', updatedAt: '2026-12-27T00:00:12.500Z',
    },
  ]

  const computerAudits: ComputerAuditLogRecord[] = [
    {
      id: 'computer-audit-a', computerId: 'computer-1', actorType: 'agent', actorId: 'bot-a',
      eventType: 'computer.tool.action', metadata: { botId: 'bot-a', workspaceId: 'ws-a' },
      createdAt: '2026-12-27T00:00:13.000Z',
    },
    {
      id: 'computer-audit-other', computerId: 'computer-1', actorType: 'agent', actorId: 'bot-b',
      eventType: 'computer.tool.action', metadata: { botId: 'bot-b' },
      createdAt: '2026-12-27T00:00:14.000Z',
    },
  ]

  const sources: Partial<BotAttributionSources> = {
    listMainChatSessions: (ownerUserId) => mainChatSessions.filter((session) => (
      // Simulate a slightly leaky provider: service must still enforce session.ownerUserId.
      ownerUserId === 'user-a' ? mainChatSessions : mainChatSessions.filter((session) => session.ownerUserId === ownerUserId || session.customAgentId === 'bot-b')
    )),
    listWorkspaceSessions: () => workspaceSessions,
    listTasks: () => tasks,
    listAgentTasks: (botId) => agentTasks.filter((task) => task.agentId === botId),
    listUsageEvents: () => [],
    listApprovalRequests: () => approvalRequests,
    listComputerAudits: (ownerUserId) => computerAudits.filter((audit) => (
      ownerUserId === 'user-a' ? true : audit.metadata?.botId === 'bot-b'
    )),
    listComputerApprovals: (ownerUserId, botId) => (
      ownerUserId === 'user-a' && botId === 'bot-a'
        ? [{
            approvalId: 'computer-approval-a',
            interactionId: 'interaction-a',
            computerId: 'computer-1',
            ownerUserId: 'user-a',
            botId: 'bot-a',
            sessionId: 'session-channel-a',
            workspaceId: 'ws-a',
            tool: 'computer.click',
            title: '点击确认',
            reason: 'risky click',
            argsSummary: { x: 1, y: 2 },
            createdAt: '2026-12-27T00:00:15.000Z',
            expiresAt: '2026-12-27T00:02:15.000Z',
          }]
        : []
    ),
  }

  return { memory, sources, agentA, agentB, snapshots: { mainChatA, channelA, workspaceA, taskA, agentEventA, cronA } }
}

const createTestApp = async () => {
  const fixtures = createFixtures()
  const agents = new Map<string, AgentRecord>([
    [fixtures.agentA.id, fixtures.agentA],
    [fixtures.agentB.id, fixtures.agentB],
  ])
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const crud: BotCrudAdapter = {
    getUserAgents: (userId) => [...agents.values()].filter((agent) => agent.ownerUserId === userId).map(clone),
    getAllAgents: () => [...agents.values()].map(clone),
    getAgent: (agentId) => {
      const agent = agents.get(agentId)
      return agent ? clone(agent) : null
    },
    registerAgent: () => { throw new Error('not used') },
    updateAgent: () => null,
    deleteAgent: () => false,
    clearOtherPrimaryAgents: () => undefined,
  }
  const attributionService = createBotAttributionService({
    store: fixtures.memory.store,
    sources: fixtures.sources,
    approvals: {
      listPendingForBotOwner: () => ({ approvals: [] }),
    },
    now: () => NOW,
  })
  // Seed placement audit events through the real writer path.
  await attributionService.recordPlacementResolved({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    context: { entry: 'main-chat', workItemKind: 'chat-turn', workItemId: 'session-main-a', conversationId: 'session-main-a' },
    snapshot: fixtures.snapshots.mainChatA,
    decision: { resolved: fixtures.snapshots.mainChatA.resolvedNode, target: fixtures.snapshots.mainChatA.target, source: 'bot-default', fallback: false, why: 'test' },
  })
  await attributionService.recordPlacementDenied({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    context: { entry: 'channel', workItemKind: 'chat-turn', workItemId: 'session-channel-a' },
    code: 'computer_offline',
    message: '目标电脑当前离线，无法执行任务。',
    target: { kind: 'computer', computerId: 'computer-1' },
    source: 'binding-compat',
    decidedAt: '2026-12-27T00:00:20.000Z',
  })
  await attributionService.recordPlacementResolved({
    ownerUserId: 'user-b',
    botId: 'bot-b',
    context: { entry: 'main-chat', workItemKind: 'chat-turn', workItemId: 'session-main-b' },
    snapshot: snapshot({
      botId: 'bot-b', ownerUserId: 'user-b', entry: 'main-chat', source: 'system-default',
      target: { kind: 'cloud-headless' }, nodeId: 'cloud-exec-b', decidedAt: '2026-12-27T00:00:08.000Z',
    }),
    decision: { resolved: { nodeId: 'cloud-exec-b', kind: 'cloud-headless', displayName: 'cloud-exec-b' }, target: { kind: 'cloud-headless' }, source: 'system-default', fallback: false, why: 'test' },
  })

  const app = new Hono()
  registerBotRoutes(app, requireAuthFromHeader, {
    agents: crud,
    attributionService,
    sideEffects: {
      ensureAgentWorkdir: () => undefined,
      ensureAgentMindFiles: async () => ({}),
      syncAgentChannelBindings: async () => ({ telegramWebhookRegistered: false, warnings: [] }),
      onBotDeleted: async () => undefined,
    },
  })
  return { app, fixtures }
}

test('GET /api/bots/:botId/work-items returns all entry classes with botId/target/node/source/status/timestamps', async () => {
  const { app } = await createTestApp()
  const response = await app.request('/api/bots/bot-a/work-items?limit=100', { headers: authHeaders('user-a') })
  assert.equal(response.status, 200)
  const payload = await response.json() as {
    botId: string
    items: Array<{
      id: string
      botId: string
      entry: string
      kind: string
      title: string
      status: string
      target: BotTarget | null
      resolvedNode: { nodeId: string; kind: string } | null
      placementSource: string | null
      executorNodeId: string | null
      createdAt: string
      updatedAt?: string
      placement: { botId: string; source: string } | null
      workspaceId?: string
      taskId?: string
    }>
    limit: number
    hasMore: boolean
  }
  assert.equal(payload.botId, 'bot-a')
  assert.equal(payload.items.length, 6)
  const byEntry = new Map(payload.items.map((item) => [item.entry, item]))
  assert.deepEqual([...byEntry.keys()].sort(), ['agent-event', 'channel', 'cron', 'main-chat', 'task', 'workspace'])

  const channel = byEntry.get('channel')!
  assert.equal(channel.id, 'session-channel-a')
  assert.equal(channel.botId, 'bot-a')
  assert.equal(channel.kind, 'chat-turn')
  assert.equal(channel.status, 'idle')
  assert.deepEqual(channel.target, { kind: 'computer', computerId: 'computer-1' })
  assert.equal(channel.resolvedNode?.nodeId, 'computer-1')
  assert.equal(channel.placementSource, 'binding-compat')
  assert.equal(channel.executorNodeId, 'computer-1')
  assert.ok(channel.createdAt)
  assert.ok(channel.updatedAt)

  const workspace = byEntry.get('workspace')!
  assert.equal(workspace.id, 'ws-session-a')
  assert.equal(workspace.workspaceId, 'ws-a')
  assert.equal(workspace.resolvedNode?.nodeId, 'exec-1')
  assert.equal(workspace.placementSource, 'session')

  const task = byEntry.get('task')!
  assert.equal(task.id, 'task-a')
  assert.equal(task.taskId, 'task-a')
  assert.equal(task.placementSource, 'bot-default')

  const event = byEntry.get('agent-event')!
  assert.equal(event.id, 'agent-event-a')
  assert.equal(event.title, '事件工作项')
  assert.equal(event.placementSource, 'system-default')

  const cron = byEntry.get('cron')!
  assert.equal(cron.id, 'cron-a')
  assert.equal(cron.title, '每日心跳')
  assert.equal(cron.placementSource, 'explicit-user')

  // Leak row owned by user-b must not be returned for user-a.
  assert.equal(payload.items.some((item) => item.id === 'session-leak-a'), false)
})

test('work-items supports pagination, filters, and rejects invalid pagination input', async () => {
  const { app } = await createTestApp()
  const ids: string[] = []
  let cursor: string | undefined
  let pages = 0
  do {
    const url = `/api/bots/bot-a/work-items?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    const response = await app.request(url, { headers: authHeaders('user-a') })
    assert.equal(response.status, 200)
    const payload = await response.json() as { items: Array<{ id: string }>; hasMore: boolean; nextCursor?: string; limit: number }
    assert.equal(payload.limit, 2)
    assert.ok(payload.items.length <= 2)
    ids.push(...payload.items.map((item) => item.id))
    cursor = payload.nextCursor
    pages += 1
    if (!payload.hasMore) {
      assert.equal(cursor, undefined)
    }
  } while (cursor && pages < 10)
  assert.equal(new Set(ids).size, 6)
  assert.equal(ids.length, 6)
  assert.equal(pages, 3)

  const filtered = await app.request('/api/bots/bot-a/work-items?entry=channel&source=binding-compat&kind=chat-turn', {
    headers: authHeaders('user-a'),
  })
  assert.equal(filtered.status, 200)
  const filteredPayload = await filtered.json() as { items: Array<{ id: string }> }
  assert.deepEqual(filteredPayload.items.map((item) => item.id), ['session-channel-a'])

  for (const bad of ['limit=0', 'limit=101', 'limit=abc', 'cursor=not-a-cursor']) {
    const response = await app.request(`/api/bots/bot-a/work-items?${bad}`, { headers: authHeaders('user-a') })
    assert.equal(response.status, 400, bad)
    assert.equal((await response.json() as { code: string }).code, 'invalid_request')
  }
})

test('approvals projection includes pending computer approvals and owner-linked approval requests with isolation', async () => {
  const { app } = await createTestApp()
  const response = await app.request('/api/bots/bot-a/approvals?limit=100', { headers: authHeaders('user-a') })
  assert.equal(response.status, 200)
  const payload = await response.json() as {
    botId: string
    items: Array<{ id: string; botId: string; kind: string; status: string; title: string; tool?: string; computerId?: string; riskLevel?: string; createdAt: string }>
  }
  assert.equal(payload.botId, 'bot-a')
  assert.equal(payload.items.length, 2)
  assert.deepEqual(payload.items.map((item) => item.kind).sort(), ['approval-request', 'computer-approval'])
  assert.equal(payload.items.some((item) => item.id === 'approval-request-foreign'), false)
  const computerApproval = payload.items.find((item) => item.kind === 'computer-approval')!
  assert.equal(computerApproval.computerId, 'computer-1')
  assert.equal(computerApproval.tool, 'computer.click')
  assert.equal(computerApproval.status, 'pending')
  const requestApproval = payload.items.find((item) => item.kind === 'approval-request')!
  assert.equal(requestApproval.status, 'pending')
  assert.equal(requestApproval.riskLevel, 'medium')

  const filtered = await app.request('/api/bots/bot-a/approvals?kind=computer-approval', { headers: authHeaders('user-a') })
  const filteredPayload = await filtered.json() as { items: Array<{ kind: string }> }
  assert.equal(filteredPayload.items.length, 1)
  assert.equal(filteredPayload.items[0]?.kind, 'computer-approval')

  const botB = await app.request('/api/bots/bot-b/approvals', { headers: authHeaders('user-b') })
  assert.equal(botB.status, 200)
  const botBPayload = await botB.json() as { items: Array<{ id: string }> }
  assert.deepEqual(botBPayload.items.map((item) => item.id), ['approval-request-b'])
})

test('audit projection returns placement/resolved-and-denied events plus computer audit events with filters', async () => {
  const { app } = await createTestApp()
  const response = await app.request('/api/bots/bot-a/audit?limit=100', { headers: authHeaders('user-a') })
  assert.equal(response.status, 200)
  const payload = await response.json() as {
    botId: string
    items: Array<{
      id: string
      botId: string
      kind: string
      eventType: string
      status?: string
      entry?: string
      errorCode?: string
      actorId?: string
      placement?: { source: string; resolvedNode: { nodeId: string }; target: BotTarget }
      computerId?: string
      createdAt: string
    }>
  }
  assert.equal(payload.botId, 'bot-a')
  assert.deepEqual(payload.items.map((item) => item.kind).sort(), ['computer', 'placement', 'placement'])
  const resolved = payload.items.find((item) => item.status === 'resolved')!
  assert.equal(resolved.eventType, 'bot.placement.resolved')
  assert.equal(resolved.placement?.source, 'bot-default')
  assert.equal(resolved.placement?.resolvedNode.nodeId, 'cloud-exec-1')
  assert.equal(resolved.entry, 'main-chat')
  const denied = payload.items.find((item) => item.status === 'denied')!
  assert.equal(denied.eventType, 'bot.placement.denied')
  assert.equal(denied.errorCode, 'computer_offline')
  const computer = payload.items.find((item) => item.kind === 'computer')!
  assert.equal(computer.computerId, 'computer-1')
  assert.equal(computer.eventType, 'computer.tool.action')
  assert.equal(payload.items.some((item) => item.id === 'bot-b' || item.actorId === 'bot-b'), false)

  const placementOnly = await app.request('/api/bots/bot-a/audit?type=placement&limit=1', { headers: authHeaders('user-a') })
  assert.equal(placementOnly.status, 200)
  const placementPayload = await placementOnly.json() as { items: Array<{ kind: string }>; hasMore: boolean; nextCursor?: string }
  assert.equal(placementPayload.items.length, 1)
  assert.equal(placementPayload.items[0]?.kind, 'placement')
  assert.equal(placementPayload.hasMore, true)
  assert.ok(placementPayload.nextCursor)

  const computerOnly = await app.request('/api/bots/bot-a/audit?type=computer', { headers: authHeaders('user-a') })
  const computerPayload = await computerOnly.json() as { items: Array<{ kind: string; computerId?: string }> }
  assert.equal(computerPayload.items.length, 1)
  assert.equal(computerPayload.items[0]?.computerId, 'computer-1')
})

test('projection APIs enforce owner isolation, auth, unknown bot, and invalid bot id handling', async () => {
  const { app } = await createTestApp()
  for (const path of ['work-items', 'approvals', 'audit']) {
    const cross = await app.request(`/api/bots/bot-a/${path}`, { headers: authHeaders('user-b') })
    assert.equal(cross.status, 404, path)
    assert.equal((await cross.json() as { code: string }).code, 'bot_not_found')

    const unknown = await app.request(`/api/bots/missing-bot/${path}`, { headers: authHeaders('user-a') })
    assert.equal(unknown.status, 404, path)
    assert.equal((await unknown.json() as { code: string }).code, 'bot_not_found')

    const unauth = await app.request(`/api/bots/bot-a/${path}`)
    assert.equal(unauth.status, 401, path)

    const invalidBot = await app.request(`/api/bots/%20/${path}`, { headers: authHeaders('user-a') })
    assert.equal(invalidBot.status, 400, path)
    assert.equal((await invalidBot.json() as { code: string }).code, 'invalid_request')
  }

  // user-b can only see bot-b data; bot-a items/audit/approvals never leak.
  const workItemsB = await app.request('/api/bots/bot-b/work-items?limit=100', { headers: authHeaders('user-b') })
  const workPayloadB = await workItemsB.json() as { items: Array<{ id: string; botId: string; entry: string }> }
  assert.equal(workPayloadB.items.length, 2)
  assert.ok(workPayloadB.items.every((item) => item.botId === 'bot-b'))
  assert.equal(workPayloadB.items.some((item) => item.id === 'session-main-a' || item.id === 'task-a'), false)

  const auditB = await app.request('/api/bots/bot-b/audit?limit=100', { headers: authHeaders('user-b') })
  const auditPayloadB = await auditB.json() as { items: Array<{ botId: string; eventType: string; kind: string }> }
  assert.equal(auditPayloadB.items.length, 2)
  assert.ok(auditPayloadB.items.every((item) => item.botId === 'bot-b'))
  assert.ok(auditPayloadB.items.some((item) => item.kind === 'placement' && item.eventType === 'bot.placement.resolved'))
  assert.ok(auditPayloadB.items.some((item) => item.kind === 'computer'))
  assert.equal(auditPayloadB.items.some((item) => item.eventType === 'bot.placement.denied'), false)
})
