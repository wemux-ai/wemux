import assert from 'node:assert/strict'
import test from 'node:test'
import { DynamicIslandController } from './dynamic-island.mjs'
import { createOverlayPreferenceStore } from './overlay-preferences.mjs'
import { FakeBrowserWindow, connectOverlayBridge, createFakeElectron, flush } from './fake-electron.mjs'
import { FakeEvent, createFakeDocument } from './test-dom.mjs'
import islandApp from './renderer/island-app.js'

const NOW = 1_800_000_000_000
const primary = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  scaleFactor: 2,
  internal: true,
}

const snapshot = (overrides = {}) => ({
  locale: 'zh',
  bots: [
    { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true, stopVersion: 1 },
    { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW - 2000, canStop: true, stopVersion: 2 },
    { id: 'bot-3', name: 'Gamma', status: 'complete', updatedAt: NOW - 3000, canStop: true, stopVersion: 3 },
  ],
  ...overrides,
})

const createInteraction = async ({ host = {}, initialSnapshot = snapshot(), expanded = false } = {}) => {
  const electron = createFakeElectron({ displays: [primary], primaryId: 1 })
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new DynamicIslandController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/island.html'),
    getDisplays: () => electron.screen.getAllDisplays(),
    getPrimaryDisplay: () => electron.screen.getPrimaryDisplay(),
    getMainWindow: () => null,
    getFocusedWindow: () => null,
    host,
    store,
    logger: { warn() {} },
    now: () => NOW,
  })
  controller.enable()
  await flush()
  const win = controller.getWindow()
  const bridge = connectOverlayBridge(controller, win)
  const doc = createFakeDocument()
  const root = doc.createElement('div')
  root.setAttribute('id', 'island-root')
  root.setAttribute('class', 'island-root')
  doc.body.appendChild(root)
  const app = islandApp.mountIsland({ document: doc, bridge })
  controller.setSnapshot(initialSnapshot)
  await flush()
  if (expanded) {
    await controller.handleAction(controller.getRendererId(), { type: 'set-expanded', expanded: true })
    await flush()
  }
  return { controller, win, doc, root, app, bridge, store }
}

const click = (root, selector) => {
  const element = root.querySelector(selector)
  assert.ok(element, `missing ${selector}`)
  element.click()
  return element
}

test('collapsed pill summarizes the highest-priority status and expands into a bot panel', async () => {
  const { root, doc } = await createInteraction()
  const pill = root.querySelector('.island-pill')
  assert.ok(pill)
  assert.equal(pill.getAttribute('aria-expanded'), 'false')
  assert.equal(root.querySelector('.island-summary').textContent, '等待批准 · 1')
  assert.equal(root.querySelector('.island-count').textContent, '3')
  assert.equal(root.querySelector('.island-panel'), null)

  pill.click()
  await flush()
  assert.equal(root.getAttribute('data-mode'), 'expanded')
  assert.ok(root.querySelector('.island-panel'))
  assert.equal(root.querySelector('.island-title').textContent, 'Wemux 状态')
  assert.equal(root.querySelectorAll('.island-bot-row').length, 3)
  assert.deepEqual(root.querySelectorAll('.island-bot-name').map((node) => node.textContent), ['Beta', 'Alpha', 'Gamma'])
  assert.deepEqual(root.querySelectorAll('.island-bot-status').map((node) => node.textContent), ['等待批准', '运行中', '已完成'])
  assert.equal(root.querySelectorAll('[data-action="stop-bot"]').length, 2)
  assert.equal(root.querySelectorAll('[data-action="approve"], [data-action="reject"], [data-action="respond"]').length, 0)
  assert.equal(doc.activeElement.getAttribute('data-action'), 'open-chat')
  assert.equal(doc.activeElement.getAttribute('data-bot-id'), 'bot-2')
  assert.equal(doc.documentElement.getAttribute('lang'), 'zh-CN')
})

test('stop button delegates the rendered stopVersion to the trusted host, shows pending state, and disappears after completion', async () => {
  let resolveStop
  const calls = []
  const versions = []
  const host = {
    stopBot: (botId, _clickedState, stopVersion) => {
      calls.push(botId)
      versions.push(stopVersion)
      return new Promise((resolve) => { resolveStop = resolve })
    },
  }
  const { root, controller } = await createInteraction({ host, expanded: true })
  const stopButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-1"]')
  assert.ok(stopButton)
  assert.equal(stopButton.disabled, false)
  assert.equal(stopButton.getAttribute('data-stop-version'), '1')
  stopButton.click()
  await flush()
  assert.deepEqual(calls, ['bot-1'])
  assert.deepEqual(versions, [1])
  const pendingButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-1"]')
  assert.equal(pendingButton.disabled, true)
  assert.equal(pendingButton.textContent, '停止中…')
  resolveStop({ ok: true })
  await flush()
  assert.equal(root.querySelector('[data-action="stop-bot"][data-bot-id="bot-1"]').disabled, false)

  controller.setSnapshot(snapshot({
    bots: [
      { id: 'bot-1', name: 'Alpha', status: 'complete', updatedAt: NOW, canStop: false },
      { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW, canStop: true, stopVersion: 2 },
    ],
  }))
  await flush()
  assert.equal(root.querySelector('[data-action="stop-bot"][data-bot-id="bot-1"]'), null)
  assert.equal(root.querySelector('.island-bot-row[data-bot-id="bot-1"]').querySelector('.island-bot-status').textContent, '已完成')
})

test('renderer stop action carries botId, the rendered stopVersion, and a fresh actionId per click', async () => {
  const { controller, root, bridge } = await createInteraction({ expanded: true })
  const captured = []
  bridge.sendAction = (action) => {
    captured.push(JSON.parse(JSON.stringify(action)))
    return true
  }
  const stopButton = root.querySelector('[data-action="stop-bot"][data-bot-id="bot-1"]')
  assert.ok(stopButton)
  stopButton.click()
  stopButton.click()
  assert.equal(captured.length, 2)
  for (const action of captured) {
    assert.deepEqual(Object.keys(action).sort(), ['actionId', 'botId', 'stopVersion', 'type'])
    assert.equal(action.type, 'stop-bot')
    assert.equal(action.botId, 'bot-1')
    assert.equal(action.stopVersion, 1)
    assert.match(action.actionId, /^stop-[a-z0-9]+-\d+$/)
  }
  assert.notEqual(captured[0].actionId, captured[1].actionId)
  assert.equal(JSON.stringify(captured).includes('stopTargetKey'), false)
  assert.equal(JSON.stringify(captured).includes('session'), false)
  assert.ok(controller)
})

test('renderer omits stop controls when a Bot has no valid display stopVersion', async () => {
  const { root } = await createInteraction({
    initialSnapshot: snapshot({
      bots: [{ id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true }],
    }),
    expanded: true,
  })
  assert.equal(root.querySelectorAll('[data-action="stop-bot"]').length, 0)
})

test('stop failure shows a fixed notice and never leaks raw host errors', async () => {
  const host = { stopBot: async () => ({ ok: false, error: 'token=secret' }) }
  const { root, win } = await createInteraction({ host, expanded: true })
  click(root, '[data-action="stop-bot"][data-bot-id="bot-1"]')
  await flush()
  const notice = root.querySelector('.island-notice')
  assert.ok(notice)
  assert.equal(notice.textContent, '停止失败，请到主聊天重试')
  assert.equal(JSON.stringify(win.webContents.sent).includes('token=secret'), false)
})

test('open button opens the Bot in main chat and collapses the island', async () => {
  const opened = []
  const host = { openMainChat: async (botId) => { opened.push(botId); return { ok: true } } }
  const { root, controller } = await createInteraction({ host, expanded: true })
  click(root, '[data-action="open-chat"][data-bot-id="bot-2"]')
  await flush()
  assert.deepEqual(opened, ['bot-2'])
  assert.equal(controller.getMode(), 'collapsed')
  assert.ok(root.querySelector('.island-pill'))
  assert.equal(root.querySelector('.island-panel'), null)
})

test('keyboard navigation moves between Bot rows, traps Tab, and Escape collapses', async () => {
  const { root, doc, controller } = await createInteraction({ expanded: true })
  const active = () => doc.activeElement
  assert.equal(active().getAttribute('data-bot-id'), 'bot-2')
  assert.equal(active().getAttribute('data-action'), 'open-chat')

  let event = new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true })
  active().dispatchEvent(event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(active().getAttribute('data-bot-id'), 'bot-1')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-3')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-2')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'End', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-3')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'Home', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-2')

  const focusables = root.querySelectorAll('button')
  focusables.at(-1).focus()
  event = new FakeEvent('keydown', { key: 'Tab', bubbles: true })
  active().dispatchEvent(event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(active(), focusables[0])
  event = new FakeEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })
  active().dispatchEvent(event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(active(), focusables.at(-1))

  event = new FakeEvent('keydown', { key: 'Escape', bubbles: true })
  active().dispatchEvent(event)
  await flush()
  assert.equal(event.defaultPrevented, true)
  assert.equal(controller.getMode(), 'collapsed')
  assert.ok(root.querySelector('.island-pill'))
})

test('pointer movement toggles click-through only over interactive hit regions', async () => {
  const { root, win } = await createInteraction()
  const pill = root.querySelector('.island-pill')
  pill.dispatchEvent(new FakeEvent('pointermove', { bubbles: true }))
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('pointerleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, true)
  pill.dispatchEvent(new FakeEvent('mousemove', { bubbles: true }))
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('mouseleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, true)

  pill.click()
  await flush()
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('pointerleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.focusable, true)
})

test('close button dismisses the overlay and persists disabled', async () => {
  const { root, controller, store } = await createInteraction({ expanded: true })
  click(root, '[data-action="dismiss"]')
  await flush()
  assert.equal(controller.isEnabled(), false)
  assert.equal(store.get().island.enabled, false)
  assert.equal(controller.getWindow(), null)
})

test('renderer shows English labels, empty state, overflow hint, and escapes bot names as text', async () => {
  const english = await createInteraction({
    initialSnapshot: snapshot({ locale: 'en' }),
  })
  assert.equal(english.root.querySelector('.island-summary').textContent, 'Needs approval · 1')
  english.root.querySelector('.island-pill').click()
  await flush()
  assert.equal(english.root.querySelector('.island-title').textContent, 'Wemux status')
  assert.deepEqual(english.root.querySelectorAll('.island-bot-status').map((node) => node.textContent), ['Needs approval', 'Running', 'Completed'])
  assert.equal(english.root.querySelector('[data-action="open-chat"]').textContent, 'Open')
  assert.equal(english.root.querySelector('[data-action="stop-bot"]').textContent, 'Stop')
  assert.equal(english.doc.documentElement.getAttribute('lang'), 'en')

  const empty = await createInteraction({ initialSnapshot: { locale: 'zh', bots: [] }, expanded: true })
  assert.equal(empty.root.querySelector('.island-empty').textContent, '暂无进行中的 Bot')
  assert.equal(empty.root.querySelectorAll('.island-bot-row').length, 0)

  const many = await createInteraction({
    initialSnapshot: snapshot({
      bots: Array.from({ length: 8 }, (_, index) => ({
        id: `bot-${index}`,
        name: `Bot ${index}`,
        status: 'running',
        updatedAt: NOW - index,
        canStop: true,
        stopVersion: index + 1,
      })),
    }),
    expanded: true,
  })
  assert.equal(many.root.querySelectorAll('.island-bot-row').length, 6)
  assert.equal(many.root.querySelector('.island-more').textContent, '另有 2 个，请在主聊天查看')

  const xss = await createInteraction({
    initialSnapshot: snapshot({
      bots: [{ id: 'bot-x', name: '<img src=x onerror=alert(1)>', status: 'running', updatedAt: NOW, canStop: true, stopVersion: 1 }],
    }),
    expanded: true,
  })
  assert.equal(xss.root.querySelectorAll('img').length, 0)
  assert.equal(xss.root.querySelector('.island-bot-name').textContent, '<img src=x onerror=alert(1)>')
})

test('destroy removes listeners and clears the island root', async () => {
  const { root, app, controller } = await createInteraction()
  app.destroy()
  assert.equal(root.children.length, 0)
  assert.equal(controller.getMode(), 'collapsed')
})
