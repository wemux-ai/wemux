import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentDockController } from './agent-dock.mjs'
import { createOverlayPreferenceStore } from './overlay-preferences.mjs'
import { FakeBrowserWindow, connectOverlayBridge, createFakeElectron, flush } from './fake-electron.mjs'
import { FakeEvent, createFakeDocument } from './test-dom.mjs'
import dockApp from './renderer/dock-app.js'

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
    { id: 'bot-1', name: 'Alpha', status: 'running', updatedAt: NOW - 1000, canStop: true },
    { id: 'bot-2', name: 'Beta', status: 'waiting', updatedAt: NOW - 2000, canStop: true },
    { id: 'bot-3', name: 'Gamma', status: 'complete', updatedAt: NOW - 3000, canStop: true },
    { id: 'bot-4', name: 'Delta', status: 'idle', updatedAt: NOW - 4000, canStop: false },
  ],
  ...overrides,
})

const createInteraction = async ({ host = {}, initialSnapshot = snapshot(), expanded = false } = {}) => {
  const electron = createFakeElectron({ displays: [primary], primaryId: 1 })
  const store = createOverlayPreferenceStore({ initial: { island: {}, dock: {} } })
  const controller = new AgentDockController({
    createWindow: (bounds) => new FakeBrowserWindow({ ...bounds, show: false }),
    loadWindow: (win) => win.loadFile('/fake/dock.html'),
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
  root.setAttribute('id', 'dock-root')
  root.setAttribute('class', 'dock-root')
  doc.body.appendChild(root)
  const app = dockApp.mountDock({ document: doc, bridge })
  controller.setSnapshot(initialSnapshot)
  await flush()
  if (expanded) {
    await controller.handleAction(controller.getRendererId(), { type: 'set-expanded', expanded: true })
    await flush()
  }
  return { controller, win, doc, root, app, bridge, store }
}

test('collapsed rail expands into a Bot list ordered by status and includes idle Bots', async () => {
  const { root, doc } = await createInteraction()
  const rail = root.querySelector('.dock-rail')
  assert.ok(rail)
  assert.equal(rail.getAttribute('aria-expanded'), 'false')
  assert.equal(rail.getAttribute('data-tone'), 'waiting')
  assert.equal(root.querySelector('.dock-rail-label').textContent, 'BOTS')
  assert.equal(root.querySelector('.dock-rail-count').textContent, '3')
  assert.equal(root.querySelector('.dock-panel'), null)

  rail.click()
  await flush()
  assert.equal(root.getAttribute('data-mode'), 'expanded')
  assert.ok(root.querySelector('.dock-panel'))
  assert.equal(root.querySelector('.dock-title').textContent, 'Bots')
  assert.equal(root.querySelectorAll('.dock-bot').length, 4)
  assert.deepEqual(root.querySelectorAll('.dock-bot-name').map((node) => node.textContent), ['Beta', 'Alpha', 'Gamma', 'Delta'])
  assert.deepEqual(root.querySelectorAll('.dock-bot-status').map((node) => node.textContent), ['等待批准', '运行中', '已完成', '空闲'])
  assert.equal(root.querySelectorAll('[data-action="stop-bot"], [data-action="approve"], [data-action="reject"], [data-action="respond"]').length, 0)
  assert.equal(doc.activeElement.getAttribute('data-action'), 'open-chat')
  assert.equal(doc.activeElement.getAttribute('data-bot-id'), 'bot-2')
  assert.equal(doc.documentElement.getAttribute('lang'), 'zh-CN')
})

test('clicking a Bot opens the same main chat and collapses the dock', async () => {
  const opened = []
  const host = { openMainChat: async (botId) => { opened.push(botId); return { ok: true } } }
  const { root, controller } = await createInteraction({ host, expanded: true })
  const row = root.querySelector('[data-action="open-chat"][data-bot-id="bot-4"]')
  assert.ok(row)
  row.click()
  await flush()
  assert.deepEqual(opened, ['bot-4'])
  assert.equal(controller.getMode(), 'collapsed')
  assert.ok(root.querySelector('.dock-rail'))
  assert.equal(root.querySelector('.dock-panel'), null)
})

test('open failure shows a fixed notice without leaking host errors', async () => {
  const host = { openMainChat: async () => ({ ok: false, error: 'token=secret' }) }
  const { root, win } = await createInteraction({ host, expanded: true })
  root.querySelector('[data-action="open-chat"][data-bot-id="bot-1"]').click()
  await flush()
  const notice = root.querySelector('.dock-notice')
  assert.ok(notice)
  assert.equal(notice.textContent, '请先打开 Wemux 主窗口再试')
  assert.equal(JSON.stringify(win.webContents.sent).includes('token=secret'), false)
})

test('dock keyboard navigation moves between Bots, traps Tab, and Escape collapses', async () => {
  const { root, doc, controller } = await createInteraction({ expanded: true })
  const active = () => doc.activeElement
  assert.equal(active().getAttribute('data-bot-id'), 'bot-2')

  let event = new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true })
  active().dispatchEvent(event)
  assert.equal(event.defaultPrevented, true)
  assert.equal(active().getAttribute('data-bot-id'), 'bot-1')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-3')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-4')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-2')
  active().dispatchEvent(new FakeEvent('keydown', { key: 'End', bubbles: true }))
  assert.equal(active().getAttribute('data-bot-id'), 'bot-4')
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
  assert.ok(root.querySelector('.dock-rail'))
})

test('dock pointer movement toggles click-through only over the rail/panel hit region', async () => {
  const { root, win } = await createInteraction()
  const rail = root.querySelector('.dock-rail')
  rail.dispatchEvent(new FakeEvent('pointermove', { bubbles: true }))
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('pointerleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, true)
  rail.dispatchEvent(new FakeEvent('mousemove', { bubbles: true }))
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('mouseleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, true)

  rail.click()
  await flush()
  assert.equal(win.ignoreMouse, false)
  root.dispatchEvent(new FakeEvent('pointerleave', { bubbles: false }))
  assert.equal(win.ignoreMouse, false)
  assert.equal(win.focusable, true)
})

test('dock close button dismisses the overlay and persists disabled', async () => {
  const { root, controller, store } = await createInteraction({ expanded: true })
  root.querySelector('[data-action="dismiss"]').click()
  await flush()
  assert.equal(controller.isEnabled(), false)
  assert.equal(store.get().dock.enabled, false)
  assert.equal(controller.getWindow(), null)
})

test('dock renderer shows English labels, empty state, overflow hint, and escapes Bot names', async () => {
  const english = await createInteraction({ initialSnapshot: snapshot({ locale: 'en' }) })
  assert.equal(english.root.querySelector('.dock-rail-label').textContent, 'BOTS')
  english.root.querySelector('.dock-rail').click()
  await flush()
  assert.equal(english.root.querySelector('.dock-title').textContent, 'Bots')
  assert.deepEqual(english.root.querySelectorAll('.dock-bot-status').map((node) => node.textContent), ['Needs approval', 'Running', 'Completed', 'Idle'])
  assert.equal(english.doc.documentElement.getAttribute('lang'), 'en')

  const empty = await createInteraction({ initialSnapshot: { locale: 'zh', bots: [] }, expanded: true })
  assert.equal(empty.root.querySelector('.dock-empty').textContent, '暂无 Bot')
  assert.equal(empty.root.querySelectorAll('.dock-bot').length, 0)
  assert.equal(empty.root.querySelector('.dock-rail-count'), null)

  const many = await createInteraction({
    initialSnapshot: snapshot({
      bots: Array.from({ length: 11 }, (_, index) => ({
        id: `bot-${index}`,
        name: `Bot ${index}`,
        status: 'running',
        updatedAt: NOW - index,
        canStop: true,
      })),
    }),
    expanded: true,
  })
  assert.equal(many.root.querySelectorAll('.dock-bot').length, 8)
  assert.equal(many.root.querySelector('.dock-more').textContent, '另有 3 个，请在主聊天查看')

  const xss = await createInteraction({
    initialSnapshot: snapshot({
      bots: [{ id: 'bot-x', name: '<img src=x onerror=alert(1)>', status: 'running', updatedAt: NOW, canStop: true }],
    }),
    expanded: true,
  })
  assert.equal(xss.root.querySelectorAll('img').length, 0)
  assert.equal(xss.root.querySelector('.dock-bot-name').textContent, '<img src=x onerror=alert(1)>')
})

test('destroy removes listeners and clears the dock root', async () => {
  const { root, app } = await createInteraction()
  app.destroy()
  assert.equal(root.children.length, 0)
})
