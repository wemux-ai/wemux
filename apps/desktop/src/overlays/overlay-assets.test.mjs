import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { OVERLAY_CHANNELS } from './overlay-contract.mjs'

const directory = path.dirname(fileURLToPath(import.meta.url))
const read = (relativePath) => readFileSync(path.join(directory, relativePath), 'utf8')

test('overlay HTML pages use a strict offline CSP and only local classic scripts', () => {
  for (const page of ['renderer/island.html', 'renderer/dock.html']) {
    const html = read(page)
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'none'",
      "connect-src 'none'",
      "font-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ]) {
      assert.ok(html.includes(directive), `${page} missing CSP ${directive}`)
    }
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(html), false, `${page} has inline script`)
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${page} has inline event handler`)
    assert.equal(/https?:\/\//i.test(html), false, `${page} references a remote URL`)
    assert.equal(html.includes('type="module"'), false, `${page} should use classic scripts for file:// safety`)
    const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(scripts, ['./overlay-view-model.js', './overlay-dom.js', page.includes('island') ? './island-app.js' : './dock-app.js', page.includes('island') ? './island-boot.js' : './dock-boot.js'])
    const styles = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((match) => match[1])
    assert.deepEqual(styles, ['./overlay.css', page.includes('island') ? './island.css' : './dock.css'])
  }
})

test('renderer scripts never use HTML injection, network APIs, or dynamic code execution', () => {
  for (const file of [
    'renderer/overlay-view-model.js',
    'renderer/overlay-dom.js',
    'renderer/island-app.js',
    'renderer/island-boot.js',
    'renderer/dock-app.js',
    'renderer/dock-boot.js',
  ]) {
    const source = read(file)
    for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'https://', 'http://']) {
      assert.equal(source.includes(forbidden), false, `${file} contains ${forbidden}`)
    }
  }
})

test('island renderer has no approval controls and dock renderer has no stop or approval controls', () => {
  const island = read('renderer/island-app.js')
  for (const forbidden of ["'approve'", "'reject'", "'respond'", 'data-action="approve"', 'data-action="reject"']) {
    assert.equal(island.includes(forbidden), false, `island contains ${forbidden}`)
  }
  const dock = read('renderer/dock-app.js')
  for (const forbidden of ["'stop-bot'", "'approve'", "'reject'", "'respond'", 'data-action="stop-bot"']) {
    assert.equal(dock.includes(forbidden), false, `dock contains ${forbidden}`)
  }
  for (const page of ['renderer/island.html', 'renderer/dock.html']) {
    const html = read(page)
    assert.equal(/approve|reject|respond/i.test(html), false, `${page} mentions approval controls`)
  }
})

test('CSS base sizes stay aligned with geometry constants', () => {
  const island = read('renderer/island.css')
  for (const pattern of [
    /\.island-header\s*\{[^}]*height:\s*46px/,
    /\.island-chips\s*\{[^}]*height:\s*30px/,
    /\.island-footer\s*\{[^}]*height:\s*32px/,
    /\.island-bot-row\s*\{[^}]*height:\s*50px/,
    /\.island-more\s*\{[^}]*height:\s*24px/,
    /\.island-empty\s*\{[^}]*height:\s*64px/,
  ]) {
    assert.match(island, pattern)
  }
  const dock = read('renderer/dock.css')
  for (const pattern of [
    /\.dock-header\s*\{[^}]*height:\s*48px/,
    /\.dock-footer\s*\{[^}]*height:\s*32px/,
    /\.dock-bot\s*\{[^}]*height:\s*48px/,
    /\.dock-more\s*\{[^}]*height:\s*24px/,
    /\.dock-empty\s*\{[^}]*height:\s*64px/,
  ]) {
    assert.match(dock, pattern)
  }
})

test('preload channel names match the shared contract', () => {
  const preload = read('overlay-preload.cjs')
  for (const channel of Object.values(OVERLAY_CHANNELS)) {
    assert.ok(preload.includes(`'${channel}'`), `preload missing ${channel}`)
  }
  assert.equal(preload.includes('ipcRenderer.invoke'), false)
  assert.equal(preload.includes('nodeIntegration'), false)
})
