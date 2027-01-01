import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildComputerHostControlIndicatorHtml,
  buildComputerHostControlIndicatorModel,
  createComputerHostControlIndicator,
  resolveComputerHostIndicatorBounds,
} from './computer-host-control-indicator.mjs'

test('control indicator model shows holder and emergency shortcut only while controlled', () => {
  assert.equal(buildComputerHostControlIndicatorModel({ active: false }), null)
  const model = buildComputerHostControlIndicatorModel({
    active: true,
    control: { holderName: 'MacBook <script>' },
    holderActorType: 'human',
  }, '⌘⌥⇧Esc')
  assert.equal(model?.holderLabel, 'MacBook <script>')
  assert.match(model?.body ?? '', /⌘⌥⇧Esc/)
  const html = buildComputerHostControlIndicatorHtml(model)
  assert.match(html, /MacBook &lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /Content-Security-Policy/)

  const bot = buildComputerHostControlIndicatorModel({
    active: true,
    holderActorType: 'bot',
  })
  assert.equal(bot?.title, 'BOT 正在操作这台电脑')
  assert.equal(bot?.holderLabel, 'BOT')

  const longHolder = buildComputerHostControlIndicatorModel({
    active: true,
    holderActorType: 'human',
    holderName: 'A'.repeat(80),
  }, '⌘⌥⇧Esc')
  assert.equal(longHolder?.holderLabel.length, 24)
})

test('control indicator bounds stay inside the work area', () => {
  assert.deepEqual(resolveComputerHostIndicatorBounds({ x: 0, y: 0, width: 1440, height: 900 }), {
    x: 1104,
    y: 16,
    width: 320,
    height: 120,
  })
  assert.deepEqual(resolveComputerHostIndicatorBounds({ x: -1280, y: 24, width: 1280, height: 800 }), {
    x: -336,
    y: 40,
    width: 320,
    height: 120,
  })
})

test('control indicator window shows inactive, hides when control ends, and disposes', () => {
  class FakeBrowserWindow {
    static instances = []
    constructor(options) {
      this.options = options
      this.loaded = []
      this.destroyed = false
      this.visible = false
      this.alwaysOnTop = []
      this.workspaces = []
      FakeBrowserWindow.instances.push(this)
    }
    isDestroyed() { return this.destroyed }
    loadURL(url) { this.loaded.push(url); return Promise.resolve() }
    showInactive() { this.visible = true }
    hide() { this.visible = false }
    destroy() { this.destroyed = true; this.visible = false }
    setAlwaysOnTop(value, level) { this.alwaysOnTop.push([value, level]) }
    setIgnoreMouseEvents(value) { this.ignoreMouse = value }
    setVisibleOnAllWorkspaces(value, options) { this.workspaces.push([value, options]) }
  }
  const indicator = createComputerHostControlIndicator({
    BrowserWindow: FakeBrowserWindow,
    app: {},
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) },
  })
  indicator.update({ active: false })
  assert.equal(FakeBrowserWindow.instances.length, 0)

  indicator.update({ active: true, control: { holderName: 'MacBook' }, holderActorType: 'human' }, '⌘⌥⇧Esc')
  const win = FakeBrowserWindow.instances[0]
  assert.ok(win)
  assert.equal(win.options.focusable, false)
  assert.equal(win.options.alwaysOnTop, true)
  assert.equal(win.options.webPreferences.sandbox, true)
  assert.equal(win.visible, true)
  assert.equal(indicator.isVisible(), true)
  assert.match(decodeURIComponent(win.loaded[0].split(',')[1]), /MacBook/)
  assert.equal(win.alwaysOnTop[0][1], 'floating')

  indicator.update({ active: true, control: { holderName: 'MacBook' }, holderActorType: 'human' }, '⌘⌥⇧Esc')
  assert.equal(win.loaded.length, 1)

  indicator.update({ active: false })
  assert.equal(win.visible, false)
  assert.equal(indicator.isVisible(), false)

  indicator.dispose()
  assert.equal(win.destroyed, true)
})
