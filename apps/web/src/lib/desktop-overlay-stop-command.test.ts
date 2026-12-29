import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import type { MainChatSession } from '@shared/types'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { createDesktopOverlayHost } from '../../../desktop/src/overlays/desktop-overlay-host.mjs'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { DynamicIslandController } from '../../../desktop/src/overlays/dynamic-island.mjs'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { createOverlayPreferenceStore } from '../../../desktop/src/overlays/overlay-preferences.mjs'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { createFakeElectron, createFakeOverlayBridge, flush as flushElectron } from '../../../desktop/src/overlays/fake-electron.mjs'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { createFakeDocument } from '../../../desktop/src/overlays/test-dom.mjs'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import islandApp from '../../../desktop/src/overlays/renderer/island-app.js'
// @ts-expect-error shared desktop JS module has no TypeScript declaration file
import { validateOverlayAction } from '../../../desktop/src/overlays/overlay-contract.mjs'
import {
  buildDesktopOverlaySnapshot,
  resolveDesktopOverlayCommand,
} from './desktop-overlay-bridge'

const here = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = readFileSync(
  path.resolve(here, '../../../desktop/src/preload.cjs'),
  'utf8',
)
const overlayPreloadSource = readFileSync(
  path.resolve(here, '../../../desktop/src/overlays/overlay-preload.cjs'),
  'utf8',
)

const whitelistOverlayAction = (action: unknown) => {
  const sent: Array<{ channel: string; payload: unknown }> = []
  let exposed: { sendAction: (value: unknown) => boolean } | undefined
  const sandbox = {
    require(name: string) {
      if (name === 'electron') {
        return {
          contextBridge: {
            exposeInMainWorld(_name: string, api: { sendAction: (value: unknown) => boolean }) {
              exposed = api
            },
          },
          ipcRenderer: {
            on() {},
            send(channel: string, payload: unknown) {
              sent.push({ channel, payload: JSON.parse(JSON.stringify(payload)) })
            },
          },
        }
      }
      throw new Error(`unexpected require: ${name}`)
    },
    process: { isMainFrame: true },
  }
  vm.runInNewContext(overlayPreloadSource, sandbox, { filename: 'overlay-preload.cjs' })
  assert.ok(exposed)
  const accepted = exposed.sendAction(action)
  return { accepted, sent }
}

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
  let latestHostSnapshot: {
    bots: Array<{ id: string; status: string; updatedAt: number; canStop: boolean; stopVersion?: number }>
  } | null = null
  host.host.subscribe((snapshot: typeof latestHostSnapshot) => {
    latestHostSnapshot = snapshot
  })
  const latestPublishedBot = (botId = 'bot-alpha') => {
    const bot = latestHostSnapshot?.bots.find((candidate) => candidate.id === botId)
    assert.ok(bot?.stopVersion, `host did not publish a stopVersion for ${botId}`)
    return bot
  }
  const stopHost = (botId = 'bot-alpha') => {
    const bot = latestPublishedBot(botId)
    return host.host.stopBot(botId, { status: bot.status, updatedAt: bot.updatedAt }, bot.stopVersion)
  }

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
    latestPublishedBot,
    stopHost,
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
      const pending = harness.stopHost()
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
    const pending = harness.stopHost()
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
    const pending = harness.stopHost()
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
      const firstPending = harness.stopHost()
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

      const nextPending = harness.stopHost()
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
    const pending = harness.stopHost()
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
      const pending = harness.stopHost()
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

const primaryDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  scaleFactor: 2,
  internal: true,
}

test('renderer stop click is bound to the rendered stopVersion and cannot stop a replacement session', async () => {
  const harness = createHarness({ commandTimeoutMs: 500 })
  const electron = createFakeElectron({ displays: [primaryDisplay], primaryId: 1 })
  const store = createOverlayPreferenceStore({ initial: { island: { enabled: false }, dock: {} } })
  const controller = new DynamicIslandController({
    createWindow: (bounds: Record<string, unknown>) => new electron.BrowserWindow({ ...bounds, show: false }),
    loadWindow: (win: { loadFile: (path: string) => Promise<void> }) => win.loadFile('/fake/island.html'),
    getDisplays: () => electron.screen.getAllDisplays(),
    getPrimaryDisplay: () => electron.screen.getPrimaryDisplay(),
    getMainWindow: () => null,
    getFocusedWindow: () => null,
    host: harness.host.host,
    store,
    logger: { warn() {} },
  })
  const unsubscribeHost = harness.host.host.subscribe((snapshot: unknown) => controller.setSnapshot(snapshot))
  controller.enable()
  await flushElectron()
  const win = controller.getWindow()
  assert.ok(win)
  const rendererId = controller.getRendererId()
  assert.ok(rendererId)
  const bridge = createFakeOverlayBridge(win)
  const capturedActions: Array<Record<string, unknown>> = []
  bridge.sendAction = (action: Record<string, unknown>) => {
    capturedActions.push(JSON.parse(JSON.stringify(action)) as Record<string, unknown>)
    return true
  }
  const doc = createFakeDocument()
  const root = doc.createElement('div')
  root.setAttribute('id', 'island-root')
  root.setAttribute('class', 'island-root')
  doc.body.appendChild(root)
  const app = islandApp.mountIsland({ document: doc, bridge })
  try {
    const first = session('session-a')
    harness.publish([first], 'session-a')
    await flushElectron()
    await controller.handleAction(rendererId, { type: 'set-expanded', expanded: true })
    await flushElectron()

    const firstButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-alpha"]')
    assert.ok(firstButton)
    assert.equal(firstButton.getAttribute('data-stop-version'), '1')
    firstButton.click()
    assert.equal(capturedActions.length, 1)
    assert.deepEqual(Object.keys(capturedActions[0]).sort(), ['actionId', 'botId', 'stopVersion', 'type'])
    assert.equal(capturedActions[0].type, 'stop-bot')
    assert.equal(capturedActions[0].botId, 'bot-alpha')
    assert.equal(capturedActions[0].stopVersion, 1)
    assert.match(String(capturedActions[0].actionId), /^stop-[a-z0-9]+-\d+$/)
    assert.equal(JSON.stringify(capturedActions).includes('stopTargetKey'), false)
    assert.equal(JSON.stringify(capturedActions).includes('session-'), false)
    assert.equal(JSON.stringify(capturedActions).includes('secret title'), false)
    assert.equal(harness.held.length, 0)

    // Same Bot, same status and identical timestamp, replacement session B.
    const replacement = session('session-b', { updatedAt: first.updatedAt })
    harness.publish([replacement], 'session-b')
    await flushElectron()
    const secondButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-alpha"]')
    assert.ok(secondButton)
    assert.equal(secondButton.getAttribute('data-stop-version'), '2')
    assert.equal(harness.latestPublishedBot().stopVersion, 2)

    // Replay the captured click through the real overlay preload whitelist and controller.
    const staleWhitelisted = whitelistOverlayAction(capturedActions[0])
    assert.equal(staleWhitelisted.accepted, true)
    assert.deepEqual(staleWhitelisted.sent.map((entry) => entry.payload), [capturedActions[0]])
    assert.deepEqual(await controller.handleAction(rendererId, staleWhitelisted.sent[0].payload), {
      ok: false,
      reason: 'stop_target_changed',
    })
    assert.equal(harness.held.length, 0, 'stale click must not acquire a fresh 5s command deadline')
    assert.deepEqual(harness.stopCalls, [])

    // Even bypassing the controller, main rejects the stale version.
    assert.deepEqual(await harness.host.host.stopBot('bot-alpha', {
      status: 'running',
      updatedAt: Date.parse(first.updatedAt!),
    }, 1), { ok: false, reason: 'stop_target_changed' })
    assert.equal(harness.held.length, 0)

    // Missing stopVersion or actionId is rejected by the preload and the action contract.
    assert.equal(whitelistOverlayAction({ type: 'stop-bot', botId: 'bot-alpha' }).accepted, false)
    assert.deepEqual(validateOverlayAction({ type: 'stop-bot', botId: 'bot-alpha' }), {
      ok: false,
      reason: 'invalid_stop_version',
    })
    assert.equal(whitelistOverlayAction({ type: 'stop-bot', botId: 'bot-alpha', stopVersion: 1 }).accepted, false)
    assert.deepEqual(validateOverlayAction({ type: 'stop-bot', botId: 'bot-alpha', stopVersion: 1 }), {
      ok: false,
      reason: 'invalid_action_id',
    })
    assert.deepEqual(validateOverlayAction({
      type: 'stop-bot', botId: 'bot-alpha', stopVersion: 1, actionId: 'stop-action-1',
    }), {
      ok: true,
      action: { type: 'stop-bot', botId: 'bot-alpha', stopVersion: 1, actionId: 'stop-action-1' },
    })

    // A fresh click on B carries version 2 and stops only session B through the real resolver.
    const freshButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-alpha"]')
    assert.ok(freshButton)
    assert.equal(freshButton.getAttribute('data-stop-version'), '2')
    freshButton.click()
    assert.equal(capturedActions.length, 2)
    assert.equal(capturedActions[1].type, 'stop-bot')
    assert.equal(capturedActions[1].botId, 'bot-alpha')
    assert.equal(capturedActions[1].stopVersion, 2)
    assert.match(String(capturedActions[1].actionId), /^stop-[a-z0-9]+-\d+$/)
    assert.notEqual(capturedActions[1].actionId, capturedActions[0].actionId)
    const freshWhitelisted = whitelistOverlayAction(capturedActions[1])
    assert.equal(freshWhitelisted.accepted, true)
    assert.deepEqual(freshWhitelisted.sent.map((entry) => entry.payload), [capturedActions[1]])
    const pendingStop = controller.handleAction(rendererId, freshWhitelisted.sent[0].payload)
    await flushElectron()
    assert.equal(harness.held.length, 1)
    const command = harness.held[0].payload
    assert.equal(command.type, 'stop-bot')
    assert.equal(typeof command.expiresAt, 'number')
    assert.equal(command.expected && (command.expected as Record<string, unknown>).updatedAt, Date.parse(first.updatedAt!))
    assert.equal(command.stopTargetKey, harness.publish([replacement], 'session-b').bots[0].stopTargetKey)
    assert.equal(JSON.stringify(command).includes('session-'), false)
    harness.deliverHeld(0)
    await flush()
    await flush()
    assert.deepEqual(await pendingStop, { ok: true })
    assert.deepEqual(harness.stopCalls, ['session-b'])

    // Replaying the same button event after the first response succeeds must not issue a second stop.
    assert.deepEqual(await controller.handleAction(rendererId, freshWhitelisted.sent[0].payload), {
      ok: false,
      reason: 'duplicate_action',
    })
    await flushElectron()
    assert.equal(harness.held.length, 1)
    assert.deepEqual(harness.stopCalls, ['session-b'])

    // A real new click on the same unchanged snapshot gets a fresh actionId and is still allowed.
    const newClickButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-alpha"]')
    assert.ok(newClickButton)
    assert.equal(newClickButton.getAttribute('data-stop-version'), '2')
    newClickButton.click()
    assert.equal(capturedActions.length, 3)
    assert.notEqual(capturedActions[2].actionId, capturedActions[1].actionId)
    const newClickWhitelisted = whitelistOverlayAction(capturedActions[2])
    assert.equal(newClickWhitelisted.accepted, true)
    const secondStop = controller.handleAction(rendererId, newClickWhitelisted.sent[0].payload)
    await flushElectron()
    assert.equal(harness.held.length, 2)
    harness.deliverHeld(1)
    await flush()
    await flush()
    assert.deepEqual(await secondStop, { ok: true })
    assert.deepEqual(harness.stopCalls, ['session-b', 'session-b'])
  } finally {
    app.destroy()
    unsubscribeHost()
    controller.dispose()
    harness.dispose()
  }
})
