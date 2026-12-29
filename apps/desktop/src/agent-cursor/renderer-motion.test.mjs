import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const motion = require('./renderer/cursor-motion.js')

test('glides short distances frame-rate independently and snaps exactly on arrival', () => {
  const target = { x: 40, y: 20 }
  const sixty = motion.advanceCursor({ x: 0, y: 0 }, target, 16.7)
  assert.ok(sixty.x > 0 && sixty.x < target.x)
  assert.ok(sixty.y > 0 && sixty.y < target.y)
  let oneStep = { x: 0, y: 0 }
  for (let index = 0; index < 16; index += 1) oneStep = motion.advanceCursor(oneStep, target, 16.7)
  assert.equal(oneStep.x, target.x)
  assert.equal(oneStep.y, target.y)

  // One clamped 48ms step equals three unclamped 16ms steps (within float tolerance).
  const bigStep = motion.advanceCursor({ x: 0, y: 0 }, target, 500)
  let smallSteps = { x: 0, y: 0 }
  for (let index = 0; index < 3; index += 1) smallSteps = motion.advanceCursor(smallSteps, target, 16)
  assert.ok(Math.abs(bigStep.x - smallSteps.x) < 0.25)
  assert.ok(Math.abs(bigStep.y - smallSteps.y) < 0.25)
})

test('softening never implies distant travel: far jumps and first placement snap to target', () => {
  const target = { x: 900, y: 500 }
  assert.deepEqual(motion.advanceCursor({ x: 0, y: 0 }, target, 16), target)
  assert.deepEqual(motion.advanceCursor(null, target, 16), target)
  assert.deepEqual(motion.advanceCursor({ x: 10, y: 10 }, target, 0), { x: 10, y: 10 })
  const atTarget = motion.advanceCursor({ x: 10, y: 20 }, { x: 10.1, y: 20 }, 16)
  assert.deepEqual(atTarget, { x: 10.1, y: 20 })
})

test('label flips near right and bottom edges for any label length', () => {
  assert.deepEqual(motion.flipLabelForPoint({ x: 100, y: 100 }, { width: 800, height: 600 }, 'Wemux'), { flipX: false, flipY: false })
  assert.deepEqual(motion.flipLabelForPoint({ x: 760, y: 570 }, { width: 800, height: 600 }, 'Wemux'), { flipX: true, flipY: true })
  assert.equal(motion.flipLabelForPoint({ x: 740, y: 100 }, { width: 800, height: 600 }, '很长的助理名称').flipX, true)
})

test('renderer and preload keep the overlay surface isolated, receive-only and non-persistent', async () => {
  const preload = await readFile(path.join(here, 'preload.cjs'), 'utf8')
  const renderer = await readFile(path.join(here, 'renderer', 'cursor-renderer.js'), 'utf8')
  const html = await readFile(path.join(here, 'renderer', 'index.html'), 'utf8')
  const controller = await readFile(path.join(here, 'controller.mjs'), 'utf8')
  const windowSource = await readFile(path.join(here, 'window.mjs'), 'utf8')

  assert.match(preload, /contextBridge\.exposeInMainWorld\('wemuxCursor'/)
  assert.match(preload, /ipcRenderer\.on\(FRAME_CHANNEL/)
  assert.doesNotMatch(preload, /ipcRenderer\.(send|invoke|sendSync)|require\(['"](node:)?(fs|child_process|net)['"]\)/)
  assert.match(html, /default-src 'none'/)
  assert.match(html, /script-src 'self'/)
  assert.match(html, /connect-src 'none'/)
  assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>/)
  for (const source of [renderer, preload, controller, windowSource]) {
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|sendInputEvent|executeJavaScript|osascript|robotjs|CGEventPost/)
  }
  assert.doesNotMatch(renderer, /\b(fetch|WebSocket|XMLHttpRequest|EventSource)\b/)
  assert.match(windowSource, /sandbox: true/)
  assert.match(windowSource, /contextIsolation: true/)
  assert.match(windowSource, /nodeIntegration: false/)
  assert.match(windowSource, /webSecurity: true/)
  assert.match(windowSource, /transparent: true/)
  assert.match(windowSource, /focusable: false/)
  assert.match(windowSource, /setIgnoreMouseEvents\(true\)/)
  assert.match(windowSource, /show: false/)
  assert.doesNotMatch(windowSource, /\.show\(\)/)
  assert.match(controller, /showInactive\(\)/)
  assert.doesNotMatch(controller, /\.show\(\)/)
})
