import assert from 'node:assert/strict'
import test from 'node:test'
import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, MainChatSession } from '@shared/types'
import {
  buildDesktopOverlaySnapshot,
  buildMainChatRouteForBot,
  findActiveMainChatSessionForBot,
  mapOverlayStatus,
  resolveDesktopOverlayCommand,
} from './desktop-overlay-bridge'

const agent = (id: string, name: string, overrides: Partial<AgentRecord> = {}): AgentRecord => ({
  id,
  name,
  type: 'custom',
  status: 'online',
  endpoint: null,
  config: writeCustomAgentConfig({}, { enabled: true, isPrimary: id === 'bot-primary' }),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastHeartbeatAt: null,
  workDir: `/tmp/${id}`,
  workDirStatus: 'ready',
  ...overrides,
})

const session = (overrides: Partial<MainChatSession> = {}): MainChatSession => ({
  id: `session-${overrides.customAgentId ?? 'primary'}`,
  title: 'secret title that must never reach the overlay',
  customAgentId: 'bot-alpha',
  agentRunningStatus: 'thinking',
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:05:00.000Z',
  ...overrides,
})

test('mapOverlayStatus maps Wemux runtime statuses to the overlay contract', () => {
  assert.equal(mapOverlayStatus('thinking'), 'running')
  assert.equal(mapOverlayStatus('executing'), 'running')
  assert.equal(mapOverlayStatus('waiting'), 'waiting')
  assert.equal(mapOverlayStatus('complete'), 'completed')
  assert.equal(mapOverlayStatus('error'), 'error')
  assert.equal(mapOverlayStatus('idle'), 'idle')
  assert.equal(mapOverlayStatus(undefined), 'idle')
})

test('snapshot includes enabled Bots as idle, merges sessions by priority, and drops sensitive fields', () => {
  const agents = [
    agent('bot-primary', 'Primary Bot'),
    agent('bot-alpha', 'Alpha'),
    agent('bot-beta', 'Beta'),
    agent('bot-disabled', 'Disabled', { config: writeCustomAgentConfig({}, { enabled: false }) }),
    agent('main-agent', 'Main', { type: 'main' }),
  ]
  const snapshot = buildDesktopOverlaySnapshot({
    locale: 'en',
    agents,
    primaryAgentId: 'bot-primary',
    mainChatSessions: [
      session({ id: 's1', customAgentId: 'bot-alpha', agentRunningStatus: 'complete', updatedAt: '2026-12-29T10:01:00.000Z' }),
      session({ id: 's2', customAgentId: 'bot-alpha', agentRunningStatus: 'executing', updatedAt: '2026-12-29T10:02:00.000Z' }),
      session({ id: 's3', customAgentId: 'bot-beta', agentRunningStatus: 'waiting', updatedAt: '2026-12-29T10:03:00.000Z' }),
      session({ id: 's4', customAgentId: undefined, agentRunningStatus: 'thinking', updatedAt: '2026-12-29T10:04:00.000Z' }),
    ],
  })

  assert.equal(snapshot.locale, 'en')
  assert.deepEqual(snapshot.bots.map((bot) => bot.id), ['bot-beta', 'bot-primary', 'bot-alpha'])
  const alpha = snapshot.bots.find((bot) => bot.id === 'bot-alpha')
  assert.equal(alpha?.status, 'running')
  assert.equal(alpha?.canStop, true)
  assert.equal(alpha?.updatedAt, Date.parse('2026-12-29T10:02:00.000Z'))
  const primary = snapshot.bots.find((bot) => bot.id === 'bot-primary')
  assert.equal(primary?.status, 'running')
  assert.equal(primary?.canStop, true)
  assert.equal(snapshot.bots.some((bot) => bot.id === 'bot-disabled'), false)
  assert.equal(snapshot.bots.some((bot) => bot.id === 'main-agent'), false)
  assert.equal(JSON.stringify(snapshot).includes('secret title'), false)
  assert.equal(JSON.stringify(snapshot).includes('session-'), false)
  for (const bot of snapshot.bots) {
    assert.deepEqual(Object.keys(bot).sort(), ['canStop', 'id', 'name', 'status', 'updatedAt'])
  }
})

test('snapshot keeps idle Bots reachable and caps the list', () => {
  const agents = Array.from({ length: 30 }, (_, index) => agent(`bot-${index}`, `Bot ${index}`))
  const snapshot = buildDesktopOverlaySnapshot({
    locale: 'zh',
    agents,
    primaryAgentId: 'bot-0',
    mainChatSessions: [],
  })
  assert.equal(snapshot.bots.length, 24)
  assert.equal(snapshot.bots.every((bot) => bot.status === 'idle' && bot.canStop === false), true)
})

test('findActiveMainChatSessionForBot prefers the selected active session and ignores idle sessions', () => {
  const sessions = [
    session({ id: 'old', customAgentId: 'bot-alpha', agentRunningStatus: 'executing', updatedAt: '2026-12-29T10:00:00.000Z' }),
    session({ id: 'selected', customAgentId: 'bot-alpha', agentRunningStatus: 'waiting', updatedAt: '2026-12-29T09:00:00.000Z' }),
    session({ id: 'idle', customAgentId: 'bot-alpha', agentRunningStatus: 'idle', updatedAt: '2026-12-29T11:00:00.000Z' }),
    session({ id: 'other', customAgentId: 'bot-beta', agentRunningStatus: 'executing', updatedAt: '2026-12-29T11:00:00.000Z' }),
  ]
  assert.equal(findActiveMainChatSessionForBot({
    mainChatSessions: sessions,
    botId: 'bot-alpha',
    primaryAgentId: 'bot-primary',
    selectedMainChatSessionId: 'selected',
  })?.id, 'selected')
  assert.equal(findActiveMainChatSessionForBot({
    mainChatSessions: sessions,
    botId: 'bot-alpha',
    primaryAgentId: 'bot-primary',
    selectedMainChatSessionId: 'idle',
  })?.id, 'old')
  assert.equal(findActiveMainChatSessionForBot({
    mainChatSessions: sessions,
    botId: 'bot-alpha',
    primaryAgentId: 'bot-primary',
    selectedMainChatSessionId: 'other',
  })?.id, 'old')
  assert.equal(findActiveMainChatSessionForBot({
    mainChatSessions: sessions,
    botId: 'bot-missing',
    primaryAgentId: 'bot-primary',
  }), null)
})

test('overlay commands resolve only open-chat and stop-bot through existing main-chat sessions', () => {
  const sessions = [
    session({ id: 'active', customAgentId: 'bot-alpha', agentRunningStatus: 'executing' }),
  ]
  assert.deepEqual(resolveDesktopOverlayCommand(
    { id: 'cmd-1', type: 'open-chat', botId: 'bot-alpha' },
    { mainChatSessions: sessions, primaryAgentId: 'bot-primary' },
  ), { ok: true, action: 'open-chat', botId: 'bot-alpha' })
  assert.deepEqual(resolveDesktopOverlayCommand(
    { id: 'cmd-2', type: 'stop-bot', botId: 'bot-alpha' },
    { mainChatSessions: sessions, primaryAgentId: 'bot-primary' },
  ), { ok: true, action: 'stop-bot', botId: 'bot-alpha', sessionId: 'active' })
  assert.deepEqual(resolveDesktopOverlayCommand(
    { id: 'cmd-3', type: 'stop-bot', botId: 'bot-beta' },
    { mainChatSessions: sessions, primaryAgentId: 'bot-primary' },
  ), { ok: false, error: 'no_active_session' })
  for (const type of ['approve', 'reject', 'respond', 'permission', 'unknown']) {
    assert.deepEqual(resolveDesktopOverlayCommand(
      { id: 'cmd-bad', type, botId: 'bot-alpha' },
      { mainChatSessions: sessions, primaryAgentId: 'bot-primary' },
    ), { ok: false, error: 'unsupported_command' })
  }
  assert.deepEqual(resolveDesktopOverlayCommand(null, { mainChatSessions: sessions }), { ok: false, error: 'invalid_command' })
  assert.deepEqual(resolveDesktopOverlayCommand({ type: 'open-chat', botId: '  ' }, { mainChatSessions: sessions }), { ok: false, error: 'invalid_bot_id' })
})

test('main chat route builder targets the existing chat page with an encoded agentId', () => {
  assert.equal(buildMainChatRouteForBot('bot-alpha'), '/chat?agentId=bot-alpha')
  assert.equal(buildMainChatRouteForBot(' bot/alpha '), '/chat?agentId=bot%2Falpha')
})
