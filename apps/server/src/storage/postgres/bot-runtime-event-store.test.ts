// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Isolated temporary Postgres database with core migrations applied.
// [OUTPUT]: Verifies bot_runtime_events insert/redaction/filter/pagination and service-level node offline mapping.
// [POS]: Focused Postgres integration test for task #68 diagnostics; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import test from 'node:test'

import { closePostgres, switchDatabaseConnection } from './db'
import { listBotRuntimeEvents, recordBotRuntimeEvent } from './bot-runtime-event-store'
import {
  resolveTestDbUrl,
  withTempDatabase,
} from './migration-database.test-helper'
import { recordBotInterruption, recordBotNodeOffline } from '../../services/bot-runtime-diagnostics'

const withDatabaseUrl = async (
  connectionString: string,
  run: () => Promise<void>,
) => {
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = connectionString
  try {
    const switched = await switchDatabaseConnection(connectionString)
    assert.equal(switched.ok, true, switched.ok ? '' : switched.message)
    await run()
  } finally {
    if (previous === undefined) {
      delete process.env.DATABASE_URL
    } else {
      process.env.DATABASE_URL = previous
    }
    await closePostgres().catch(() => undefined)
  }
}

test('bot runtime event store records redacted structured events with owner-scoped filters and pagination', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'bot_runtime_store', async (database) => {
    await withDatabaseUrl(database.connectionString, async () => {
      const first = await recordBotRuntimeEvent({
        occurredAt: '2027-01-01T00:00:01.000Z',
        kind: 'interruption',
        reason: 'model_error',
        surface: 'main_chat',
        sessionId: 'session-a',
        botId: 'bot-a',
        nodeId: 'node-a',
        ownerUserId: 'owner-a',
        errorCode: 'http_401',
        summary: 'provider failed with api_key=sk-1234567890abcdef and Bearer abcdef123456',
        metadata: {
          model: 'openai/gpt-5',
          apiKey: 'sk-should-not-persist',
          prompt: 'conversation body must not persist',
          attempts: 2,
        },
      })
      assert.equal(first.summary.includes('sk-1234567890abcdef'), false)
      assert.equal(first.summary.includes('abcdef123456'), false)
      assert.match(first.summary, /\[REDACTED\]/)
      assert.equal(first.metadata?.apiKey, undefined)
      assert.equal(first.metadata?.prompt, undefined)
      assert.equal(first.metadata?.model, 'openai/gpt-5')
      assert.equal(first.metadata?.attempts, 2)

      const viaService = await recordBotInterruption({
        occurredAt: '2027-01-01T00:00:02.000Z',
        reason: 'user_cancel',
        surface: 'channel',
        sessionId: 'session-a',
        botId: 'bot-a',
        nodeId: 'node-a',
        ownerUserId: 'owner-a',
        errorCode: 'user_stop',
        summary: '用户已停止',
        metadata: { channel: 'feishu' },
      })
      assert.ok(viaService)
      assert.equal(viaService?.kind, 'interruption')
      assert.equal(viaService?.reason, 'user_cancel')

      const third = await recordBotNodeOffline({
        occurredAt: '2027-01-01T00:00:03.000Z',
        nodeId: 'node-a',
        executorName: 'Office Mac',
        ownerUserId: 'owner-a',
        reasonRaw: 'executor heartbeat timed out',
        summary: 'executor heartbeat timed out',
        metadata: { runningTaskCount: 1 },
      })
      assert.ok(third)
      assert.equal(third?.kind, 'node_offline')
      assert.equal(third?.reason, 'heartbeat_timeout')
      assert.equal(third?.errorCode, 'heartbeat_timeout')
      assert.equal(third?.surface, 'worker')

      await recordBotNodeOffline({
        occurredAt: '2027-01-01T00:00:04.000Z',
        nodeId: 'node-b',
        ownerUserId: 'owner-b',
        reasonRaw: 'executor websocket disconnected',
      })

      const allForOwnerA = await listBotRuntimeEvents({ ownerUserId: 'owner-a' })
      assert.deepEqual(allForOwnerA.events.map((item) => item.occurredAt), [
        '2027-01-01T00:00:03.000Z',
        '2027-01-01T00:00:02.000Z',
        '2027-01-01T00:00:01.000Z',
      ])
      assert.equal(allForOwnerA.nextCursor, null)

      const sessionEvents = await listBotRuntimeEvents({ ownerUserId: 'owner-a', sessionId: 'session-a' })
      assert.equal(sessionEvents.events.length, 2)
      assert.equal(sessionEvents.events.every((item) => item.sessionId === 'session-a'), true)

      const nodeOfflineOnly = await listBotRuntimeEvents({ ownerUserId: 'owner-a', kind: 'node_offline' })
      assert.equal(nodeOfflineOnly.events.length, 1)
      assert.equal(nodeOfflineOnly.events[0]?.reason, 'heartbeat_timeout')

      const pageOne = await listBotRuntimeEvents({ ownerUserId: 'owner-a', limit: 2 })
      assert.equal(pageOne.events.length, 2)
      assert.ok(pageOne.nextCursor)
      const pageTwo = await listBotRuntimeEvents({ ownerUserId: 'owner-a', limit: 2, cursor: pageOne.nextCursor })
      assert.equal(pageTwo.events.length, 1)
      assert.equal(pageTwo.events[0]?.occurredAt, '2027-01-01T00:00:01.000Z')
      assert.equal(pageTwo.nextCursor, null)

      const otherOwner = await listBotRuntimeEvents({ ownerUserId: 'owner-b' })
      assert.equal(otherOwner.events.length, 1)
      assert.equal(otherOwner.events[0]?.nodeId, 'node-b')
      assert.equal(otherOwner.events[0]?.errorCode, 'websocket_disconnected')
    })
  })
})
