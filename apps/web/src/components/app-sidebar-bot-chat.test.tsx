import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, MainChatSession } from '@shared/types'
import {
  buildSidebarBotChatEntries,
  DEFAULT_SIDEBAR_BOT_CHAT_EXPANDED,
  parseSidebarBotChatExpanded,
  readSidebarBotChatExpanded,
  resolveActiveSidebarBotChat,
  SIDEBAR_BOT_CHAT_EXPANDED_STORAGE_KEY,
  writeSidebarBotChatExpanded,
  type SidebarBotChatEntry,
} from './app-sidebar-bot-chat'
import { AppSidebarBotChatSection } from './app-sidebar-bot-chat-section'

const makeAgent = (overrides: Partial<AgentRecord> & {
  role?: string
  workspaceIds?: string[]
  visibility?: 'private' | 'workspace'
  enabled?: boolean
  archived?: boolean
  isPrimary?: boolean
} = {}): AgentRecord => {
  const {
    role = 'Engineer',
    workspaceIds = ['ws-1'],
    visibility = 'workspace',
    enabled = true,
    archived = false,
    isPrimary = false,
    ...rest
  } = overrides
  return {
    id: rest.id ?? 'bot-1',
    name: rest.name ?? 'Builder',
    type: rest.type ?? 'custom',
    status: rest.status ?? 'offline',
    endpoint: rest.endpoint ?? null,
    ownerUserId: rest.ownerUserId ?? 'user-1',
    config: rest.config ?? writeCustomAgentConfig({}, {
      role,
      workspaceIds,
      visibility,
      enabled,
      archived,
      isPrimary,
    }),
    createdAt: rest.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: rest.updatedAt ?? '2026-01-01T00:00:00.000Z',
    lastHeartbeatAt: rest.lastHeartbeatAt ?? null,
    workDir: rest.workDir ?? '/tmp/wemux/agents/bot-1/workdir',
    workDirStatus: rest.workDirStatus ?? 'ready',
  }
}

const makeSession = (overrides: Partial<MainChatSession> & { id: string }): MainChatSession => ({
  title: overrides.id,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const createFakeStorage = (options: { throwOnRead?: boolean; throwOnWrite?: boolean } = {}) => {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => {
      if (options.throwOnRead) throw new Error('read failed')
      return values.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (options.throwOnWrite) throw new Error('write failed')
      values.set(key, value)
    },
  }
}

test('sidebar Bot chat entries list accessible Bots once with visible sessions and the org CEO Bot first', () => {
  const ceo = makeAgent({ id: 'ceo', name: 'CEO Bot', role: 'CEO Bot', workspaceIds: [], visibility: 'workspace', isPrimary: true })
  const shared = makeAgent({ id: 'shared', name: 'Shared Bot', ownerUserId: 'user-2', workspaceIds: ['ws-1'], visibility: 'workspace', role: 'Reviewer' })
  const sharedDuplicate = makeAgent({ id: 'shared', name: 'Shared Bot Duplicate', ownerUserId: 'user-2', workspaceIds: ['ws-1'], visibility: 'workspace' })
  const privateOther = makeAgent({ id: 'private-other', name: 'Other Private', ownerUserId: 'user-2', workspaceIds: ['ws-1'], visibility: 'private' })
  const privateOwn = makeAgent({ id: 'private-own', name: 'My Private', ownerUserId: 'user-1', workspaceIds: ['ws-1'], visibility: 'private' })
  const disabled = makeAgent({ id: 'disabled', name: 'Disabled Bot', ownerUserId: 'user-1', workspaceIds: ['ws-1'], enabled: false })
  const archivedWithSession = makeAgent({ id: 'archived', name: 'Archived Bot', ownerUserId: 'user-1', workspaceIds: ['ws-1'], archived: true })
  const mainAgent = makeAgent({ id: 'main', name: 'Main Internal', type: 'main' })

  const sessions: MainChatSession[] = [
    makeSession({ id: 'ceo-old', title: 'CEO sync', customAgentId: 'ceo', workspaceId: 'ws-1', ownerUserId: 'user-1', updatedAt: '2026-01-02T00:00:00.000Z' }),
    makeSession({ id: 'ceo-legacy', title: 'Legacy org chat', workspaceId: 'ws-1', ownerUserId: 'user-1', updatedAt: '2026-01-01T00:00:00.000Z' }),
    makeSession({ id: 'ceo-other-workspace', title: 'Other org chat', customAgentId: 'ceo', workspaceId: 'ws-2', ownerUserId: 'user-1' }),
    makeSession({ id: 'shared-pinned', title: 'Pinned review', customAgentId: 'shared', workspaceId: 'ws-1', ownerUserId: 'user-2', pinnedAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
    makeSession({ id: 'shared-recent', title: 'Recent review', customAgentId: 'shared', workspaceId: 'ws-1', ownerUserId: 'user-2', updatedAt: '2026-03-01T00:00:00.000Z' }),
    makeSession({ id: 'private-other-session', title: 'Other private chat', customAgentId: 'private-other', workspaceId: 'ws-1', ownerUserId: 'user-2' }),
    makeSession({ id: 'archived-session', title: 'Archived history', customAgentId: 'archived', workspaceId: 'ws-1', ownerUserId: 'user-1' }),
    makeSession({ id: 'ghost-session', title: '来自 Ghost Bot 的消息', customAgentId: 'ghost', workspaceId: 'ws-1', ownerUserId: 'user-1' }),
    makeSession({ id: 'foreign-session', title: 'Foreign history', customAgentId: 'foreign', workspaceId: 'ws-1', ownerUserId: 'user-2' }),
  ]

  const entries = buildSidebarBotChatEntries({
    agents: [ceo, shared, sharedDuplicate, privateOther, privateOwn, disabled, archivedWithSession, mainAgent],
    sessions,
    primaryAgentId: 'ceo',
    currentUserId: 'user-1',
    workspaceId: 'ws-1',
  })

  assert.deepEqual(entries.map((entry) => entry.id), ['ceo', 'shared', 'private-own', 'archived', 'ghost'])
  assert.equal(entries.filter((entry) => entry.isPrimary).length, 1)
  assert.equal(entries[0].id, 'ceo')
  assert.equal(entries[0].isPrimary, true)
  assert.equal(entries[0].canCreateSession, true)
  assert.deepEqual(entries[0].sessions.map((session) => session.id), ['ceo-old', 'ceo-legacy'])

  const sharedEntry = entries.find((entry) => entry.id === 'shared')
  assert.deepEqual(sharedEntry?.sessions.map((session) => session.id), ['shared-pinned', 'shared-recent'])
  assert.equal(sharedEntry?.isPrimary, false)

  const archivedEntry = entries.find((entry) => entry.id === 'archived')
  assert.equal(archivedEntry?.canCreateSession, false)
  assert.equal(archivedEntry?.isEnabled, false)

  const ghostEntry = entries.find((entry) => entry.id === 'ghost')
  assert.equal(ghostEntry?.name, 'Ghost Bot')
  assert.equal(ghostEntry?.canCreateSession, false)
  assert.deepEqual(ghostEntry?.sessions.map((session) => session.id), ['ghost-session'])

  assert.equal(entries.some((entry) => entry.id === 'private-other'), false)
  assert.equal(entries.some((entry) => entry.id === 'disabled'), false)
  assert.equal(entries.some((entry) => entry.id === 'main'), false)
  assert.equal(entries.some((entry) => entry.id === 'foreign'), false)
})

test('sidebar Bot chat entries respect the current viewer permission scope', () => {
  const privateOther = makeAgent({ id: 'private-other', name: 'Other Private', ownerUserId: 'user-2', workspaceIds: ['ws-1'], visibility: 'private' })
  const privateOwn = makeAgent({ id: 'private-own', name: 'My Private', ownerUserId: 'user-1', workspaceIds: ['ws-1'], visibility: 'private' })
  const entries = buildSidebarBotChatEntries({
    agents: [privateOther, privateOwn],
    sessions: [
      makeSession({ id: 'other-session', customAgentId: 'private-other', workspaceId: 'ws-1', ownerUserId: 'user-2' }),
      makeSession({ id: 'own-session', customAgentId: 'private-own', workspaceId: 'ws-1', ownerUserId: 'user-1' }),
    ],
    primaryAgentId: 'private-own',
    currentUserId: 'user-2',
    workspaceId: 'ws-1',
  })

  assert.deepEqual(entries.map((entry) => entry.id), ['private-other'])
  assert.equal(entries[0].isPrimary, false)
  assert.deepEqual(entries[0].sessions.map((session) => session.id), ['other-session'])
})

test('sidebar Bot chat expanded preference defaults to expanded and persists through storage', () => {
  assert.equal(DEFAULT_SIDEBAR_BOT_CHAT_EXPANDED, true)
  assert.equal(parseSidebarBotChatExpanded(null), true)
  assert.equal(parseSidebarBotChatExpanded('true'), true)
  assert.equal(parseSidebarBotChatExpanded('false'), false)
  assert.equal(parseSidebarBotChatExpanded('unexpected'), true)

  const storage = createFakeStorage()
  assert.equal(readSidebarBotChatExpanded(storage), true)
  writeSidebarBotChatExpanded(false, storage)
  assert.equal(storage.values.get(SIDEBAR_BOT_CHAT_EXPANDED_STORAGE_KEY), 'false')
  assert.equal(readSidebarBotChatExpanded(storage), false)
  writeSidebarBotChatExpanded(true, storage)
  assert.equal(readSidebarBotChatExpanded(storage), true)

  assert.equal(readSidebarBotChatExpanded(createFakeStorage({ throwOnRead: true })), true)
  assert.doesNotThrow(() => writeSidebarBotChatExpanded(false, createFakeStorage({ throwOnWrite: true })))
})

test('resolveActiveSidebarBotChat highlights the active Bot and session only on /chat', () => {
  const sessions = [
    makeSession({ id: 'session-1', customAgentId: 'ceo' }),
    makeSession({ id: 'session-2', customAgentId: 'shared' }),
  ]

  assert.deepEqual(resolveActiveSidebarBotChat({ currentPath: '/dashboard', selectedMainChatSessionId: 'session-1', sessions }), {
    activeBotId: '',
    activeSessionId: '',
  })
  assert.deepEqual(resolveActiveSidebarBotChat({
    currentPath: '/chat',
    routeAgentId: 'shared',
    routeSessionId: 'session-2',
    selectedMainChatSessionId: 'session-1',
    sessions,
  }), { activeBotId: 'shared', activeSessionId: 'session-2' })
  assert.deepEqual(resolveActiveSidebarBotChat({
    currentPath: '/chat',
    selectedMainChatSessionId: 'session-1',
    sessions,
  }), { activeBotId: 'ceo', activeSessionId: 'session-1' })
  assert.deepEqual(resolveActiveSidebarBotChat({
    currentPath: '/chat',
    selectedSidebarAgentId: 'shared',
    selectedMainChatSessionId: 'missing',
    sessions,
  }), { activeBotId: 'shared', activeSessionId: 'missing' })
})

test('sidebar Bot chat UI shows one row per Bot without collapse, new-session, or child-session controls', () => {
  const entries: SidebarBotChatEntry[] = [
    {
      id: 'ceo',
      name: 'CEO Bot',
      role: 'CEO Bot',
      avatarUrl: '',
      isPrimary: true,
      isEnabled: true,
      canCreateSession: true,
      sessions: [
        {
          id: 'session-1',
          agentId: 'ceo',
          title: 'CEO sync',
          preview: 'Latest message',
          updatedAt: '2026-01-02T00:00:00.000Z',
          pinned: false,
          running: false,
        },
      ],
    },
    {
      id: 'shared',
      name: 'Shared Bot',
      role: 'Reviewer',
      avatarUrl: '',
      isPrimary: false,
      isEnabled: true,
      canCreateSession: true,
      sessions: [],
    },
  ]
  const noop = () => undefined

  // Legacy sidebar props (collapsed preference, session creation and selection callbacks) remain accepted,
  // but the Bot group stays visible and never exposes per-Bot new-chat or nested session controls.
  const legacyCollapsed = renderToStaticMarkup(
    <AppSidebarBotChatSection
      entries={entries}
      loading={false}
      expanded={false}
      activeBotId="ceo"
      activeSessionId="session-1"
      hasUnread={false}
      creatingSessionBotId="shared"
      onToggleExpanded={noop}
      onSelectBot={noop}
      onSelectSession={noop}
      onStartNewSession={noop}
      onCreateBot={noop}
    />,
  )
  assert.match(legacyCollapsed, /data-testid="sidebar-bot-chat-list"/)
  assert.match(legacyCollapsed, /data-testid="sidebar-bot-chat-count"[^>]*>2</)
  assert.match(legacyCollapsed, /data-testid="sidebar-bot-open-ceo"[^>]*aria-current="page"/)
  assert.match(legacyCollapsed, /data-testid="sidebar-bot-open-shared"/)
  assert.equal((legacyCollapsed.match(/data-testid="sidebar-bot-primary-badge"/g) ?? []).length, 1)
  assert.match(legacyCollapsed, /title="(新建 Bot|New Bot)"[^>]*data-testid="sidebar-bot-create"/)
  assert.doesNotMatch(legacyCollapsed, /sidebar-bot-chat-toggle/)
  assert.doesNotMatch(legacyCollapsed, /aria-expanded=/)
  assert.doesNotMatch(legacyCollapsed, /sidebar-bot-new-session-/)
  assert.doesNotMatch(legacyCollapsed, /sidebar-bot-sessions-/)
  assert.doesNotMatch(legacyCollapsed, /sidebar-bot-session-/)
  assert.doesNotMatch(legacyCollapsed, /CEO sync/)
  assert.doesNotMatch(legacyCollapsed, /新建 <|New chat with/)

  const expanded = renderToStaticMarkup(
    <AppSidebarBotChatSection
      entries={entries}
      loading={false}
      expanded
      activeBotId="shared"
      activeSessionId=""
      hasUnread
      onToggleExpanded={noop}
      onSelectBot={noop}
      onSelectSession={noop}
      onStartNewSession={noop}
      onCreateBot={noop}
    />,
  )
  assert.match(expanded, /data-testid="sidebar-bot-chat-list"/)
  assert.match(expanded, /data-testid="sidebar-bot-open-shared"[^>]*aria-current="page"/)
  assert.doesNotMatch(expanded, /data-testid="sidebar-bot-open-ceo"[^>]*aria-current="page"/)
  assert.match(expanded, /aria-label="unread"/)
  assert.doesNotMatch(expanded, /sidebar-bot-new-session-/)
  assert.doesNotMatch(expanded, /sidebar-bot-session-session-1/)

  const empty = renderToStaticMarkup(
    <AppSidebarBotChatSection
      entries={[]}
      loading={false}
      activeBotId=""
      hasUnread={false}
      onSelectBot={noop}
      onCreateBot={noop}
    />,
  )
  assert.match(empty, /data-testid="sidebar-bot-chat-empty"/)
  assert.match(empty, /title="(新建 Bot|New Bot)"[^>]*data-testid="sidebar-bot-create"/)
})

test('sidebar Bot chat section source no longer renders collapse chevrons or new-session controls', () => {
  const sectionSource = readFileSync(new URL('./app-sidebar-bot-chat-section.tsx', import.meta.url), 'utf8')
  assert.equal(sectionSource.includes('ChevronRight'), false)
  assert.equal(sectionSource.includes('MessageSquarePlus'), false)
  assert.equal(sectionSource.includes('onStartNewSession'), true)
  assert.equal(sectionSource.includes('onStartNewSession('), false)
  assert.equal(/entry\.sessions\b/.test(sectionSource), false)
})

test('app sidebar no longer renders flat Bot chat or Computers top entries and mounts the Bot chat group after Projects', () => {
  const sidebarSource = readFileSync(new URL('./app-sidebar.tsx', import.meta.url), 'utf8')
  assert.equal(/label:\s*t\("nav\.projectManagerAgent"\)/.test(sidebarSource), false)
  assert.equal(/label:\s*t\("nav\.computers"\)/.test(sidebarSource), false)
  assert.equal(sidebarSource.includes('path: "/chat"'), false)
  assert.equal(sidebarSource.includes('path: "/computers"'), false)
  assert.equal(sidebarSource.includes('<AppSidebarBotChatSection'), true)
  assert.equal(sidebarSource.includes("path=\"/execution\""), true)
  const projectsSectionIndex = sidebarSource.indexOf("title={t('sidebar.projects')}")
  const botChatSectionIndex = sidebarSource.indexOf('<AppSidebarBotChatSection')
  const systemSectionIndex = sidebarSource.indexOf("{t('sidebar.system')}")
  assert.equal(projectsSectionIndex > 0, true)
  assert.equal(botChatSectionIndex > projectsSectionIndex, true)
  assert.equal(botChatSectionIndex < systemSectionIndex, true)
})
