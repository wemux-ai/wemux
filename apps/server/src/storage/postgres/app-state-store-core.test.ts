import assert from 'node:assert/strict'
import test from 'node:test'
import type { MainChatSession } from '@shared/types'
import { getMainChatSessionById, setMainChatSessionVisibility } from './app-state-store-core'
import { uiStateCache } from './app-state-store-core-cache'
import { normalizeMainChatSessions } from './app-state-store-core-mappers'

const buildSession = (id: string, overrides: Partial<MainChatSession> = {}): MainChatSession => ({
  id,
  title: overrides.title ?? id,
  messages: overrides.messages ?? [],
  visibility: overrides.visibility,
  createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
  updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
})

test('getMainChatSessionById returns a cloned session or null when missing', () => {
  const session = buildSession('main-chat-lookup-1')
  uiStateCache.mainChatSessions.push(session)

  const found = getMainChatSessionById(session.id)
  assert.ok(found)
  assert.equal(found?.id, session.id)
  assert.notEqual(found, session)

  assert.equal(getMainChatSessionById('does-not-exist'), null)
})

test('normalizeMainChatSessions preserves valid contextCompaction and drops malformed values', () => {
  const base = buildSession('main-chat-compaction-1')
  const compaction = {
    version: 1 as const,
    status: 'compacted' as const,
    fingerprint: 'fp-1',
    compactedAt: '2027-01-01T00:00:00.000Z',
    sourceMessageCount: 24,
    compactedMessageCount: 18,
    keptRecentCount: 6,
    estimatedTokensBefore: 5000,
    estimatedTokensAfter: 1200,
    summaryText: '摘要',
    toolStates: [{ name: 'read_file', status: 'completed' as const, summary: 'read_file(file)' }],
  }
  const normalized = normalizeMainChatSessions([
    { ...base, contextCompaction: compaction },
    { ...buildSession('main-chat-compaction-2'), contextCompaction: { version: 2, summaryText: '' } as never },
  ])

  const restored = normalized.sessions.find((session) => session.id === 'main-chat-compaction-1')
  assert.deepEqual(restored?.contextCompaction, compaction)
  const dropped = normalized.sessions.find((session) => session.id === 'main-chat-compaction-2')
  assert.equal(dropped?.contextCompaction, undefined)
})

test('setMainChatSessionVisibility mutates the cached session and returns null for unknown ids', () => {
  const session = buildSession('main-chat-visibility-1')
  uiStateCache.mainChatSessions.push(session)

  const updated = setMainChatSessionVisibility(session.id, 'private')
  assert.ok(updated)
  assert.equal(updated?.visibility, 'private')

  const persisted = getMainChatSessionById(session.id)
  assert.equal(persisted?.visibility, 'private')

  assert.equal(setMainChatSessionVisibility('does-not-exist', 'public'), null)
})
