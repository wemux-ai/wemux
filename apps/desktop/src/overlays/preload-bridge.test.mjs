import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const preloadPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'preload.cjs')
const source = readFileSync(preloadPath, 'utf8')

const loadPreload = ({ isMainFrame = true } = {}) => {
  const listeners = new Map()
  const sent = []
  const invoked = []
  const exposed = []
  const ipcRenderer = {
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, [])
      listeners.get(channel).push(listener)
    },
    send(channel, payload) {
      sent.push({ channel, payload })
    },
    invoke(channel, ...args) {
      invoked.push({ channel, args })
      return Promise.resolve(null)
    },
    emit(channel, payload) {
      for (const listener of listeners.get(channel) || []) listener({}, payload)
    },
  }
  const contextBridge = {
    exposeInMainWorld(name, api) {
      exposed.push({ name, api })
    },
  }
  const sandbox = {
    require(name) {
      if (name === 'electron') return { contextBridge, ipcRenderer }
      throw new Error(`unexpected require: ${name}`)
    },
    process: { isMainFrame, platform: 'darwin' },
  }
  vm.runInNewContext(source, sandbox, { filename: 'preload.cjs' })
  return { exposed, sent, invoked, ipcRenderer }
}

test('desktop preload exposes the narrow overlay bridge only to the main frame', () => {
  const { exposed } = loadPreload()
  assert.equal(exposed.length, 1)
  assert.equal(exposed[0].name, '__WEMUX_DESKTOP__')
  const bridge = exposed[0].api
  assert.equal(Object.isFrozen(bridge), true)
  assert.equal(Object.isFrozen(bridge.overlay), true)
  assert.deepEqual(Object.keys(bridge.overlay).sort(), ['onCommand', 'publishSnapshot'])
  assert.equal('invoke' in bridge.overlay, false)
  assert.equal('ipcRenderer' in bridge.overlay, false)
  assert.equal(source.includes('ipcRenderer.invoke(\'wemux:overlay'), false)

  const subframe = loadPreload({ isMainFrame: false })
  assert.equal(subframe.exposed.length, 0)
})

const stopCommand = (id, overrides = {}) => ({
  id,
  type: 'stop-bot',
  botId: 'bot-1',
  expiresAt: Date.now() + 5_000,
  expected: { status: 'running', updatedAt: 1 },
  stopTargetKey: '0123456789abcdef',
  ...overrides,
})

test('overlay bridge publishes plain snapshots and never replays commands without a listener', async () => {
  const { exposed, sent, ipcRenderer } = loadPreload()
  const bridge = exposed[0].api.overlay
  assert.equal(bridge.publishSnapshot(null), false)
  assert.equal(bridge.publishSnapshot([]), false)
  assert.equal(bridge.publishSnapshot('snapshot'), false)
  const snapshot = { locale: 'zh', bots: [{ id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: 1, canStop: true }] }
  assert.equal(bridge.publishSnapshot(snapshot), true)
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ channel: 'wemux:overlay-snapshot', payload: snapshot }])

  ipcRenderer.emit('wemux:overlay-command', stopCommand('cmd-1'))
  ipcRenderer.emit('wemux:overlay-command', { id: 'cmd-2', type: 'approve', botId: 'bot-1' })
  ipcRenderer.emit('wemux:overlay-command', { id: 'cmd-3', type: 'stop-bot', botId: '' })
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { channel: 'wemux:overlay-snapshot', payload: snapshot },
    { channel: 'wemux:overlay-command-result', payload: { id: 'cmd-1', ok: false, error: 'no_listener' } },
  ])

  const received = []
  const unsubscribe = bridge.onCommand(async (command) => {
    received.push(command)
    return { ok: true }
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(JSON.parse(JSON.stringify(received)), [])

  ipcRenderer.emit('wemux:overlay-command', { id: 'cmd-4', type: 'open-chat', botId: 'bot-2' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(JSON.parse(JSON.stringify(received)), [{ id: 'cmd-4', type: 'open-chat', botId: 'bot-2' }])
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    channel: 'wemux:overlay-command-result',
    payload: { id: 'cmd-4', ok: true },
  })

  const bounded = stopCommand('cmd-6', { sessionId: 'session-secret', content: 'secret content' })
  ipcRenderer.emit('wemux:overlay-command', bounded)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(JSON.parse(JSON.stringify(received.at(-1))), {
    id: 'cmd-6',
    type: 'stop-bot',
    botId: 'bot-1',
    expiresAt: bounded.expiresAt,
    expected: { status: 'running', updatedAt: 1 },
    stopTargetKey: '0123456789abcdef',
  })
  assert.equal(JSON.stringify(received).includes('session-secret'), false)
  assert.equal(JSON.stringify(received).includes('secret content'), false)

  ipcRenderer.emit('wemux:overlay-command', bounded)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(received.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    channel: 'wemux:overlay-command-result',
    payload: { id: 'cmd-6', ok: false, error: 'duplicate_command' },
  })

  ipcRenderer.emit('wemux:overlay-command', stopCommand('cmd-1'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(received.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    channel: 'wemux:overlay-command-result',
    payload: { id: 'cmd-1', ok: false, error: 'duplicate_command' },
  })

  unsubscribe()
  ipcRenderer.emit('wemux:overlay-command', stopCommand('cmd-5', { botId: 'bot-2' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(received.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    channel: 'wemux:overlay-command-result',
    payload: { id: 'cmd-5', ok: false, error: 'no_listener' },
  })
})

test('overlay command listener failures resolve as ok false and never expose approval commands', async () => {
  const { exposed, sent, ipcRenderer } = loadPreload()
  const bridge = exposed[0].api.overlay
  bridge.onCommand(async () => {
    throw new Error('boom')
  })
  ipcRenderer.emit('wemux:overlay-command', { id: 'cmd-err', type: 'stop-bot', botId: 'bot-1' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    channel: 'wemux:overlay-command-result',
    payload: { id: 'cmd-err', ok: false },
  })
  for (const type of ['approve', 'reject', 'respond', 'permission', 'unknown']) {
    const before = sent.length
    ipcRenderer.emit('wemux:overlay-command', { id: `bad-${type}`, type, botId: 'bot-1' })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(sent.length, before)
  }
})
