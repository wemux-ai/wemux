// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Core Drizzle migrations folder plus isolated temporary Postgres databases.
// [OUTPUT]: Verifies A4 approval table/indexes apply on an empty DB and upgrade an existing 0000-0011 DB without data loss.
// [POS]: Migration regression guard for A4; skips cleanly when Postgres is unavailable.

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wemux-a4-old-migrations-'))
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

const expectedColumns = [
  'approval_id',
  'interaction_id',
  'owner_user_id',
  'bot_id',
  'computer_id',
  'session_id',
  'workspace_id',
  'workspace_session_id',
  'prompt_request_id',
  'tool_name',
  'title',
  'prompt',
  'reason',
  'args_summary_json',
  'status',
  'resolved_by',
  'resolved_at',
  'result_json',
  'error_json',
  'metadata_json',
  'expires_at',
  'created_at',
  'updated_at',
  'version',
]

const assertA4Schema = async (pool: Pool) => {
  const columns = await pool.query<{ column_name: string }>(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'computer_approval_requests'
  `)
  const columnNames = new Set(columns.rows.map((row) => row.column_name))
  for (const column of expectedColumns) {
    assert.equal(columnNames.has(column), true, `computer_approval_requests.${column} should exist`)
  }
  const indexes = await pool.query<{ indexname: string; indexdef: string }>(`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'computer_approval_requests'
  `)
  const byName = new Map(indexes.rows.map((row) => [row.indexname, row.indexdef]))
  for (const indexName of [
    'computer_approval_requests_pkey',
    'computer_approval_requests_interaction_uq',
    'computer_approval_requests_one_pending_per_bot_uq',
    'computer_approval_requests_owner_bot_created_idx',
    'computer_approval_requests_bot_status_idx',
    'computer_approval_requests_computer_status_expires_idx',
    'computer_approval_requests_status_expires_idx',
  ]) {
    assert.ok(byName.has(indexName), `${indexName} should exist`)
  }
  const partialIndex = byName.get('computer_approval_requests_one_pending_per_bot_uq') ?? ''
  assert.match(partialIndex, /UNIQUE INDEX/i)
  assert.match(partialIndex, /WHERE \(status = 'pending'::text\)/i)
}

const insertPending = async (pool: Pool, approvalId: string, botId: string) => {
  await pool.query(`
    INSERT INTO computer_approval_requests (
      approval_id, interaction_id, owner_user_id, bot_id, computer_id,
      tool_name, title, reason, args_summary_json, status,
      expires_at, created_at, updated_at, version
    ) VALUES (
      $1, $2, 'user-a', $3, 'computer-1',
      'computer.launch_app', 'Launch', 'launch_app_requires_approval', '{"app":"Safari"}'::jsonb, 'pending',
      '2026-12-28T00:02:00.000Z', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z', 1
    )
  `, [approvalId, `interaction-${approvalId}`, botId])
}

const assertPendingUniqueGuard = async (pool: Pool) => {
  await insertPending(pool, 'a4-approval-1', 'a4-bot-1')
  await assert.rejects(
    () => insertPending(pool, 'a4-approval-2', 'a4-bot-1'),
    /one_pending_per_bot|duplicate key/i,
  )
  await pool.query(`
    UPDATE computer_approval_requests
    SET status = 'approved', resolved_at = '2026-12-28T00:00:30.000Z', updated_at = '2026-12-28T00:00:30.000Z', version = version + 1
    WHERE approval_id = 'a4-approval-1'
  `)
  await insertPending(pool, 'a4-approval-2', 'a4-bot-1')
}

test('A4 migration journal integrity passes', () => {
  assert.doesNotThrow(() => validateMigrationJournalIntegrity(migrationsFolder))
})

test('A4 approval table applies to an empty database with partial unique pending guard', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a4_empty_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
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
      await assertA4Schema(pool)
      await assertPendingUniqueGuard(pool)
    } finally {
      await pool.end()
    }
  } finally {
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})

test('A4 migration upgrades an existing 0000-0011 database without losing data', async (t) => {
  const baseUrl = resolveDbUrl()
  const tempDb = `wemux_a4_old_${Date.now()}_${Math.floor(Math.random() * 10_000)}`
  let adminPool: Pool
  try {
    adminPool = await createTempDatabase(baseUrl, tempDb)
  } catch (error) {
    t.skip(`Postgres unavailable for migration test: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const oldMigrations = createOldMigrationsFolder(11)
  try {
    const targetUrl = replaceDatabaseName(baseUrl, tempDb)
    await runMigrations(targetUrl, oldMigrations)
    const pool = new Pool({ connectionString: targetUrl })
    pool.on('error', () => undefined)
    try {
      const before = await pool.query<{ table_name: string }>(`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'computer_approval_requests'
      `)
      assert.equal(before.rows.length, 0)
      await pool.query(`
        INSERT INTO agents (id, name, type, status, config_json, created_at, updated_at)
        VALUES ('a4-legacy-bot', 'Legacy Bot', 'custom', 'offline', '{}'::jsonb, $1, $1)
      `, ['2026-12-20T00:00:00.000Z'])
      await pool.query(`
        INSERT INTO audit_logs (id, event_type, actor_type, created_at, payload_json)
        VALUES ('a4-legacy-audit', 'task.created', 'user', $1, '{}'::jsonb)
      `, ['2026-12-20T00:00:00.000Z'])
    } finally {
      await pool.end()
    }
    await runMigrations(targetUrl, migrationsFolder)
    const verifyPool = new Pool({ connectionString: targetUrl })
    verifyPool.on('error', () => undefined)
    try {
      await assertA4Schema(verifyPool)
      const agentRows = await verifyPool.query<{ id: string }>(`SELECT id FROM agents WHERE id = 'a4-legacy-bot'`)
      assert.equal(agentRows.rows[0]?.id, 'a4-legacy-bot')
      const auditRows = await verifyPool.query<{ id: string; bot_id: string | null }>(`SELECT id, bot_id FROM audit_logs WHERE id = 'a4-legacy-audit'`)
      assert.equal(auditRows.rows[0]?.id, 'a4-legacy-audit')
      assert.equal(auditRows.rows[0]?.bot_id, null)
      await assertPendingUniqueGuard(verifyPool)
    } finally {
      await verifyPool.end()
    }
  } finally {
    fs.rmSync(oldMigrations, { recursive: true, force: true })
    await dropTempDatabase(adminPool, baseUrl, tempDb)
    await adminPool.end().catch(() => undefined)
  }
})
