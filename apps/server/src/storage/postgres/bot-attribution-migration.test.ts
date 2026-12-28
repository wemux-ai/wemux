// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Core Drizzle migrations folder plus isolated temporary Postgres databases.
// [OUTPUT]: Verifies A3 attribution columns/indexes apply on an empty DB and upgrade an existing 0000-0010 DB without data loss.
// [POS]: Migration regression guard for A3; skips cleanly when Postgres is unavailable.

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
  pool.on('error', () => undefined)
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
  target.on('error', () => undefined)
  await target.end().catch(() => undefined)
  await adminPool.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`)
}

const createOldMigrationsFolder = (upToIndex: number) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wemux-a3-old-migrations-'))
  const metaDir = path.join(dir, 'meta')
  fs.mkdirSync(metaDir, { recursive: true })
  const journal = JSON.parse(
    fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { version: string; dialect: string; entries: Array<{ idx: number; tag: string }> }
  const entries = journal.entries.filter((entry) => entry.idx <= upToIndex)
  fs.writeFileSync(path.join(metaDir, '_journal.json'), JSON.stringify({ ...journal, entries }))
  for (const entry of entries) {
    fs.copyFileSync(path.join(migrationsFolder, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`))
  }
  return dir
}

const runMigrations = async (connectionString: string, folder: string) => {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 3000 })
  pool.on('error', () => undefined)
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder })
  } finally {
    await pool.end().catch(() => undefined)
  }
}

const expectedAddedColumns: Record<string, string[]> = {
  audit_logs: ['bot_id', 'owner_user_id', 'placement_json'],
  tasks: ['bot_id', 'placement_json'],
  task_runs: ['placement_json'],
  workspace_sessions: ['placement_json'],
  usage_events: ['bot_id', 'placement_json'],
  agent_task_runs: ['placement_json'],
}

const assertA3Schema = async (pool: Pool) => {
  for (const [tableName, expectedColumns] of Object.entries(expectedAddedColumns)) {
    const result = await pool.query<{ column_name: string }>(`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
    `, [tableName])
    const columns = new Set(result.rows.map((row) => row.column_name))
    for (const column of expectedColumns) {
      assert.equal(columns.has(column), true, `${tableName}.${column} should exist`)
    }
  }
  const indexes = await pool.query<{ tablename: string; indexname: string }>(`
    SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public'
  `)
  const indexKeys = new Set(indexes.rows.map((row) => `${row.tablename}:${row.indexname}`))
  assert.ok(indexKeys.has('audit_logs:audit_logs_owner_bot_created_idx'))
  assert.ok(indexKeys.has('tasks:tasks_bot_updated_idx'))
  assert.ok(indexKeys.has('usage_events:usage_events_bot_created_idx'))
}

test('A3 migration journal integrity passes', () => {
  assert.doesNotThrow(() => validateMigrationJournalIntegrity(migrationsFolder))
})

test('A3 attribution columns apply to an empty database', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a3_empty_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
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
    pool.on('error', () => undefined)
    try {
      await assertA3Schema(pool)
    } finally {
      await pool.end()
    }
  } finally {
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})

test('A3 migration upgrades an existing 0000-0010 database without losing data', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a3_old_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
  let adminPool: Pool
  try {
    adminPool = await createTempDatabase(baseUrl, tempDb)
  } catch (error) {
    t.skip(`Postgres unavailable for migration test: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const oldMigrations = createOldMigrationsFolder(10)
  try {
    const targetUrl = replaceDatabaseName(baseUrl, tempDb)
    await runMigrations(targetUrl, oldMigrations)
    const pool = new Pool({ connectionString: targetUrl })
    pool.on('error', () => undefined)
    try {
      const before = await pool.query<{ column_name: string }>(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'bot_id'
      `)
      assert.equal(before.rows.length, 0)
      await pool.query(`
        INSERT INTO agents (id, name, type, status, config_json, created_at, updated_at)
        VALUES ('a3-legacy-bot', 'Legacy Bot', 'custom', 'offline', '{}'::jsonb, $1, $1)
      `, ['2026-12-20T00:00:00.000Z'])
      await pool.query(`
        INSERT INTO audit_logs (id, event_type, actor_type, created_at, payload_json)
        VALUES ('a3-legacy-audit', 'task.created', 'user', $1, '{}'::jsonb)
      `, ['2026-12-20T00:00:00.000Z'])
    } finally {
      await pool.end()
    }
    await runMigrations(targetUrl, migrationsFolder)
    const verifyPool = new Pool({ connectionString: targetUrl })
    verifyPool.on('error', () => undefined)
    try {
      await assertA3Schema(verifyPool)
      const agentRows = await verifyPool.query<{ id: string }>(`SELECT id FROM agents WHERE id = 'a3-legacy-bot'`)
      assert.equal(agentRows.rows[0]?.id, 'a3-legacy-bot')
      const auditRows = await verifyPool.query<{ id: string; bot_id: string | null }>(`SELECT id, bot_id FROM audit_logs WHERE id = 'a3-legacy-audit'`)
      assert.equal(auditRows.rows[0]?.id, 'a3-legacy-audit')
      assert.equal(auditRows.rows[0]?.bot_id, null)
    } finally {
      await verifyPool.end()
    }
  } finally {
    fs.rmSync(oldMigrations, { recursive: true, force: true })
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})
