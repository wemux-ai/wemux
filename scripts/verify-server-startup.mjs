import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

const entry = path.resolve(process.cwd(), 'dist-server/apps/server/src/control-plane-entry.js')
if (!existsSync(entry)) {
  throw new Error('dist-server/apps/server/src/control-plane-entry.js not found; run `pnpm build:server` first')
}

if (!process.env.DATABASE_URL?.trim()) {
  throw new Error('DATABASE_URL is required for the built server startup smoke')
}

const child = spawn(process.execPath, [entry], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET || 'wemux-smoke-better-auth-secret',
    HOST: '127.0.0.1',
    NODE_ENV: 'production',
    PORT: '0',
    SECRET_ENCRYPTION_KEY: process.env.SECRET_ENCRYPTION_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    TOKEN_SECRET: process.env.TOKEN_SECRET || 'wemux-smoke-token-secret',
    WEMUX_EXTENSION_DISABLED: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let stdout = ''
let stderr = ''
let serverPort = null
let startupError = null

const cleanup = () => {
  if (!child.killed) {
    child.kill('SIGTERM')
  }
}

const startupTimeout = setTimeout(() => {
  startupError = new Error('Timed out waiting for built server to report listening address')
  cleanup()
}, 30_000)

child.stdout.on('data', (chunk) => {
  stdout += chunk.toString('utf8')
  const match = stdout.match(/wemux control plane running at http:\/\/[^:]+:(\d+)/)
  if (match && !serverPort) {
    serverPort = Number(match[1])
    clearTimeout(startupTimeout)
  }
})

child.stderr.on('data', (chunk) => {
  stderr += chunk.toString('utf8')
})

const exitPromise = new Promise((resolve) => {
  child.once('exit', (code, signal) => resolve({ code, signal }))
})

try {
  const deadline = Date.now() + 35_000
  while (!serverPort && Date.now() < deadline) {
    if (child.exitCode !== null) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  if (!serverPort) {
    const exit = await Promise.race([exitPromise, new Promise((resolve) => setTimeout(() => resolve(null), 2_000))])
    throw startupError ?? new Error(`Built server exited before listening (exit=${JSON.stringify(exit)})\nstdout:\n${stdout.slice(-4000)}\nstderr:\n${stderr.slice(-4000)}`)
  }

  const healthResponse = await fetch(`http://127.0.0.1:${serverPort}/api/health`)
  const contentType = healthResponse.headers.get('content-type') ?? ''
  if (!healthResponse.ok || !contentType.includes('application/json')) {
    throw new Error(`Built server health check failed: status=${healthResponse.status} content-type=${contentType}`)
  }
  await healthResponse.json()

  cleanup()
  const exit = await Promise.race([
    exitPromise,
    new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 10_000)),
  ])
  if (exit && 'timeout' in exit) {
    child.kill('SIGKILL')
    throw new Error('Built server did not exit after SIGTERM')
  }
  if (exit && exit.code !== 0) {
    throw new Error(`Built server exited with code=${exit.code} signal=${exit.signal}\nstderr:\n${stderr.slice(-2000)}`)
  }

  console.log(`Built server startup smoke passed (listened on port ${serverPort}, /api/health ok, clean shutdown).`)
} catch (error) {
  cleanup()
  await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 3_000))])
  throw error
}
