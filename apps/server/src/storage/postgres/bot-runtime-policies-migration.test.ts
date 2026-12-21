// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Core Drizzle migrations folder plus an isolated temporary Postgres database.
// [OUTPUT]: Verifies bot_runtime_policies migration applies on an empty DB and upgrades an old (0000-0005) DB.
// [POS]: Migration regression guard for A1; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

import { validateMigrationJournalIntegrity } from './db'

const resolveDbUrl = () => (
  process.env.DATABASE_URL?.trim()
  || process.env.POSTGRES_URL?.trim()
  || 'postgres://vibemux:vibemux@127.0.0.1:5434/vibemux'
)

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'drizzle-core',
)

const replaceDatabaseName = (connectionString: string, databaseName: string) => {
  const url = new URL(connectionString)
  url.pathname = `/${databaseName}`
  return url.toString()
}

const quoteIdentifier = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`

const createTempDatabase = async (connectionString: string, name: string) => {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 3000 })
  try {
    await pool.query(`CREATE DATABASE ${quoteIdentifier(name)}`)
    return pool
  } catch (error) {
    await pool.end().catch(() => undefined)
    throw error
  }
}

const dropTempDatabase = async (adminPool: Pool, connectionString: string, name: string) => {
  const target = new Pool({ connectionString: replaceDatabaseName(connectionString, name), connectionTimeoutMillis: 3000 })
  await target.end().catch(() => undefined)
  await adminPool.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`)
}

const createOldMigrationsFolder = (upToIndex: number) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wemux-old-migrations-'))
  const metaDir = path.join(dir, 'meta')
  fs.mkdirSync(metaDir, { recursive: true })
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { version: string; dialect: string; entries: Array<{ idx: number; tag: string }> }
  const entries = journal.entries.filter((entry) => entry.idx <= upToIndex)
  fs.writeFileSync(
    path.join(metaDir, '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  )
  for (const entry of entries) {
    fs.copyFileSync(
      path.join(migrationsFolder, `${entry.tag}.sql`),
      path.join(dir, `${entry.tag}.sql`),
    )
  }
  return dir
}

const runMigrations = async (connectionString: string, folder: string) => {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 3000 })
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder })
  } finally {
    await pool.end().catch(() => undefined)
  }
}

test('migration journal integrity passes for real core migrations', () => {
  assert.doesNotThrow(() => validateMigrationJournalIntegrity(migrationsFolder))
})

test('bot_runtime_policies migration applies to an empty database', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a1_empty_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
  let adminPool: Pool
  try {
    adminPool = await createTempDatabase(baseUrl, tempDb)
  } catch (error) {
    t.skip(`Postgres unavailable for migration test: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  try {
    const targetUrl = replaceDatabaseName(baseUrl, tempDb)
    await runMigrations(targetUrl, migrationsFolder)
    const pool = new Pool({ connectionString: targetUrl })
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
      await pool.end()
    }
  } finally {
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})

test('bot_runtime_policies migration upgrades an existing 0000-0005 database without losing data', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a1_old_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
  let adminPool: Pool
  try {
    adminPool = await createTempDatabase(baseUrl, tempDb)
  } catch (error) {
    t.skip(`Postgres unavailable for migration test: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  const oldMigrations = createOldMigrationsFolder(5)
  try {
    const targetUrl = replaceDatabaseName(baseUrl, tempDb)
    await runMigrations(targetUrl, oldMigrations)
    const pool = new Pool({ connectionString: targetUrl })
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
      await pool.end()
    }

    await runMigrations(targetUrl, migrationsFolder)

    const verifyPool = new Pool({ connectionString: targetUrl })
    try {
      const after = await poolQueryExists(verifyPool, 'bot_runtime_policies')
      assert.equal(after, true)
      const legacyRows = await verifyPool.query<{ id: string }>(`SELECT id FROM agents WHERE id = 'legacy-bot'`)
      assert.equal(legacyRows.rows[0]?.id, 'legacy-bot')
    } finally {
      await verifyPool.end()
    }
  } finally {
    fs.rmSync(oldMigrations, { recursive: true, force: true })
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})

const poolQueryExists = async (pool: Pool, tableName: string) => {
  const result = await pool.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = $1
    ) AS exists
  `, [tableName])
  return result.rows[0]?.exists === true
}
