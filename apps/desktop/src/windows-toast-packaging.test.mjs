import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { WEMUX_WINDOWS_APP_USER_MODEL_ID } from './windows-app-identity.mjs'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const readRepoFile = (relativePath) => readFileSync(`${repoRoot}${relativePath}`, 'utf8')

const isPackagedMainImport = (packagedFiles, relativeImport) => {
  const packagedPath = `src/${relativeImport.slice(2)}`
  if (packagedFiles.has(packagedPath)) return true
  for (const entry of packagedFiles) {
    if (!entry.endsWith('/**')) continue
    const prefix = entry.slice(0, -2)
    if (packagedPath.startsWith(prefix)) return true
  }
  return false
}

test('Windows toast AppUserModelID matches the electron-builder appId', () => {
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  const match = builderConfig.match(/appId:\s*['"]([^'"]+)['"]/)
  assert.ok(match, 'electron-builder config must declare appId')
  assert.equal(match[1], WEMUX_WINDOWS_APP_USER_MODEL_ID)
})

test('main process applies Windows toast attribution before Electron is ready', () => {
  const mainSource = readRepoFile('apps/desktop/src/main.mjs')
  assert.match(mainSource, /from '\.\/windows-app-identity\.mjs'/)
  const applyIndex = mainSource.search(/applyWindowsAppUserModelId\(\s*\{\s*app,?\s*\}\s*\)/)
  assert.notEqual(applyIndex, -1, 'main.mjs must apply the Windows AppUserModelID')
  const readyIndex = mainSource.indexOf('app.whenReady()')
  assert.notEqual(readyIndex, -1, 'main.mjs must still bootstrap Electron readiness')
  assert.ok(applyIndex < readyIndex, 'Windows AppUserModelID must be applied before Electron is ready')
})

test('electron-builder packages every local module imported by the desktop main process', () => {
  const mainSource = readRepoFile('apps/desktop/src/main.mjs')
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  const filesMatch = builderConfig.match(/files:\s*\[([\s\S]*?)\]/)
  assert.ok(filesMatch, 'electron-builder config must declare packaged files')
  const packagedFiles = new Set([...filesMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((match) => match[1]))
  const localImports = [...mainSource.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)].map((match) => match[1])
  assert.ok(localImports.length > 0, 'main.mjs must keep its local module imports')
  for (const relativeImport of localImports) {
    assert.ok(
      isPackagedMainImport(packagedFiles, relativeImport),
      `electron-builder files must include src/${relativeImport.slice(2)}`,
    )
  }
})
