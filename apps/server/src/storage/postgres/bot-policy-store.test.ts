// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: A Postgres connection string with core migrations applied.
// [OUTPUT]: Verifies bot_runtime_policies upsert/get/delete and persisted target parts.
// [POS]: Focused Postgres integration test for the A1 policy store; skips when Postgres is unavailable.

import assert from 'node:assert/strict'
import test from 'node:test'

import { Pool } from 'pg'

import { postgresBotRuntimePolicyStore } from './bot-policy-store'
import { closePostgres } from './db'

const resolveDbUrl = () => (
  process.env.DATABASE_URL?.trim()
  || process.env.POSTGRES_URL?.trim()
  || 'postgres://vibemux:vibemux@127.0.0.1:5434/vibemux'
)

const isDbAvailable = async (connectionString: string) => {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 2500 })
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  } finally {
    await pool.end().catch(() => undefined)
  }
}

test('bot runtime policy store upserts, reads, updates, and deletes by botId', async (t) => {
  const connectionString = resolveDbUrl()
  if (!(await isDbAvailable(connectionString))) {
    t.skip('Postgres unavailable')
    return
  }
  process.env.DATABASE_URL = connectionString
  const botId = `a1-test-bot-${crypto.randomUUID()}`
  try {
    const created = await postgresBotRuntimePolicyStore.upsertPolicy({
      botId,
      ownerUserId: 'user-a',
      defaultTarget: { kind: 'computer', computerId: 'computer-1' },
      allowAgentChoice: false,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      createdByUserId: 'user-a',
      updatedByUserId: 'user-a',
    })
    assert.deepEqual(created.defaultTarget, { kind: 'computer', computerId: 'computer-1' })
    assert.equal((await postgresBotRuntimePolicyStore.getPolicy(botId))?.ownerUserId, 'user-a')

    const updated = await postgresBotRuntimePolicyStore.upsertPolicy({
      botId,
      ownerUserId: 'user-a',
      defaultTarget: { kind: 'executor', executorId: 'exec-1' },
      allowAgentChoice: true,
      allowedTargets: [{ kind: 'cloud-headless' }, { kind: 'executor', executorId: 'exec-1' }],
      createdAt: created.createdAt,
      updatedAt: '2026-12-20T01:00:00.000Z',
      createdByUserId: 'user-a',
      updatedByUserId: 'user-b-admin',
    })
    assert.deepEqual(updated.defaultTarget, { kind: 'executor', executorId: 'exec-1' })
    assert.equal(updated.allowAgentChoice, true)
    assert.equal(updated.allowedTargets?.length, 2)
    assert.equal(updated.updatedByUserId, 'user-b-admin')
    assert.equal(updated.createdAt, '2026-12-20T00:00:00.000Z')

    await postgresBotRuntimePolicyStore.deletePolicy(botId)
    assert.equal(await postgresBotRuntimePolicyStore.getPolicy(botId), null)
  } finally {
    await postgresBotRuntimePolicyStore.deletePolicy(botId).catch(() => undefined)
    await closePostgres().catch(() => undefined)
  }
})
