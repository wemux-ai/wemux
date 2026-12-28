// [INPUT]: A Postgres connection string plus a unique test label and migrations folder.
// [OUTPUT]: Isolated temp-database lifecycle helpers for Postgres migration tests with
//           error-listened Pools and drain-before-drop cleanup safe for parallel CI.
// [POS]: Shared helper for Postgres migration regression tests; prevents pg Pool.end()
//        early-resolution races from surfacing cleanup terminations as uncaughtException.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

const CLEANUP_WAIT_TIMEOUT_MS = 5000
const CLEANUP_POLL_INTERVAL_MS = 25

export const resolveTestDbUrl = () => (
  process.env.DATABASE_URL?.trim()
  || process.env.POSTGRES_URL?.trim()
  || 'postgres://vibemux:vibemux@127.0.0.1:5434/vibemux'
)

export const replaceDatabaseName = (connectionString: string, databaseName: string) => {
  const url = new URL(connectionString)
  url.pathname = `/${databaseName}`
  return url.toString()
}

const quoteIdentifier = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`

const errorCode = (error: unknown) => (
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
)

const createSafePool = (
  connectionString: string,
  options: { connectionTimeoutMillis?: number } = {},
) => {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5000,
  })
  // pg-pool re-emits idle-client errors on the Pool; without a listener an
  // administrator termination (57P01) becomes an uncaughtException. Cleanup
  // drains sessions before dropping, so 57P01 here is only a late-close race.
  pool.on('error', (error) => {
    if (errorCode(error) === '57P01') return
    console.error('[postgres-test] idle pool client error', error)
  })
  return pool
}

const closePool = async (pool: Pool) => {
  await pool.end().catch(() => undefined)
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const waitForDatabaseSessionsToClose = async (adminPool: Pool, databaseName: string) => {
  const deadline = Date.now() + CLEANUP_WAIT_TIMEOUT_MS
  while (true) {
    // pg-pool's end() resolves before client sockets finish closing; wait for
    // server-side sessions to disappear before dropping the temp database.
    const result = await adminPool.query<{ count: number }>(`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE datname = $1 AND pid <> pg_backend_pid()
    `, [databaseName])
    if ((result.rows[0]?.count ?? 0) === 0) return
    if (Date.now() >= deadline) return
    await sleep(CLEANUP_POLL_INTERVAL_MS)
  }
}

const dropTempDatabase = async (adminPool: Pool, databaseName: string) => {
  await waitForDatabaseSessionsToClose(adminPool, databaseName)
  // Unique per-test name: FORCE can only touch this test's isolated database.
  await adminPool.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`)
}

const createTempDatabaseName = (label: string) => {
  const normalizedLabel = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'db'
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
  return `wemux_${normalizedLabel}_${process.pid}_${suffix}`.slice(0, 63)
}

export type TempPostgresDatabase = {
  name: string
  connectionString: string
  adminPool: Pool
  createPool: () => Pool
  cleanup: () => Promise<void>
}

export const createTempDatabase = async (
  baseUrl: string,
  label: string,
): Promise<TempPostgresDatabase> => {
  const name = createTempDatabaseName(label)
  const adminPool = createSafePool(baseUrl, { connectionTimeoutMillis: 3000 })
  const connectionString = replaceDatabaseName(baseUrl, name)
  try {
    await adminPool.query(`CREATE DATABASE ${quoteIdentifier(name)}`)
  } catch (error) {
    await closePool(adminPool)
    throw error
  }

  const trackedPools = new Set<Pool>()
  let cleanedUp = false
  const cleanup = async () => {
    if (cleanedUp) return
    cleanedUp = true
    try {
      await Promise.all([...trackedPools].map((pool) => closePool(pool)))
      trackedPools.clear()
      await dropTempDatabase(adminPool, name)
    } finally {
      await closePool(adminPool)
    }
  }

  return {
    name,
    connectionString,
    adminPool,
    createPool: () => {
      const pool = createSafePool(connectionString)
      trackedPools.add(pool)
      return pool
    },
    cleanup,
  }
}

type SkipContext = { skip: (message?: string) => void }

export const withTempDatabase = async (
  t: SkipContext,
  baseUrl: string,
  label: string,
  run: (database: TempPostgresDatabase) => Promise<void>,
) => {
  let database: TempPostgresDatabase
  try {
    database = await createTempDatabase(baseUrl, label)
  } catch (error) {
    t.skip(`Postgres unavailable for migration test: ${error instanceof Error ? error.message : String(error)}`)
    return
  }

  let runError: unknown
  try {
    await run(database)
  } catch (error) {
    runError = error
    throw error
  } finally {
    try {
      await database.cleanup()
    } catch (cleanupError) {
      if (!runError) throw cleanupError
      console.error(`[postgres-test] failed to clean up ${database.name}`, cleanupError)
    }
  }
}

export const runTestMigrations = async (connectionString: string, migrationsFolder: string) => {
  const pool = createSafePool(connectionString)
  try {
    await migrate(drizzle(pool), { migrationsFolder })
  } finally {
    await closePool(pool)
  }
}

export const createOldMigrationsFolder = (migrationsFolder: string, upToIndex: number) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wemux-old-migrations-'))
  try {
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
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}
