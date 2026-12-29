// Runs a command with the wemux dev env loaded, but with DATABASE_URL pointed at the isolated wemux_t87 test database.
// Usage: node spikes/t87-phase0/with-test-env.mjs <cmd> [args...]
// Env overrides: WEMUX_ENV_FILE (default ../wemux/.env.development.local), WEMUX_T87_DB (default wemux_t87)
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const envFile = process.env.WEMUX_ENV_FILE || path.resolve(repoRoot, '..', 'wemux', '.env.development.local')
if (fs.existsSync(envFile)) {
  for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (!(key in process.env)) process.env[key] = value
  }
}

const testDb = process.env.WEMUX_T87_DB || 'wemux_t87'
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL missing: set WEMUX_ENV_FILE or DATABASE_URL before running the T-87 phase 0 harness')
}
const url = new URL(process.env.DATABASE_URL)
url.pathname = `/${testDb}`
process.env.DATABASE_URL = url.toString()
process.env.NODE_ENV = process.env.NODE_ENV || 'development'

const args = process.argv.slice(2)
if (args.length === 0) {
  console.error('usage: node with-test-env.mjs <cmd> [args...]')
  process.exit(2)
}
const result = spawnSync(args[0], args.slice(1), {
  cwd: repoRoot,
  env: process.env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
process.exit(result.status ?? 1)
