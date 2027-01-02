import assert from 'node:assert/strict'
import test from 'node:test'
import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, ExecutorRecord } from '@shared/types'
import {
  buildPrimaryBotDefaultExecutorPayload,
  describeDesktopLocalNodeProgress,
  ensureDesktopLocalNodeOnline,
  getDesktopLocalNodeProgress,
  isDesktopLocalNodeErrorRetryable,
  resetDesktopLocalNodeProgressForTests,
  resolveDesktopLocalNodePairingDecision,
  shouldBindPrimaryBotDefaultExecutor,
} from './desktop-local-node'

const executor = (overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: 'exec-local',
  machineId: 'machine-1',
  machineName: 'test-mac',
  name: 'test-mac',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const agent = (defaultExecutorId = ''): AgentRecord => ({
  id: 'bot-ceo',
  name: 'CEO Bot',
  type: 'custom',
  status: 'offline',
  endpoint: null,
  ownerUserId: 'user-1',
  config: writeCustomAgentConfig({}, { role: 'CEO Bot', defaultExecutorId }),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastHeartbeatAt: null,
  workDir: '/tmp/wemux/bots/bot-ceo/workdir',
  workDirStatus: 'ready',
})

test('resolveDesktopLocalNodePairingDecision reports unavailable when the local worker is offline', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({ status: { running: false, reason: 'not_installed' } }),
    { action: 'unavailable', reason: 'not_installed' },
  )
})

test('resolveDesktopLocalNodePairingDecision keeps a paired visible executor online', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-local' },
      visibleExecutors: [executor()],
    }),
    { action: 'online', executorId: 'exec-local' },
  )
})

test('resolveDesktopLocalNodePairingDecision pairs unpaired or other-account local workers', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: false },
      visibleExecutors: [],
    }),
    { action: 'pair' },
  )
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-other-user' },
      visibleExecutors: [executor()],
    }),
    { action: 'pair' },
  )
})

test('resolveDesktopLocalNodePairingDecision waits instead of reporting online for a paired but offline executor', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-local' },
      visibleExecutors: [executor({ status: 'offline' })],
    }),
    { action: 'wait', executorId: 'exec-local' },
  )
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-local' },
      visibleExecutors: [executor({ status: 'disabled' })],
    }),
    { action: 'wait', executorId: 'exec-local' },
  )
})

const withMockDesktop = async ({
  nativeInvoke,
  fetchImpl,
}: {
  nativeInvoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>
  fetchImpl: typeof fetch
}, run: (events: string[]) => Promise<void>) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const previousFetch = globalThis.fetch
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const events: string[] = []
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __WEMUX_DESKTOP__: {
        platform: 'darwin',
        invoke: nativeInvoke,
        onDeepLink: () => () => {},
        onUpdate: () => () => {},
      },
      localStorage: storage,
      location: {
        origin: 'wemux-app://local',
        protocol: 'wemux-app:',
        hostname: 'local',
        pathname: '/',
        href: 'wemux-app://local/',
      },
      dispatchEvent: (event: Event) => {
        events.push((event as CustomEvent).type)
        return true
      },
    },
  })
  Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: fetchImpl })
  try {
    await run(events)
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: previousFetch })
  }
}

const jsonResponse = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
})

test('ensureDesktopLocalNodeOnline does not report online when the executor stays offline after pairing', async () => {
  let pairingRequests = 0
  const invoked: string[] = []
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker') {
        return { running: true, paired: false, port: 48100, reason: 'pairing_required' }
      }
      if (command === 'pair_local_worker') {
        pairingRequests += 1
        return { ok: true, executorId: 'exec-local' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ status: 'offline' })] })
      }
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', expiresAt: '2026-12-29T05:00:00.000Z' } })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 2, waitDelayMs: 0 })
    assert.deepEqual(result, {
      ok: false,
      executorId: 'exec-local',
      online: false,
      error: 'local_node_offline',
    })
    assert.equal(pairingRequests, 1)
    assert.deepEqual(events, [])
    assert.equal(invoked.includes('pair_local_worker'), true)
  })
})

test('ensureDesktopLocalNodeOnline does not report online or emit the online event when primary Bot binding fails', async () => {
  await withMockDesktop({
    nativeInvoke: async (command) => {
      if (command === 'ensure_local_worker') {
        return { running: true, paired: true, port: 48100, executorId: 'exec-local', reason: null }
      }
      return null
    },
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ status: 'online' })] })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ message: 'bind failed' }, 500)
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.equal(result.ok, false)
    assert.equal(result.online, true)
    assert.equal(result.executorId, 'exec-local')
    assert.equal(result.error, 'primary_bot_bind_failed')
    assert.deepEqual(events, [])
  })
})

test('ensureDesktopLocalNodeOnline installs and pairs the worker on a new computer, then verifies online before binding', async () => {
  const invoked: Array<{ command: string; args?: Record<string, unknown> }> = []
  let ensureCalls = 0
  let createdCode = 0
  const primary = agent('')
  await withMockDesktop({
    nativeInvoke: async (command, args) => {
      invoked.push({ command, args })
      if (command === 'ensure_local_worker') {
        ensureCalls += 1
        if (ensureCalls === 1) return { running: false, paired: false, reason: 'not_installed', port: null }
        return { running: true, paired: true, executorId: 'exec-local-new', port: 48100, reason: 'started' }
      }
      if (command === 'install_local_worker') {
        return { ok: true, exitCode: 0, executorId: 'exec-local-new' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        createdCode += 1
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', visibility: 'private' } })
      }
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ executorId: 'exec-local-new', status: 'online' })] })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [primary], primaryAgentId: primary.id })
      }
      if (url.endsWith(`/api/agents/${primary.id}`) && init?.method === 'PUT') {
        return jsonResponse({ agent: primary })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 2, waitDelayMs: 0 })
    assert.deepEqual(result, {
      ok: true,
      executorId: 'exec-local-new',
      online: true,
      boundBotId: primary.id,
    })
    const installCall = invoked.find((call) => call.command === 'install_local_worker')
    assert.ok(installCall)
    assert.deepEqual(installCall?.args, { pairingCode: 'ABCD1234' })
    assert.equal('serverUrl' in (installCall?.args ?? {}), false)
    assert.equal(invoked.some((call) => call.command === 'pair_local_worker'), false)
    assert.equal(createdCode, 1)
    assert.equal(events.includes('wemux:desktop-local-node-online'), true)
  })
})

test('ensureDesktopLocalNodeOnline surfaces installer failures without creating a second pairing code or reporting online', async () => {
  const invoked: string[] = []
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker') return { running: false, paired: false, reason: 'not_installed', port: null }
      if (command === 'install_local_worker') return { ok: false, error: 'pairing code already used' }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', visibility: 'private' } })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(result, { ok: false, error: 'pairing code already used' })
    assert.deepEqual(invoked, ['ensure_local_worker', 'install_local_worker'])
    assert.deepEqual(events, [])
  })
})

test('ensureDesktopLocalNodeOnline never installs or revives a manually stopped node', async () => {
  const invoked: string[] = []
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker') return { running: false, paired: true, stoppedByUser: true, reason: 'stopped_by_user', port: null }
      return null
    },
    fetchImpl: async () => jsonResponse({ message: 'must not call api' }, 500),
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(result, { ok: false, error: 'stopped_by_user' })
    assert.deepEqual(invoked, ['ensure_local_worker'])
    assert.deepEqual(events, [])
  })
})

test('ensureDesktopLocalNodeOnline emits the online event only after executor online and binding succeed', async () => {
  let updatedPayload: Record<string, unknown> | null = null
  const primary = agent('')
  await withMockDesktop({
    nativeInvoke: async (command) => {
      if (command === 'ensure_local_worker') {
        return { running: true, paired: true, port: 48100, executorId: 'exec-local', reason: null }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ status: 'online' })] })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [primary], primaryAgentId: primary.id })
      }
      if (url.endsWith(`/api/agents/${primary.id}`) && init?.method === 'PUT') {
        updatedPayload = JSON.parse(String(init.body)) as Record<string, unknown>
        return jsonResponse({ agent: { ...primary, config: updatedPayload.config } })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(result, { ok: true, executorId: 'exec-local', online: true, boundBotId: primary.id })
    assert.equal(events.includes('wemux:desktop-local-node-online'), true)
    assert.equal(updatedPayload?.name, 'CEO Bot')
  })
})

test('ensureDesktopLocalNodeOnline keeps the paired binding retryable when executor listing fails', async () => {
  const invoked: string[] = []
  let pairingCodeRequests = 0
  let agentRequests = 0
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker') {
        return { running: true, paired: true, port: 48100, executorId: 'exec-local', reason: null }
      }
      if (command === 'pair_local_worker') {
        return { ok: true, executorId: 'exec-replacement' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        throw new Error('executor list failed')
      }
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        pairingCodeRequests += 1
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', visibility: 'private' } })
      }
      if (url.endsWith('/api/agents') || url.includes('/api/agents/')) {
        agentRequests += 1
        return jsonResponse({ message: 'must not bind' }, 500)
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(result, {
      ok: false,
      executorId: 'exec-local',
      online: false,
      retryable: true,
      error: 'executor_list_unavailable',
    })
    assert.deepEqual(invoked, ['ensure_local_worker'])
    assert.equal(pairingCodeRequests, 0)
    assert.equal(agentRequests, 0)
    assert.deepEqual(events, [])
  })
})

test('ensureDesktopLocalNodeOnline reuses the original node after executor listing recovers', async () => {
  const invoked: string[] = []
  const primary = agent('')
  let listCalls = 0
  let listShouldFail = true
  let pairingCodeRequests = 0
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker') {
        return { running: true, paired: true, port: 48100, executorId: 'exec-local', reason: null }
      }
      if (command === 'pair_local_worker') {
        return { ok: true, executorId: 'exec-replacement' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        listCalls += 1
        if (listShouldFail) {
          throw new Error('executor list failed')
        }
        return jsonResponse({ executors: [executor({ executorId: 'exec-local', status: 'online' })] })
      }
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        pairingCodeRequests += 1
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', visibility: 'private' } })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [primary], primaryAgentId: primary.id })
      }
      if (url.endsWith(`/api/agents/${primary.id}`) && init?.method === 'PUT') {
        return jsonResponse({ agent: { ...primary, config: JSON.parse(String(init.body)).config } })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const first = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(first, {
      ok: false,
      executorId: 'exec-local',
      online: false,
      retryable: true,
      error: 'executor_list_unavailable',
    })
    assert.equal(events.length, 0)
    assert.deepEqual(invoked, ['ensure_local_worker'])

    listShouldFail = false
    const second = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
    assert.deepEqual(second, {
      ok: true,
      executorId: 'exec-local',
      online: true,
      boundBotId: primary.id,
    })
    assert.equal(pairingCodeRequests, 0)
    assert.equal(invoked.some((command) => command === 'pair_local_worker'), false)
    assert.equal(invoked.filter((command) => command === 'ensure_local_worker').length, 2)
    assert.equal(events.includes('wemux:desktop-local-node-online'), true)
    assert.equal(listCalls, 2)
  })
})

test('ensureDesktopLocalNodeOnline still pairs a truly unpaired worker on first open', async () => {
  const invoked: Array<{ command: string; args?: Record<string, unknown> }> = []
  let pairingCodeRequests = 0
  let listCalls = 0
  await withMockDesktop({
    nativeInvoke: async (command, args) => {
      invoked.push({ command, args })
      if (command === 'ensure_local_worker') {
        return { running: true, paired: false, port: 48100, reason: 'pairing_required' }
      }
      if (command === 'pair_local_worker') {
        return { ok: true, executorId: 'exec-local' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors')) {
        listCalls += 1
        if (listCalls === 1) {
          throw new Error('executor list failed')
        }
        return jsonResponse({ executors: [executor({ executorId: 'exec-local', status: 'online' })] })
      }
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        pairingCodeRequests += 1
        return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234', visibility: 'private' } })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [], primaryAgentId: null })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 2, waitDelayMs: 0 })
    const pairCall = invoked.find((call) => call.command === 'pair_local_worker')
    assert.equal(result.ok, true)
    assert.equal(result.executorId, 'exec-local')
    assert.equal(result.online, true)
    assert.equal(pairingCodeRequests, 1)
    assert.equal(invoked.filter((call) => call.command === 'pair_local_worker').length, 1)
    assert.equal(pairCall?.args?.pairingCode, 'ABCD1234')
    assert.equal(events.includes('wemux:desktop-local-node-online'), true)
  })
})

test('primary Bot default executor binding only fills empty bindings', () => {
  assert.equal(shouldBindPrimaryBotDefaultExecutor(agent('')), true)
  assert.equal(shouldBindPrimaryBotDefaultExecutor(agent('exec-existing')), false)
  assert.equal(shouldBindPrimaryBotDefaultExecutor(null), false)

  const payload = buildPrimaryBotDefaultExecutorPayload(agent(''), 'exec-local')
  assert.equal(payload.name, 'CEO Bot')
  assert.equal(payload.type, 'custom')
  const config = payload.config?.customAgent as { defaultExecutorId?: string; role?: string }
  assert.equal(config.defaultExecutorId, 'exec-local')
  assert.equal(config.role, 'CEO Bot')
})

test('mobile WebView shells never run ensure_local_worker during desktop auto-enroll', async () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let invoked = 0
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __WEMUX_MOBILE__: {
        platform: 'android',
        invoke: async () => {
          invoked += 1
          return { executorId: 'must-not-be-used' }
        },
      },
    },
  })
  try {
    assert.deepEqual(await ensureDesktopLocalNodeOnline(), { ok: false, skipped: true })
    assert.equal(invoked, 0)
  } finally {
    if (windowDescriptor) {
      Object.defineProperty(globalThis, 'window', windowDescriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  }
})

test('ensureDesktopLocalNodeOnline repairs a start_failed install through the official installer', async () => {
  const invoked: Array<{ command: string; args?: Record<string, unknown> }> = []
  let ensureCalls = 0
  let createdCode = 0
  const primary = agent('exec-repaired')
  await withMockDesktop({
    nativeInvoke: async (command, args) => {
      invoked.push({ command, args })
      if (command === 'ensure_local_worker') {
        ensureCalls += 1
        if (ensureCalls === 1) {
          return { running: false, paired: false, reason: 'start_failed', installed: true, port: 48100, error: 'worker did not become reachable after start' }
        }
        return { running: true, paired: true, executorId: 'exec-repaired', port: 48100, reason: 'started' }
      }
      if (command === 'install_local_worker') {
        return { ok: true, exitCode: 0, executorId: 'exec-repaired' }
      }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        createdCode += 1
        return jsonResponse({ pairingCode: { pairingCode: 'REPAIR99', visibility: 'private' } })
      }
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ executorId: 'exec-repaired', status: 'online' })] })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [primary], primaryAgentId: primary.id })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 2, waitDelayMs: 0 })
    assert.deepEqual(result, { ok: true, executorId: 'exec-repaired', online: true, boundBotId: undefined })
    assert.deepEqual(invoked.map((call) => call.command), ['ensure_local_worker', 'install_local_worker', 'ensure_local_worker'])
    assert.deepEqual(invoked[1]?.args, { pairingCode: 'REPAIR99' })
    assert.equal(createdCode, 1)
    assert.equal(events.includes('wemux:desktop-local-node-online'), true)
  })
})

test('ensureDesktopLocalNodeOnline forceInstall repairs a broken install but never revives a manual stop', async () => {
  const invoked: string[] = []
  const primary = agent('exec-forced')
  await withMockDesktop({
    nativeInvoke: async (command) => {
      invoked.push(command)
      if (command === 'ensure_local_worker' && invoked.filter((c) => c === 'ensure_local_worker').length === 1) {
        return { running: false, paired: true, reason: 'worker_not_running', installed: true, port: 48100 }
      }
      if (command === 'ensure_local_worker') {
        return { running: true, paired: true, executorId: 'exec-forced', port: 48100, reason: 'started' }
      }
      if (command === 'install_local_worker') return { ok: true, executorId: 'exec-forced' }
      return null
    },
    fetchImpl: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
        return jsonResponse({ pairingCode: { pairingCode: 'FORCE777', visibility: 'private' } })
      }
      if (url.endsWith('/api/control-plane/executors')) {
        return jsonResponse({ executors: [executor({ executorId: 'exec-forced', status: 'online' })] })
      }
      if (url.endsWith('/api/agents')) {
        return jsonResponse({ agents: [primary], primaryAgentId: primary.id })
      }
      return jsonResponse({ message: 'unexpected' }, 500)
    },
  }, async () => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0, forceInstall: true })
    assert.deepEqual(result, { ok: true, executorId: 'exec-forced', online: true, boundBotId: undefined })
    assert.deepEqual(invoked, ['ensure_local_worker', 'install_local_worker', 'ensure_local_worker'])
  })

  const stoppedInvoked: string[] = []
  await withMockDesktop({
    nativeInvoke: async (command) => {
      stoppedInvoked.push(command)
      if (command === 'ensure_local_worker') {
        return { running: false, paired: true, stoppedByUser: true, reason: 'stopped_by_user', port: null }
      }
      return null
    },
    fetchImpl: async () => jsonResponse({ message: 'must not call api' }, 500),
  }, async (events) => {
    const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0, forceInstall: true })
    assert.deepEqual(result, { ok: false, error: 'stopped_by_user' })
    assert.deepEqual(stoppedInvoked, ['ensure_local_worker'])
    assert.deepEqual(events, [])
  })
})

test('desktop local node progress exposes installing, starting, and connecting phases in order', async () => {
  resetDesktopLocalNodeProgressForTests()
  const observed: string[] = []
  let ensureCalls = 0
  try {
    await withMockDesktop({
      nativeInvoke: async (command) => {
        observed.push(`${command}:${getDesktopLocalNodeProgress().phase}`)
        if (command === 'ensure_local_worker') {
          ensureCalls += 1
          if (ensureCalls === 1) return { running: false, paired: false, reason: 'not_installed', port: null }
          return { running: true, paired: true, executorId: 'exec-local-new', port: 48100, reason: 'started' }
        }
        if (command === 'install_local_worker') {
          return { ok: true, executorId: 'exec-local-new' }
        }
        return null
      },
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
          return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234' } })
        }
        if (url.endsWith('/api/control-plane/executors')) {
          return jsonResponse({ executors: [executor({ executorId: 'exec-local-new', status: 'online' })] })
        }
        if (url.endsWith('/api/agents')) {
          return jsonResponse({ agents: [], primaryAgentId: null })
        }
        return jsonResponse({ message: 'unexpected' }, 500)
      },
    }, async () => {
      const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
      assert.equal(result.ok, true)
      assert.equal(getDesktopLocalNodeProgress().phase, 'online')
    })
    assert.equal(observed[0], 'ensure_local_worker:starting')
    assert.equal(observed.includes('install_local_worker:installing'), true)
    assert.equal(observed.filter((entry) => entry === 'ensure_local_worker:starting').length >= 2, true)
  } finally {
    resetDesktopLocalNodeProgressForTests()
  }
})

test('desktop local node progress reports connecting while pairing and retryable start failures', async () => {
  resetDesktopLocalNodeProgressForTests()
  const observed: string[] = []
  try {
    await withMockDesktop({
      nativeInvoke: async (command) => {
        observed.push(`${command}:${getDesktopLocalNodeProgress().phase}`)
        if (command === 'ensure_local_worker') {
          return { running: true, paired: false, port: 48100, reason: 'pairing_required' }
        }
        if (command === 'pair_local_worker') {
          return { ok: true, executorId: 'exec-local' }
        }
        return null
      },
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url.endsWith('/api/control-plane/executors/pairing-codes') && init?.method === 'POST') {
          return jsonResponse({ pairingCode: { pairingCode: 'ABCD1234' } })
        }
        if (url.endsWith('/api/control-plane/executors')) {
          return jsonResponse({ executors: [executor({ status: 'online' })] })
        }
        if (url.endsWith('/api/agents')) {
          return jsonResponse({ agents: [], primaryAgentId: null })
        }
        return jsonResponse({ message: 'unexpected' }, 500)
      },
    }, async () => {
      const result = await ensureDesktopLocalNodeOnline({ waitAttempts: 1, waitDelayMs: 0 })
      assert.equal(result.ok, true)
    })
    assert.equal(observed.includes('pair_local_worker:connecting'), true)
    assert.equal(getDesktopLocalNodeProgress().phase, 'online')

    const zh = describeDesktopLocalNodeProgress({ phase: 'installing', stage: 'install', updatedAt: 1 }, 'zh')
    assert.equal(zh.label, '正在安装')
    assert.equal(describeDesktopLocalNodeProgress({ phase: 'starting', stage: 'start', updatedAt: 1 }, 'zh').label, '正在启动中')
    assert.equal(describeDesktopLocalNodeProgress({ phase: 'connecting', stage: 'connect', updatedAt: 1 }, 'zh').label, '正在连接')
    const failed = describeDesktopLocalNodeProgress({ phase: 'error', stage: 'install', error: 'install failed', retryable: true, updatedAt: 1 }, 'zh')
    assert.equal(failed.label, '安装失败')
    assert.equal(failed.canRetry, true)
    assert.equal(describeDesktopLocalNodeProgress({ phase: 'error', stage: 'start', error: 'stopped_by_user', updatedAt: 1 }, 'zh').canRetry, false)
    assert.equal(isDesktopLocalNodeErrorRetryable('stopped_by_user'), false)
    assert.equal(isDesktopLocalNodeErrorRetryable('start_failed'), true)
  } finally {
    resetDesktopLocalNodeProgressForTests()
  }
})
