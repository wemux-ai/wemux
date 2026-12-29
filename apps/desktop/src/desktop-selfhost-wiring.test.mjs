import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAppProtocolResponse } from './app-protocol.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relativePath) => readFileSync(path.join(here, relativePath), 'utf8')

test('createAppProtocolResponse serves HEAD without a body and 404s when the SPA shell is missing', async () => {
  const webRoot = mkdtempSync(path.join(tmpdir(), 'wemux-app-protocol-head-'))
  mkdirSync(path.join(webRoot, 'assets'))
  writeFileSync(path.join(webRoot, 'index.html'), '<main>Wemux</main>', 'utf8')
  writeFileSync(path.join(webRoot, 'assets', 'app.js'), 'globalThis.wemux = true', 'utf8')

  const head = createAppProtocolResponse(webRoot, new Request('wemux-app://local/assets/app.js', { method: 'HEAD' }))
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal(await head.text(), '')

  const emptyRoot = mkdtempSync(path.join(tmpdir(), 'wemux-app-protocol-missing-'))
  assert.equal(createAppProtocolResponse(emptyRoot, new Request('wemux-app://local/chat')).status, 404)
})

test('main.mjs serves packaged assets through the filesystem protocol and reconnects a persisted self-host origin', () => {
  const source = read('main.mjs')
  assert.match(source, /import \{ createAppProtocolResponse \} from '\.\/app-protocol\.mjs'/)
  assert.match(source, /protocol\.handle\(DESKTOP_SCHEME, \(request\) => createAppProtocolResponse\(webRoot, request\)\)/)
  assert.doesNotMatch(source, /electronNet\.fetch\(pathToFileURL/)
  assert.match(source, /case 'desktop_server_url':/)
  assert.match(source, /case 'desktop_server_connect':/)
  assert.match(source, /readPersistedDesktopServerUrl\(desktopServerConnectionPath\(\)\)/)
  assert.match(source, /persistDesktopServerUrl\(desktopServerConnectionPath\(\), normalizedServerUrl\)/)
  assert.match(source, /buildDesktopServerPageUrl\(activeDesktopServerUrl, '\/login'\)/)
})

test('packaged Electron builds include protocol and self-host modules without dropping overlay assets', () => {
  const builder = read('../electron-builder.config.cjs')
  const filesBlock = builder.match(/files:\s*\[([\s\S]*?)\],/)?.[1] ?? ''
  for (const entry of [
    'src/app-protocol.mjs',
    'src/desktop-server-url.mjs',
    'src/agent-cursor/**',
    'src/overlays/**',
  ]) {
    assert.match(filesBlock, new RegExp(`['"]${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`), `missing ${entry}`)
  }
})
