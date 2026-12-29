import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import type { MainChatSession } from '@shared/types'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { createDesktopOverlayHost } from '../../../desktop/src/overlays/desktop-overlay-host.mjs'
import {
  buildDesktopOverlaySnapshot,
  resolveDesktopOverlayCommand,
} from './desktop-overlay-bridge'

const preloadSource = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../desktop/src/preload.cjs'),
  'utf8',
)

const session = (id: string, overrides: Partial<MainChatSession> = {}): MainChatSession => ({
  id,
  title: 'secret title',
  customAgentId: 'bot-alpha',
  agentRunningStatus: 'executing',
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:05:00.000Z',
  ...overrides,
})

const flush = () => new Promise((resolve) => setImmediate(resolve))

type Deferred = {
  promise: Promise<{ ok: boolean }>
  resolve: (value: { ok: boolean }) => void
}

const createHarness = ({
  commandTimeoutMs = 5_000,
  registerListener = true,
  onStop,
}: {
  commandTimeoutMs?: number
  registerListener?: boolean
  onStop?: (sessionId: string) => Promise<{ ok: boolean }> | { ok: boolean }
} = {}) => {
  const ipcListeners = new Map<string, Array<(event: unknown, ...args: unknown[]) => void>>()
  const ipcMain = {
    on(type: string, listener: (event: unknown, ...args: unknown[]) => void) {
      if (!ipcListeners.has(type)) ipcListeners.set(type, [])
      ipcListeners.get(type)!.push(listener)
    },
    removeListener(type: string, listener: (event: unknown, ...args: unknown[]) => void) {
      const list = ipcListeners.get(type)
      if (!list) return
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    },
    emit(type: string, event: unknown, ...args: unknown[]) {
      for (const listener of [...(ipcListeners.get(type) ?? [])]) listener(event, ...args)
    },
  }
  const held: Array<{ channel: string; payload: Record<string, unknown> }> = []
  const results: Array<{ id: string; ok: boolean; error?: string }> = []
  const webContents = {
    id: 1,
    isDestroyed: () => false,
    send(channel: string, payload: Record<string, unknown>) {
      held.push({ channel, payload })
    },
  }
  const preloadListeners = new Map<string, Array<(event: unknown, payload: unknown) => void>>()
  const ipcRenderer = {
    on(channel: string, listener: (event: unknown, payload: unknown) => void) {
      if (!preloadListeners.has(channel)) preloadListeners.set(channel, [])
      preloadListeners.get(channel)!.push(listener)
    },
    send(channel: string, payload: { id: string; ok: boolean; error?: string }) {
      const normalized = JSON.parse(JSON.stringify(payload)) as { id: string; ok: boolean; error?: string }
      results.push(normalized)
      ipcMain.emit(channel, { sender: webContents }, normalized)
    },
  }
  type ExposedApi = {
    overlay: {
      publishSnapshot: (snapshot: unknown) => boolean
      onCommand: (listener: (command: unknown) => Promise<{ ok: boolean; error?: string }>) => () => void
    }
  }
  let exposedApi: ExposedApi | undefined
  const sandbox = {
    require(name: string) {
      if (name === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld(_name: string, api: ExposedApi) { exposedApi = api },
          },
          ipcRenderer,
        }
      }
      throw new Error(`unexpected require: ${name}`)
    },
    process: { isMainFrame: true, platform: 'darwin' },
  }
  vm.runInNewContext(preloadSource, sandbox, { filename: 'preload.cjs' })
  const bridge = (exposedApi as ExposedApi | undefined)?.overlay
  assert.ok(bridge)

  const host = createDesktopOverlayHost({
    ipcMain,
    getMainWindow: () => ({ isDestroyed: () => false, webContents }),
    authorizeSender: (event: { sender?: unknown }) => event?.sender === webContents,
    isLocalFrontend: () => true,
    showMainWindow: () => {},
    logger: { warn: () => {} },
    commandTimeoutMs,
  })

  let currentSessions: MainChatSession[] = []
  let selectedMainChatSessionId: string | undefined
  const stopCalls: string[] = []
  const seenCommandIds = new Set<string>()

  const attachListener = () => bridge.onCommand(async (command: unknown) => {
    const resolved = resolveDesktopOverlayCommand(command, {
      mainChatSessions: currentSessions,
      selectedMainChatSessionId,
      nowMs: Date.now(),
      seenCommandIds,
    })
    if (!resolved.ok) return { ok: false, error: resolved.error }
    if (resolved.action === 'open-chat') return { ok: true }
    stopCalls.push(resolved.sessionId)
    return onStop ? onStop(resolved.sessionId) : { ok: true }
  })
  let unsubscribe = registerListener ? attachListener() : () => {}

  const publish = (sessions: MainChatSession[], selected?: string) => {
    currentSessions = sessions
    selectedMainChatSessionId = selected
    const snapshot = buildDesktopOverlaySnapshot({
      locale: 'zh',
      agents: [],
      primaryAgentId: undefined,
      mainChatSessions: sessions,
      selectedMainChatSessionId: selected,
      nowMs: Date.now(),
    })
    assert.equal(bridge.publishSnapshot(snapshot), true)
    return snapshot
  }

  const deliverHeld = (index: number) => {
    const message = held[index]
    assert.ok(message)
    for (const listener of [...(preloadListeners.get('wemux:overlay-command') ?? [])]) {
      listener({}, message.payload)
    }
  }

  return {
    host,
    held,
    results,
    stopCalls,
    publish,
    deliverHeld,
    attachListener() {
      unsubscribe()
      unsubscribe = attachListener()
    },
    dispose() {
      unsubscribe()
      host.dispose()
    },
  }
}

const withKeepAlive = async (fn: () => Promise<void>, keepAliveMs = 2_000) => {
  const keepAlive = setTimeout(() => {}, keepAliveMs)
  try {
    await fn()
  } finally {
    clearTimeout(keepAlive)
  }
}

test('late delivery after the default 5s main timeout cannot stop the replacement session', async () => {
  await withKeepAlive(async () => {
    const harness = createHarness()
    try {
      harness.publish([session('session-a')])
      const pending = harness.host.host.stopBot('bot-alpha')
      assert.equal(harness.held.length, 1)
      const payload = harness.held[0].payload
      assert.equal(payload.type, 'stop-bot')
      assert.equal(typeof payload.expiresAt, 'number')
      assert.equal(payload.stopTargetKey, harness.publish([session('session-a')]).bots[0].stopTargetKey)
      for (const forbidden of ['sessionId', 'content', 'title', 'message']) {
        assert.equal(Object.prototype.hasOwnProperty.call(payload, forbidden), false)
      }
      assert.deepEqual(await pending, { ok: false, reason: 'timeout' })

      harness.publish([
        session('session-b', { updatedAt: '2026-12-29T10:06:00.000Z' }),
      ], 'session-b')
      harness.deliverHeld(0)
      await flush()
      await flush()
      assert.deepEqual(harness.stopCalls, [])
      assert.deepEqual(harness.results.at(-1), {
        id: payload.id,
        ok: false,
        error: 'command_expired',
      })
    } finally {
      harness.dispose()
    }
  }, 7_000)
})

test('switching to another active session within the deadline is rejected', async () => {
  const harness = createHarness({ commandTimeoutMs: 500 })
  try {
    harness.publish([session('session-a')])
    const pending = harness.host.host.stopBot('bot-alpha')
    harness.publish([
      session('session-b', { updatedAt: '2026-12-29T10:06:00.000Z' }),
    ], 'session-b')
    harness.deliverHeld(0)
    await flush()
    await flush()
    assert.deepEqual(harness.stopCalls, [])
    assert.equal(harness.results.at(-1)?.ok, false)
    assert.equal(harness.results.at(-1)?.error, 'stop_target_changed')
    assert.deepEqual(await pending, { ok: false, error: 'stop_target_changed' })
  } finally {
    harness.dispose()
  }
})

test('normal in-time stop executes once and a duplicate delivery is rejected', async () => {
  const harness = createHarness({ commandTimeoutMs: 500 })
  try {
    harness.publish([session('session-a')])
    const pending = harness.host.host.stopBot('bot-alpha')
    harness.deliverHeld(0)
    assert.deepEqual(await pending, { ok: true })
    assert.deepEqual(harness.stopCalls, ['session-a'])
    assert.deepEqual(harness.results.at(-1), { id: harness.held[0].payload.id, ok: true })

    harness.deliverHeld(0)
    await flush()
    await flush()
    assert.deepEqual(harness.stopCalls, ['session-a'])
    assert.deepEqual(harness.results.at(-1), {
      id: harness.held[0].payload.id,
      ok: false,
      error: 'duplicate_command',
    })
  } finally {
    harness.dispose()
  }
})

test('no listener rejects the command and a late listener never receives it', async () => {
  await withKeepAlive(async () => {
    const harness = createHarness({ commandTimeoutMs: 30, registerListener: false })
    try {
      harness.publish([session('session-a')])
      const firstPending = harness.host.host.stopBot('bot-alpha')
      harness.deliverHeld(0)
      await flush()
      await flush()
      assert.deepEqual(harness.stopCalls, [])
      assert.deepEqual(harness.results.at(-1), {
        id: harness.held[0].payload.id,
        ok: false,
        error: 'no_listener',
      })

      assert.deepEqual(await firstPending, { ok: false, error: 'no_listener' })
      harness.attachListener()
      await flush()
      assert.deepEqual(harness.stopCalls, [])

      const nextPending = harness.host.host.stopBot('bot-alpha')
      harness.deliverHeld(1)
      assert.deepEqual(await nextPending, { ok: true })
      assert.deepEqual(harness.stopCalls, ['session-a'])
    } finally {
      harness.dispose()
    }
  })
})

test('selection changes and timestamp collisions still stop the clicked session only', async () => {
  const harness = createHarness({ commandTimeoutMs: 500 })
  try {
    const first = session('session-a')
    const second = session('session-b')
    harness.publish([first, second], 'session-a')
    const pending = harness.host.host.stopBot('bot-alpha')
    harness.publish([first, second], 'session-b')
    harness.deliverHeld(0)
    assert.deepEqual(await pending, { ok: true })
    assert.deepEqual(harness.stopCalls, ['session-a'])
  } finally {
    harness.dispose()
  }
})

test('a request issued before the deadline stays issued while duplicates cannot re-send it', async () => {
  await withKeepAlive(async () => {
    let deferred: Deferred | null = null
    const harness = createHarness({
      commandTimeoutMs: 30,
      onStop: () => {
        let resolve!: (value: { ok: boolean }) => void
        const promise = new Promise<{ ok: boolean }>((done) => { resolve = done })
        deferred = { promise, resolve }
        return promise
      },
    })
    try {
      harness.publish([session('session-a')])
      const pending = harness.host.host.stopBot('bot-alpha')
      harness.deliverHeld(0)
      await flush()
      assert.deepEqual(harness.stopCalls, ['session-a'], 'API request was already issued before expiry')
      assert.deepEqual(await pending, { ok: false, reason: 'timeout' })

      harness.deliverHeld(0)
      await flush()
      assert.deepEqual(harness.stopCalls, ['session-a'])
      assert.deepEqual(harness.results.at(-1), {
        id: harness.held[0].payload.id,
        ok: false,
        error: 'duplicate_command',
      })

      const request = deferred as unknown as Deferred
      request.resolve({ ok: true })
      await flush()
      await flush()
      assert.deepEqual(harness.stopCalls, ['session-a'], 'the issued request is not revoked or repeated')
    } finally {
      harness.dispose()
    }
  })
})
