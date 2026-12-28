import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WebSocket } from 'ws'
import { updateWorkerRuntimeState } from '../core/runtime-state'
import { getCodexAccountsRoot, getCodexPendingPath } from '../runtime/codex-oauth/account-store'

const ENV_KEYS = [
  'WEMUX_WORKER_HOME',
  'VIBEMUX_WORKER_HOME',
  'WEMUX_CLOUD_URL',
  'VIBEMUX_CLOUD_URL',
  'WEMUX_WORKER_PORT',
  'VIBEMUX_WORKER_PORT',
  'WEMUX_WORKER_HOST',
  'VIBEMUX_WORKER_HOST',
  'WEMUX_WORKER_AUTO_INSTALL',
  'VIBEMUX_WORKER_AUTO_INSTALL',
  'WEMUX_WORKER_LOCAL_API_CORS_ORIGINS',
  'VIBEMUX_WORKER_LOCAL_API_CORS_ORIGINS',
] as const

const resetWorkerRuntimeForTest = () => {
  updateWorkerRuntimeState({
    daemonMode: 'idle',
    paired: false,
    connected: false,
    executorId: undefined,
    effectiveCloudUrl: undefined,
    routeSelection: undefined,
    lastConnectAttemptAt: undefined,
    lastHeartbeatAt: undefined,
    lastTaskAt: undefined,
    lastDisconnectAt: undefined,
    intakePaused: false,
    runningTaskIds: [],
    queuedTaskIds: [],
    mesh: undefined,
    lastError: undefined,
    featureFlags: undefined,
    config: undefined,
    localConsole: undefined,
  })
}

const importLocalApiServerModule = async () => (
  import(`./server.ts?write-auth-test=${Date.now()}-${Math.random()}`)
)

type LocalHttpResponse = {
  statusCode: number
  headers: http.IncomingHttpHeaders
  body: string
}

const requestLocal = async (params: {
  port: number
  method?: string
  path: string
  headers?: http.OutgoingHttpHeaders
  body?: string
}) => await new Promise<LocalHttpResponse>((resolve, reject) => {
  const request = http.request({
    hostname: '127.0.0.1',
    port: params.port,
    path: params.path,
    method: params.method ?? 'GET',
    headers: params.headers,
    agent: false,
  }, (response) => {
    const chunks: Buffer[] = []
    response.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    response.on('end', () => {
      resolve({
        statusCode: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      })
    })
  })
  request.on('error', reject)
  if (params.body !== undefined) {
    if (params.headers?.['content-length'] === undefined && params.headers?.['Content-Length'] === undefined) {
      request.setHeader('Content-Length', Buffer.byteLength(params.body))
    }
    request.write(params.body)
  }
  request.end()
})

const parseJsonBody = <T,>(response: LocalHttpResponse) => JSON.parse(response.body) as T

const startMockCloud = async () => {
  const requests: Array<{ method?: string; url?: string; body: string }> = []
  const server = http.createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    requests.push({
      method: request.method,
      url: request.url,
      body: Buffer.concat(chunks).toString('utf8'),
    })
    response.statusCode = 400
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Connection', 'close')
    response.end(JSON.stringify({ message: 'mock control plane rejected request' }))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const withLocalWorkerEnv = async (
  run: (context: {
    port: number
    tempHome: string
    mockCloud: Awaited<ReturnType<typeof startMockCloud>>
  }) => Promise<void>,
) => {
  const previousEnv = new Map<string, string | undefined>()
  for (const key of ENV_KEYS) {
    previousEnv.set(key, process.env[key])
  }

  const tempHome = mkdtempSync(path.join(os.tmpdir(), 'wemux-local-api-write-auth-'))
  const mockCloud = await startMockCloud()
  let handle: Awaited<ReturnType<typeof import('./server.ts').startLocalWorkerServer>> | undefined

  try {
    process.env.WEMUX_WORKER_HOME = tempHome
    delete process.env.VIBEMUX_WORKER_HOME
    process.env.WEMUX_CLOUD_URL = mockCloud.url
    delete process.env.VIBEMUX_CLOUD_URL
    delete process.env.WEMUX_WORKER_PORT
    delete process.env.VIBEMUX_WORKER_PORT
    delete process.env.WEMUX_WORKER_HOST
    delete process.env.VIBEMUX_WORKER_HOST
    process.env.WEMUX_WORKER_AUTO_INSTALL = '0'
    delete process.env.VIBEMUX_WORKER_AUTO_INSTALL
    process.env.WEMUX_WORKER_LOCAL_API_CORS_ORIGINS = 'https://readonly.example'
    delete process.env.VIBEMUX_WORKER_LOCAL_API_CORS_ORIGINS

    resetWorkerRuntimeForTest()
    const { startLocalWorkerServer } = await importLocalApiServerModule()
    const startedServer = await startLocalWorkerServer({ optional: true, portCandidates: [0] })
    handle = startedServer
    assert.ok(startedServer.port, 'expected an ephemeral local worker port')

    await run({ port: startedServer.port, tempHome, mockCloud })
  } finally {
    resetWorkerRuntimeForTest()
    if (handle?.server) {
      handle.server.closeAllConnections?.()
      await new Promise<void>((resolve) => handle!.server!.close(() => resolve()))
    }
    await mockCloud.close()
    for (const key of ENV_KEYS) {
      const value = previousEnv.get(key)
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
    rmSync(tempHome, { recursive: true, force: true })
  }
}

const seedCodexAccount = (userId: string) => {
  const root = getCodexAccountsRoot(userId)
  const accountDir = path.join(root, 'acct-1')
  mkdirSync(accountDir, { recursive: true })
  const index = {
    accounts: [{
      id: 'acct-1',
      email: 'codex@example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
      authenticatedAt: '2026-01-01T00:00:00.000Z',
    }],
    activeAccountId: null,
  }
  writeFileSync(path.join(root, 'accounts.json'), `${JSON.stringify(index, null, 2)}\n`)
  writeFileSync(path.join(accountDir, 'auth.json'), '{"auth_mode":"chatgpt"}\n')
  writeFileSync(getCodexPendingPath(userId), `${JSON.stringify({
    deviceAuthId: 'device-auth-1',
    userCode: 'CODE-1',
    intervalSec: 5,
    verificationUri: 'https://example.invalid/device',
    startedAt: new Date().toISOString(),
    state: 'pending',
  }, null, 2)}\n`)
  return { root, accountDir, index }
}

test('local worker read-only CORS and preflight policy stays intact while write preflight stays closed', async () => {
  await withLocalWorkerEnv(async ({ port }) => {
    const readable = await requestLocal({
      port,
      path: '/api/status',
      headers: { origin: 'https://wemux.ai' },
    })
    assert.equal(readable.statusCode, 200)
    assert.equal(readable.headers['access-control-allow-origin'], 'https://wemux.ai')

    const configuredReadable = await requestLocal({
      port,
      path: '/api/status',
      headers: { origin: 'https://readonly.example' },
    })
    assert.equal(configuredReadable.statusCode, 200)
    assert.equal(configuredReadable.headers['access-control-allow-origin'], 'https://readonly.example')

    const unrelatedReadable = await requestLocal({
      port,
      path: '/api/status',
      headers: { origin: 'https://evil.example' },
    })
    assert.equal(unrelatedReadable.statusCode, 200)
    assert.equal(unrelatedReadable.headers['access-control-allow-origin'], undefined)

    const readPreflight = await requestLocal({
      port,
      method: 'OPTIONS',
      path: '/api/status',
      headers: {
        origin: 'https://wemux.ai',
        'access-control-request-method': 'GET',
      },
    })
    assert.equal(readPreflight.statusCode, 204)
    assert.equal(readPreflight.headers['access-control-allow-origin'], 'https://wemux.ai')
    assert.match(String(readPreflight.headers['access-control-allow-methods']), /GET, OPTIONS/)

    const writePreflight = await requestLocal({
      port,
      method: 'OPTIONS',
      path: '/api/config',
      headers: {
        origin: `http://127.0.0.1:${port}`,
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type',
      },
    })
    assert.notEqual(writePreflight.statusCode, 204)
    assert.equal(writePreflight.headers['access-control-allow-origin'], undefined)
    assert.equal(writePreflight.headers['access-control-allow-methods'], undefined)

    const crossOriginPostToReadablePath = await requestLocal({
      port,
      method: 'POST',
      path: '/api/status',
      headers: {
        origin: 'https://wemux.ai',
        'content-type': 'text/plain',
      },
      body: 'ignored',
    })
    assert.equal(crossOriginPostToReadablePath.statusCode, 403)
  })
})

test('all local worker and host write endpoint families reject cross-origin and simple text/plain writes without side effects', async () => {
  await withLocalWorkerEnv(async ({ port, tempHome, mockCloud }) => {
    const goodOrigin = `http://127.0.0.1:${port}`
    const userId = 'user-write-auth'
    const codexSeeded = seedCodexAccount(userId)

    const saveInitial = await requestLocal({
      port,
      method: 'PUT',
      path: '/api/config',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ executorName: 'initial-state' }),
    })
    assert.equal(saveInitial.statusCode, 200)

    const configBefore = parseJsonBody<{ config: unknown }>(await requestLocal({ port, path: '/api/config' }))
    const runtimeBefore = parseJsonBody<{ runtime: unknown }>(await requestLocal({ port, path: '/api/status' })).runtime
    const codexIndexBefore = readFileSync(path.join(codexSeeded.root, 'accounts.json'), 'utf8')
    const codexPendingBefore = readFileSync(getCodexPendingPath(userId), 'utf8')

    const cases: Array<{ method: string; path: string; body?: string; textBody?: string }> = [
      { method: 'PUT', path: '/api/config', body: JSON.stringify({ executorName: 'pwned' }), textBody: 'executorName=pwned' },
      { method: 'POST', path: '/api/pair', body: JSON.stringify({ pairingCode: 'ABC12345' }), textBody: JSON.stringify({ pairingCode: 'ABC12345' }) },
      { method: 'POST', path: '/api/reset', textBody: 'ignored' },
      { method: 'POST', path: '/api/connect', textBody: 'ignored' },
      { method: 'POST', path: '/api/disconnect', textBody: 'ignored' },
      { method: 'POST', path: '/api/intake', body: JSON.stringify({ paused: true }), textBody: JSON.stringify({ paused: true }) },
      { method: 'POST', path: '/api/update', textBody: 'ignored' },
      { method: 'POST', path: '/api/bootstrap-runtime', textBody: 'ignored' },
      { method: 'POST', path: '/api/codex-oauth/device/start', body: JSON.stringify({ userId }), textBody: JSON.stringify({ userId }) },
      { method: 'POST', path: '/api/codex-oauth/device/dismiss', body: JSON.stringify({ userId }), textBody: JSON.stringify({ userId }) },
      { method: 'POST', path: '/api/codex-oauth/accounts/select', body: JSON.stringify({ userId, accountId: 'acct-1' }), textBody: JSON.stringify({ userId, accountId: 'acct-1' }) },
      { method: 'DELETE', path: `/api/codex-oauth/accounts/acct-1?userId=${encodeURIComponent(userId)}`, textBody: 'ignored' },
      { method: 'POST', path: '/api/host/enroll', body: JSON.stringify({ enrollmentCode: 'ENROLL-1' }), textBody: JSON.stringify({ enrollmentCode: 'ENROLL-1' }) },
      { method: 'POST', path: '/api/host/approval-code/rotate', body: '{}', textBody: 'ignored' },
      { method: 'POST', path: '/api/host/enable', body: '{}', textBody: 'ignored' },
      { method: 'POST', path: '/api/host/stop', body: '{}', textBody: 'ignored' },
      { method: 'POST', path: '/api/host/unpair', body: '{}', textBody: 'ignored' },
      { method: 'POST', path: '/api/host/emergency-stop', body: '{}', textBody: 'ignored' },
    ]

    for (const item of cases) {
      const jsonAttack = await requestLocal({
        port,
        method: item.method,
        path: item.path,
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        ...(item.body === undefined ? {} : { body: item.body }),
      })
      assert.equal(jsonAttack.statusCode, 403, `${item.method} ${item.path} json origin attack`)
      const jsonPayload = parseJsonBody<{ code?: string; message?: string }>(jsonAttack)
      assert.equal(typeof jsonPayload.code, 'string', `${item.method} ${item.path} json error code`)
      assert.equal(typeof jsonPayload.message, 'string', `${item.method} ${item.path} json error message`)

      const simpleAttack = await requestLocal({
        port,
        method: item.method,
        path: item.path,
        headers: {
          origin: 'https://evil.example',
          'content-type': 'text/plain',
        },
        ...(item.textBody === undefined ? {} : { body: item.textBody }),
      })
      assert.equal(simpleAttack.statusCode, 403, `${item.method} ${item.path} simple text/plain attack`)
      const simplePayload = parseJsonBody<{ code?: string; message?: string }>(simpleAttack)
      assert.equal(typeof simplePayload.code, 'string')
      assert.equal(typeof simplePayload.message, 'string')
    }

    for (const origin of [
      'https://wemux.ai',
      'https://app.wemux.ai',
      'https://readonly.example',
      'null',
      'chrome-extension://extension-id',
    ]) {
      const response = await requestLocal({
        port,
        method: 'POST',
        path: '/api/reset',
        headers: { origin },
      })
      assert.equal(response.statusCode, 403, origin)
    }

    const sameOriginSimpleWrite = await requestLocal({
      port,
      method: 'POST',
      path: '/api/reset',
      headers: {
        origin: goodOrigin,
        'content-type': 'text/plain',
      },
      body: 'ignored',
    })
    assert.equal(sameOriginSimpleWrite.statusCode, 403)
    assert.equal(parseJsonBody<{ code?: string }>(sameOriginSimpleWrite).code, 'unsupported_content_type')

    const dnsRebind = await requestLocal({
      port,
      method: 'PUT',
      path: '/api/config',
      headers: {
        host: `evil.example:${port}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ executorName: 'rebound' }),
    })
    assert.equal(dnsRebind.statusCode, 403)
    assert.equal(parseJsonBody<{ code?: string }>(dnsRebind).code, 'invalid_host')

    const wrongHostPort = await requestLocal({
      port,
      method: 'PUT',
      path: '/api/config',
      headers: {
        host: '127.0.0.1:1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ executorName: 'wrong-port' }),
    })
    assert.equal(wrongHostPort.statusCode, 403)
    assert.equal(parseJsonBody<{ code?: string }>(wrongHostPort).code, 'invalid_host')

    const configAfter = parseJsonBody<{ config: unknown }>(await requestLocal({ port, path: '/api/config' }))
    const runtimeAfter = parseJsonBody<{ runtime: unknown }>(await requestLocal({ port, path: '/api/status' })).runtime
    assert.deepEqual(configAfter, configBefore)
    assert.deepEqual(runtimeAfter, runtimeBefore)
    assert.equal(mockCloud.requests.length, 0)
    assert.equal(readFileSync(path.join(codexSeeded.root, 'accounts.json'), 'utf8'), codexIndexBefore)
    assert.equal(readFileSync(getCodexPendingPath(userId), 'utf8'), codexPendingBefore)
    assert.equal(existsSync(path.join(codexSeeded.accountDir, 'auth.json')), true)
    assert.equal(existsSync(path.join(tempHome, 'node', 'config.json')), true)
  })
})

test('same-origin Worker Console and trusted no-Origin local callers keep write compatibility', async () => {
  await withLocalWorkerEnv(async ({ port, mockCloud }) => {
    const goodOrigin = `http://127.0.0.1:${port}`

    const consoleSave = await requestLocal({
      port,
      method: 'PUT',
      path: '/api/config',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json; charset=utf-8',
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'cors',
      },
      body: JSON.stringify({ executorName: 'console-saved' }),
    })
    assert.equal(consoleSave.statusCode, 200)
    assert.equal(parseJsonBody<{ config: { executorName?: string } }>(consoleSave).config.executorName, 'console-saved')

    const nodeSave = await requestLocal({
      port,
      method: 'PUT',
      path: '/api/config',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        executorName: 'cli-saved',
        executorId: 'exec-write-auth',
        executorToken: 'test-token-not-a-secret',
      }),
    })
    assert.equal(nodeSave.statusCode, 200)
    assert.equal(parseJsonBody<{ config: { executorName?: string } }>(nodeSave).config.executorName, 'cli-saved')

    const pairConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/pair',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ pairingCode: 'ABC12345' }),
    })
    assert.equal(pairConsole.statusCode, 400)
    assert.equal(mockCloud.requests.length, 1)

    const pairNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/pair',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'ABC12345' }),
    })
    assert.equal(pairNode.statusCode, 400)
    assert.equal(mockCloud.requests.length, 2)

    const connectConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/connect',
      headers: { origin: goodOrigin },
    })
    assert.equal(connectConsole.statusCode, 200)

    const disconnectNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/disconnect',
    })
    assert.equal(disconnectNode.statusCode, 200)

    const intakePauseConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/intake',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ paused: true }),
    })
    assert.equal(intakePauseConsole.statusCode, 200)
    assert.equal(parseJsonBody<{ intakePaused: boolean }>(intakePauseConsole).intakePaused, true)

    const pausedStatus = parseJsonBody<{ runtime: { intakePaused?: boolean } }>(await requestLocal({ port, path: '/api/status' }))
    assert.equal(pausedStatus.runtime.intakePaused, true)

    const intakeResumeNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/intake',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paused: false }),
    })
    assert.equal(intakeResumeNode.statusCode, 200)
    assert.equal(parseJsonBody<{ intakePaused: boolean }>(intakeResumeNode).intakePaused, false)
    const resumedStatus = parseJsonBody<{ runtime: { intakePaused?: boolean } }>(await requestLocal({ port, path: '/api/status' }))
    assert.equal(resumedStatus.runtime.intakePaused, false)

    const invalidIntake = await requestLocal({
      port,
      method: 'POST',
      path: '/api/intake',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ paused: 'yes' }),
    })
    assert.equal(invalidIntake.statusCode, 400)

    const resetConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/reset',
      headers: { origin: goodOrigin },
    })
    assert.equal(resetConsole.statusCode, 200)

    const updateConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/update',
      headers: { origin: goodOrigin },
    })
    assert.equal(updateConsole.statusCode, 200)

    const bootstrapNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/bootstrap-runtime',
      headers: { 'content-type': 'application/json' },
    })
    assert.equal(bootstrapNode.statusCode, 200)

    const userId = 'user-console-compatible'
    const codexSeeded = seedCodexAccount(userId)

    const dismissConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/codex-oauth/device/dismiss',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ userId }),
    })
    assert.equal(dismissConsole.statusCode, 200)
    assert.equal(existsSync(getCodexPendingPath(userId)), false)

    const selectNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/codex-oauth/accounts/select',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId, accountId: 'acct-1' }),
    })
    assert.equal(selectNode.statusCode, 200)
    assert.equal(parseJsonBody<{ activeAccountId: string | null }>(selectNode).activeAccountId, 'acct-1')

    const removeConsole = await requestLocal({
      port,
      method: 'DELETE',
      path: `/api/codex-oauth/accounts/acct-1?userId=${encodeURIComponent(userId)}`,
      headers: { origin: goodOrigin },
    })
    assert.equal(removeConsole.statusCode, 200)
    assert.deepEqual(parseJsonBody<{ accounts: unknown[] }>(removeConsole).accounts, [])
    assert.equal(existsSync(path.join(codexSeeded.accountDir, 'auth.json')), false)

    const hostEnableConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/host/enable',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(hostEnableConsole.statusCode, 409)

    const hostStopNode = await requestLocal({
      port,
      method: 'POST',
      path: '/api/host/stop',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(hostStopNode.statusCode, 200)

    const hostEmergencyConsole = await requestLocal({
      port,
      method: 'POST',
      path: '/api/host/emergency-stop',
      headers: {
        origin: goodOrigin,
        'content-type': 'application/json',
      },
      body: '{}',
    })
    assert.equal(hostEmergencyConsole.statusCode, 200)
  })
})

const connectTerminalDirect = async (params: {
  url: string
  origin?: string
  headers?: Record<string, string>
}) => await new Promise<{ opened: boolean; closeCode?: number; message: string }>((resolve) => {
  let settled = false
  let opened = false
  let message = ''
  let closeCode: number | undefined
  const ws = new WebSocket(params.url, undefined, {
    ...(params.origin ? { origin: params.origin } : {}),
    ...(params.headers ? { headers: params.headers } : {}),
  })
  const finish = () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    try {
      ws.terminate()
    } catch {
      // Ignore cleanup errors after the socket already closed.
    }
    resolve({ opened, closeCode, message })
  }
  const timer = setTimeout(finish, 3000)
  ws.on('open', () => {
    opened = true
  })
  ws.on('message', (payload) => {
    message = String(payload)
  })
  ws.on('close', (code) => {
    closeCode = code
    finish()
  })
  ws.on('error', () => {
    // Connection-level rejections surface through close or the fallback timer.
  })
})

test('terminal-direct upgrade requires loopback target and preserves origin allowlist plus ticket validation', async () => {
  await withLocalWorkerEnv(async ({ port }) => {
    const baseUrl = `ws://127.0.0.1:${port}/api/terminal-direct/ws`

    const consoleOrigin = await connectTerminalDirect({
      url: `${baseUrl}?ticket=fake-ticket`,
      origin: `http://127.0.0.1:${port}`,
    })
    assert.equal(consoleOrigin.message.includes('invalid or expired'), true)
    assert.equal(consoleOrigin.closeCode, 1008)

    const webOrigin = await connectTerminalDirect({
      url: `${baseUrl}?ticket=fake-ticket`,
      origin: 'https://wemux.ai',
    })
    assert.equal(webOrigin.message.includes('invalid or expired'), true)
    assert.equal(webOrigin.closeCode, 1008)

    const evilOrigin = await connectTerminalDirect({
      url: `${baseUrl}?ticket=fake-ticket`,
      origin: 'https://evil.example',
    })
    assert.equal(evilOrigin.opened, false)
    assert.equal(evilOrigin.message, '')

    const missingTicket = await connectTerminalDirect({
      url: baseUrl,
      origin: `http://127.0.0.1:${port}`,
    })
    assert.equal(missingTicket.opened, false)
    assert.equal(missingTicket.message, '')

    const reboundHost = await connectTerminalDirect({
      url: `${baseUrl}?ticket=fake-ticket`,
      origin: `http://127.0.0.1:${port}`,
      headers: { host: `evil.example:${port}` },
    })
    assert.equal(reboundHost.opened, false)
    assert.equal(reboundHost.message, '')
  })
})
