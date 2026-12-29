import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(here, '..', '..')
const mainPath = path.join(desktopRoot, 'src', 'main.mjs')

test('main.mjs wires overlays once with the trusted host adapter and tray toggles', async () => {
  const source = await readFile(mainPath, 'utf8')
  assert.match(source, /import \{ createDesktopOverlays \} from '\.\/overlays\/desktop-overlays\.mjs'/)
  assert.match(source, /import \{ createDesktopOverlayHost \} from '\.\/overlays\/desktop-overlay-host\.mjs'/)
  assert.match(source, /let desktopOverlays = null/)
  assert.match(source, /let desktopOverlayHost = null/)
  assert.equal((source.match(/createDesktopOverlays\(/g) || []).length, 1)
  assert.equal((source.match(/createDesktopOverlayHost\(/g) || []).length, 1)
  assert.match(source, /host: desktopOverlayHost\.host/)
  assert.match(source, /authorizeSender: \(event\) => authorizeDesktopIpcEvent\(event, 'overlay_bridge'\)\.allowed/)
  assert.match(source, /isLocalFrontend: \(\) => windowMode === 'local'/)
  assert.match(source, /label: '顶部灵动岛'[\s\S]*?checked: desktopOverlays\?\.island\?\.isEnabled\?\.\(\) === true[\s\S]*?desktopOverlays\?\.toggleIsland\(\)/)
  assert.match(source, /label: '左侧 Bot 停靠'[\s\S]*?checked: desktopOverlays\?\.dock\?\.isEnabled\?\.\(\) === true[\s\S]*?desktopOverlays\?\.toggleDock\(\)/)
  assert.match(source, /desktopOverlays\?\.refreshMainWindow\(\)/)
  assert.ok((source.match(/desktopOverlays\?\.dispose\(\)/g) || []).length >= 2, 'dispose on final quit and repeat before-quit')
  assert.ok((source.match(/desktopOverlayHost\?\.dispose\(\)/g) || []).length >= 2, 'dispose host on final quit and repeat before-quit')
  assert.doesNotMatch(source, /overlay.*approve|approve.*overlay/i)
  assert.doesNotMatch(source, /overlay.*reject|reject.*overlay/i)
})

test('packaged Electron builds include overlay modules, renderer assets, and main imports', async () => {
  const builder = await readFile(path.join(desktopRoot, 'electron-builder.config.cjs'), 'utf8')
  const filesBlock = builder.match(/files:\s*\[([\s\S]*?)\],/)?.[1] ?? ''
  for (const required of [
    'src/main.mjs',
    'src/overlays/**',
    'src/desktop-web-target.mjs',
    'src/desktop-updater.mjs',
    'src/desktop-app-behavior.mjs',
    'src/desktop-quit-guard.mjs',
    'src/local-node-control.mjs',
    'src/local-worker.mjs',
    'src/computer-host.mjs',
    'src/preload.cjs',
    'package.json',
  ]) {
    assert.ok(filesBlock.includes(`'${required}'`), `electron-builder files whitelist missing ${required}`)
  }
})
