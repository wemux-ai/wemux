import assert from 'node:assert/strict'
import test from 'node:test'
import type { ConversationMessage } from '../../components/chat/conversation-types'
import { pickDefaultDmConversationForPeer, reconcileDmRealtimeMessage, resolveDmPeerSelectionId, settleDmOptimisticMessage } from './use-dm-chat-state'

const baseMessage = (id: string, text: string): ConversationMessage => ({
  id,
  role: 'user',
  text,
  createdAt: '2026-08-19T02:54:00.000Z',
  authorType: 'user',
  authorId: 'user-1',
})

test('settleDmOptimisticMessage replaces optimistic bubble when WS has not arrived yet', () => {
  const optimisticId = 'dm-optimistic-1'
  const current = [baseMessage('msg-0', '123'), baseMessage(optimisticId, 'aaa')]
  const confirmed = baseMessage('msg-1', 'aaa')

  const next = settleDmOptimisticMessage(current, optimisticId, confirmed)

  assert.deepEqual(next.map((message) => message.id), ['msg-0', 'msg-1'])
})

test('settleDmOptimisticMessage drops optimistic bubble when WS echo already appended confirmed message', () => {
  const optimisticId = 'dm-optimistic-1'
  const confirmed = baseMessage('msg-1', 'aaa')
  const current = [baseMessage('msg-0', '123'), baseMessage(optimisticId, 'aaa'), confirmed]

  const next = settleDmOptimisticMessage(current, optimisticId, confirmed)

  assert.deepEqual(next.map((message) => message.id), ['msg-0', 'msg-1'])
})

test('reconcileDmRealtimeMessage replaces the optimistic bubble on an early WS echo', () => {
  const clientMessageId = '11111111-1111-4111-8111-111111111111'
  const current = [baseMessage('msg-0', '123'), baseMessage(`dm-optimistic-${clientMessageId}`, 'aaa')]
  const next = reconcileDmRealtimeMessage(current, {
    id: 'msg-1',
    conversationId: 'conversation-1',
    role: 'user',
    senderId: 'user-1',
    content: 'aaa',
    contentType: 'text',
    createdAt: '2026-08-19T02:55:00.000Z',
    externalRef: { clientMessageId },
  })

  assert.deepEqual(next.map((message) => message.id), ['msg-0', 'msg-1'])
})

const createDmItem = (overrides: {
  id: string
  peerUserId: string
  pinnedAt?: string
  updatedAt?: string
  latestCreatedAt?: string
}) => ({
  conversation: {
    id: overrides.id,
    pinnedAt: overrides.pinnedAt,
    updatedAt: overrides.updatedAt ?? '2026-05-01T00:00:00.000Z',
  },
  peer: { userId: overrides.peerUserId, name: 'Peer' },
  messageCount: 0,
  latestMessage: overrides.latestCreatedAt
    ? { createdAt: overrides.latestCreatedAt }
    : undefined,
})

test('pickDefaultDmConversationForPeer prefers pinned then latest activity', () => {
  const items = [
    createDmItem({ id: 'old', peerUserId: 'peer-1', updatedAt: '2026-05-01T00:00:00.000Z', latestCreatedAt: '2026-05-01T00:00:00.000Z' }),
    createDmItem({ id: 'new', peerUserId: 'peer-1', updatedAt: '2026-05-09T00:00:00.000Z', latestCreatedAt: '2026-05-09T00:00:00.000Z' }),
    createDmItem({ id: 'other', peerUserId: 'peer-2', pinnedAt: '2026-05-10T00:00:00.000Z', updatedAt: '2026-05-10T00:00:00.000Z' }),
    createDmItem({ id: 'pinned', peerUserId: 'peer-1', pinnedAt: '2026-05-08T00:00:00.000Z', updatedAt: '2026-05-02T00:00:00.000Z' }),
  ]

  assert.equal(pickDefaultDmConversationForPeer(items, 'peer-1')?.conversation.id, 'pinned')
  assert.equal(pickDefaultDmConversationForPeer(items, 'peer-2')?.conversation.id, 'other')
  assert.equal(pickDefaultDmConversationForPeer(items, 'missing'), null)
})

test('pickDefaultDmConversationForPeer falls back to latest when none are pinned', () => {
  const items = [
    createDmItem({ id: 'old', peerUserId: 'peer-9', updatedAt: '2026-05-01T00:00:00.000Z' }),
    createDmItem({ id: 'mid', peerUserId: 'peer-9', latestCreatedAt: '2026-05-03T00:00:00.000Z', updatedAt: '2026-05-02T00:00:00.000Z' }),
    createDmItem({ id: 'new', peerUserId: 'peer-9', updatedAt: '2026-05-04T00:00:00.000Z' }),
  ]

  assert.equal(pickDefaultDmConversationForPeer(items, 'peer-9')?.conversation.id, 'new')
})


test('resolveDmPeerSelectionId switches from a non-default peer session to the preferred one', () => {
  const items = [
    createDmItem({ id: 'old', peerUserId: 'peer-1', updatedAt: '2026-05-01T00:00:00.000Z' }),
    createDmItem({ id: 'pinned', peerUserId: 'peer-1', pinnedAt: '2026-05-08T00:00:00.000Z', updatedAt: '2026-05-02T00:00:00.000Z' }),
  ]
  // Stuck on an old session with the same peer — click must move to pinned/default.
  assert.equal(resolveDmPeerSelectionId(items, 'peer-1', 'old'), 'pinned')
  // Already on the preferred session — no-op.
  assert.equal(resolveDmPeerSelectionId(items, 'peer-1', 'pinned'), null)
  // Unknown peer — no-op.
  assert.equal(resolveDmPeerSelectionId(items, 'missing', 'old'), null)
})
