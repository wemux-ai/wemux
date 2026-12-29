import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const preloadPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'overlay-preload.cjs')
const source = readFileSync(preloadPath, 'utf8')

const loadPreload = ({ isMainFrame = true } = {}) => {
  const listeners = new Map()
  const sent = []
  const exposed = []
  const ipcRenderer = {
    on(channel, listener) {
      if (!listeners.has(channel)) listeners.set(channel, [])
      listeners.get(channel).push(listener)
    },
    send(channel, payload) {
      sent.push({ channel, payload })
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
    process: { isMainFrame },
  }
  vm.runInNewContext(source, sandbox, { filename: 'overlay-preload.cjs' })
  return { exposed, sent, ipcRenderer }
}

test('preload exposes only the narrow frozen overlay bridge', () => {
  const { exposed } = loadPreload()
  assert.equal(exposed.length, 1)
  assert.equal(exposed[0].name, '__WEMUX_OVERLAY__')
  const bridge = exposed[0].api
  assert.equal(Object.isFrozen(bridge), true)
  assert.deepEqual(Object.keys(bridge).sort(), ['onLayout', 'onNotice', 'onState', 'ready', 'sendAction', 'setInteractive'])
  assert.equal('invoke' in bridge, false)
  assert.equal('ipcRenderer' in bridge, false)
  assert.equal(source.includes('ipcRenderer.invoke'), false)
})

test('preload buffers the latest state/layout/notice and supports unsubscribe', () => {
  const { exposed, ipcRenderer } = loadPreload()
  const bridge = exposed[0].api
  const state = { locale: 'zh', bots: [{ id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: 1, canStop: true }] }
  const layout = { mode: 'collapsed', pendingStopIds: [] }
  const notice = { code: 'stop_failed' }
  ipcRenderer.emit('wemux:overlay:state', state)
  ipcRenderer.emit('wemux:overlay:layout', layout)
  ipcRenderer.emit('wemux:overlay:notice', notice)
  ipcRenderer.emit('wemux:overlay:state', null)
  ipcRenderer.emit('wemux:overlay:layout', [])
  ipcRenderer.emit('wemux:overlay:notice', { code: 123 })

  const states = []
  const layouts = []
  const notices = []
  const offState = bridge.onState((payload) => states.push(payload))
  const offLayout = bridge.onLayout((payload) => layouts.push(payload))
  const offNotice = bridge.onNotice((payload) => notices.push(payload))
  assert.deepEqual(states, [state])
  assert.deepEqual(layouts, [layout])
  assert.deepEqual(notices, [notice])

  const nextState = { ...state, locale: 'en' }
  ipcRenderer.emit('wemux:overlay:state', nextState)
  assert.deepEqual(states, [state, nextState])
  offState()
  ipcRenderer.emit('wemux:overlay:state', state)
  assert.equal(states.length, 2)
  offLayout()
  offNotice()
  assert.equal(typeof bridge.onState(null), 'function')
})

test('preload action allowlist rejects approval and unknown actions while whitelisting stopVersion', () => {
  const { exposed, sent } = loadPreload()
  const bridge = exposed[0].api
  for (const action of [
    { type: 'open-chat', botId: 'bot-1', sessionId: 'secret' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7, actionId: 'stop-action-1', stopTargetKey: '0123456789abcdef', sessionId: 'secret', content: 'secret content' },
    { type: 'set-expanded', expanded: true, extra: true },
    { type: 'collapse', extra: true },
    { type: 'dismiss', extra: true },
  ]) {
    assert.equal(bridge.sendAction(action), true)
  }
  assert.equal(sent.length, 5)
  assert.deepEqual(sent.map((entry) => entry.channel), Array(5).fill('wemux:overlay:action'))
  assert.deepEqual(JSON.parse(JSON.stringify(sent.map((entry) => entry.payload))), [
    { type: 'open-chat', botId: 'bot-1' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7, actionId: 'stop-action-1' },
    { type: 'set-expanded', expanded: true },
    { type: 'collapse' },
    { type: 'dismiss' },
  ])
  for (const forbidden of [
    { type: 'approve', botId: 'bot-1' },
    { type: 'reject', botId: 'bot-1' },
    { type: 'respond', botId: 'bot-1', decision: 'approve' },
    { type: 'permission' },
    { type: 'unknown' },
    { type: 'stop-bot', botId: 'bot-1' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 0 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: '7' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 1.5 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7, actionId: 'short' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7, actionId: 'bad id' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 7, actionId: 12345678 },
    { type: 'open-chat', botId: '  ' },
    { type: 'set-expanded', expanded: 'yes' },
    null,
    [],
    'stop-bot',
  ]) {
    assert.equal(bridge.sendAction(forbidden), false)
  }
  assert.equal(sent.length, 5)
})

test('preload interactive and ready messages are narrow and boolean-normalized', () => {
  const { exposed, sent } = loadPreload()
  const bridge = exposed[0].api
  bridge.setInteractive(true)
  bridge.setInteractive('yes')
  bridge.setInteractive(false)
  bridge.ready()
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { channel: 'wemux:overlay:interactive', payload: { interactive: true } },
    { channel: 'wemux:overlay:interactive', payload: { interactive: false } },
    { channel: 'wemux:overlay:interactive', payload: { interactive: false } },
    { channel: 'wemux:overlay:ready' },
  ])
})

test('preload does not expose the bridge to subframes', () => {
  const { exposed } = loadPreload({ isMainFrame: false })
  assert.equal(exposed.length, 0)
})
