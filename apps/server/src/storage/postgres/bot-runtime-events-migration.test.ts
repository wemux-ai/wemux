// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Core Drizzle migrations folder plus isolated temporary Postgres databases.
// [OUTPUT]: Verifies bot_runtime_events (0015) applies on an empty DB and upgrades a 0000-0014 DB without data loss.
// [POS]: Migration regression guard for task #68 bot runtime diagnostics; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { Pool } from 'pg'

import { validateMigrationJournalIntegrity } from './db'
import {
  createOldMigrationsFolder,
  resolveTestDbUrl,
  runTestMigrations,
  withTempDatabase,
} from './migration-database.test-helper'

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'drizzle-core',
)

const expectedColumns = [
  'id',
  'occurred_at',
  'kind',
  'reason',
  'surface',
  'session_id',
  'bot_id',
  'node_id',
  'executor_name',
  'request_id',
  'task_id',
  'workspace_id',
  'owner_user_id',
  'error_code',
  'summary',
  'metadata_json',
  'created_at',
]

const expectedIndexes = [
  'bot_runtime_events_pkey',
  'bot_runtime_events_occurred_at_idx',
  'bot_runtime_events_session_idx',
  'bot_runtime_events_bot_idx',
  'bot_runtime_events_node_idx',
  'bot_runtime_events_owner_idx',
  'bot_runtime_events_kind_idx',
  'bot_runtime_events_reason_idx',
]

const assertBotRuntimeEventsSchema = async (pool: Pool) => {
  const columns = await pool.query<{ column_name: string }>(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'bot_runtime_events'
  `)
  const columnNames = new Set(columns.rows.map((row) => row.column_name))
  for (const column of expectedColumns) {
    assert.equal(columnNames.has(column), true, `bot_runtime_events.${column} should exist`)
  }
  const indexes = await pool.query<{ indexname: string }>(`
    SELECT indexname FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'bot_runtime_events'
  `)
  const indexNames = new Set(indexes.rows.map((row) => row.indexname))
  for (const index of expectedIndexes) {
    assert.equal(indexNames.has(index), true, `${index} should exist`)
  }
}

test('bot runtime events migration journal integrity passes', () => {
  assert.doesNotThrow(() => validateMigrationJournalIntegrity(migrationsFolder))
})

test('bot_runtime_events applies to an empty database with all indexes', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'bot_runtime_empty', async (database) => {
    await runTestMigrations(database.connectionString, migrationsFolder)
    const pool = database.createPool()
    try {
      await assertBotRuntimeEventsSchema(pool)
      await pool.query(`
        INSERT INTO bot_runtime_events (
          id, occurred_at, kind, reason, surface, session_id, bot_id, node_id,
          error_code, summary, metadata_json, created_at
        ) VALUES (
          'evt-1', '2027-01-01T00:00:00.000Z', 'interruption', 'user_cancel', 'main_chat',
          'session-1', 'bot-1', 'node-1', 'user_stop', '已停止', '{"abortReason":"user_stop"}'::jsonb,
          '2027-01-01T00:00:00.000Z'
        )
      `)
      const rows = await pool.query<{ id: string }>(`SELECT id FROM bot_runtime_events WHERE id = 'evt-1'`)
      assert.equal(rows.rows[0]?.id, 'evt-1')
    } finally {
      await pool.end().catch(() => undefined)
    }
  })
})

test('0015 upgrades an existing 0000-0014 database without losing data', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'bot_runtime_old', async (database) => {
    const oldMigrations = createOldMigrationsFolder(migrationsFolder, 14)
    try {
      await runTestMigrations(database.connectionString, oldMigrations)
      const pool = database.createPool()
      try {
        const before = await pool.query<{ table_name: string }>(`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'bot_runtime_events'
        `)
        assert.equal(before.rows.length, 0)
        await pool.query(`
          INSERT INTO agents (id, name, type, status, config_json, created_at, updated_at)
          VALUES ('t68-legacy-bot', 'Legacy Bot', 'custom', 'offline', '{}'::jsonb, $1, $1)
        `, ['2026-12-20T00:00:00.000Z'])
      } finally {
        await pool.end().catch(() => undefined)
      }
      await runTestMigrations(database.connectionString, migrationsFolder)
      const verifyPool = database.createPool()
      try {
        await assertBotRuntimeEventsSchema(verifyPool)
        const agentRows = await verifyPool.query<{ id: string }>(`SELECT id FROM agents WHERE id = 't68-legacy-bot'`)
        assert.equal(agentRows.rows[0]?.id, 't68-legacy-bot')
      } finally {
        await verifyPool.end().catch(() => undefined)
      }
    } finally {
      fs.rmSync(oldMigrations, { recursive: true, force: true })
    }
  })
})
