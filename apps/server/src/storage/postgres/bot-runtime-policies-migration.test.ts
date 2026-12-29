// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Core Drizzle migrations folder plus an isolated temporary Postgres database.
// [OUTPUT]: Verifies bot_runtime_policies migration applies on an empty DB and upgrades an old (0000-0005) DB.
// [POS]: Migration regression guard for A1; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { Pool } from 'pg'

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

const poolQueryExists = async (pool: Pool, tableName: string) => {
  const result = await pool.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = $1
    ) AS exists
  `, [tableName])
  return result.rows[0]?.exists === true
}

test('migration journal integrity passes for real core migrations', () => {
  assert.doesNotThrow(() => validateMigrationJournalIntegrity(migrationsFolder))
})

test('bot_runtime_policies migration applies to an empty database', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'a1_empty', async (database) => {
    await runTestMigrations(database.connectionString, migrationsFolder)
    const pool = database.createPool()
    try {
      const columns = await pool.query<{ column_name: string; is_nullable: string }>(`
        SELECT column_name, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'bot_runtime_policies'
        ORDER BY ordinal_position
      `)
      assert.deepEqual(
        columns.rows.map((row) => row.column_name),
        [
          'bot_id',
          'owner_user_id',
          'default_target_kind',
          'default_target_id',
          'allow_agent_choice',
          'allowed_targets_json',
          'created_by_user_id',
          'updated_by_user_id',
          'created_at',
          'updated_at',
        ],
      )
      const nullable = new Map(columns.rows.map((row) => [row.column_name, row.is_nullable]))
      assert.equal(nullable.get('bot_id'), 'NO')
      assert.equal(nullable.get('owner_user_id'), 'NO')
      assert.equal(nullable.get('default_target_kind'), 'NO')
      assert.equal(nullable.get('allow_agent_choice'), 'NO')
      assert.equal(nullable.get('created_at'), 'NO')
      assert.equal(nullable.get('updated_at'), 'NO')
      const indexes = await pool.query<{ indexname: string }>(`
        SELECT indexname FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'bot_runtime_policies'
      `)
      assert.ok(indexes.rows.some((row) => row.indexname === 'bot_runtime_policies_owner_idx'))
    } finally {
      await pool.end().catch(() => undefined)
    }
  })
})

test('bot_runtime_policies migration upgrades an existing 0000-0005 database without losing data', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'a1_old', async (database) => {
    const oldMigrations = createOldMigrationsFolder(migrationsFolder, 5)
    try {
      await runTestMigrations(database.connectionString, oldMigrations)

      const pool = database.createPool()
      try {
        const before = await pool.query<{ exists: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'bot_runtime_policies'
          ) AS exists
        `)
        assert.equal(before.rows[0]?.exists, false)
        await pool.query(`
          INSERT INTO agents (id, name, type, status, config_json, created_at, updated_at)
          VALUES ('legacy-bot', 'Legacy Bot', 'custom', 'offline', '{}'::jsonb, $1, $1)
        `, ['2026-12-20T00:00:00.000Z'])
      } finally {
        await pool.end().catch(() => undefined)
      }

      await runTestMigrations(database.connectionString, migrationsFolder)

      const verifyPool = database.createPool()
      try {
        const after = await poolQueryExists(verifyPool, 'bot_runtime_policies')
        assert.equal(after, true)
        const legacyRows = await verifyPool.query<{ id: string }>(`SELECT id FROM agents WHERE id = 'legacy-bot'`)
        assert.equal(legacyRows.rows[0]?.id, 'legacy-bot')
      } finally {
        await verifyPool.end().catch(() => undefined)
      }
    } finally {
      fs.rmSync(oldMigrations, { recursive: true, force: true })
    }
  })
})
