import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildDevElectronInfoPlist,
  prepareNamedDevElectronApp,
  resolveMacElectronAppBundle,
} from './dev-electron-app.mjs'

const samplePlist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>Electron</string>
</dict>
</plist>
`

test('buildDevElectronInfoPlist renames the dev bundle to Wemux without changing the executable', () => {
  const next = buildDevElectronInfoPlist(samplePlist)
  assert.match(next, /<key>CFBundleDisplayName<\/key>\s*<string>Wemux<\/string>/)
  assert.match(next, /<key>CFBundleName<\/key>\s*<string>Wemux<\/string>/)
  assert.match(next, /<key>CFBundleIdentifier<\/key>\s*<string>com\.wemux\.desktop\.dev<\/string>/)
  assert.match(next, /<key>CFBundleExecutable<\/key>\s*<string>Electron<\/string>/)
})

test('resolveMacElectronAppBundle handles Electron executable paths', () => {
  assert.deepEqual(
    resolveMacElectronAppBundle('/Applications/Electron.app/Contents/MacOS/Electron'),
    { appBundlePath: '/Applications/Electron.app', executableName: 'Electron' },
  )
  assert.equal(resolveMacElectronAppBundle('/usr/local/bin/electron'), null)
})

test('prepareNamedDevElectronApp creates a cached Wemux bundle and reuses it', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-dev-electron-app-'))
  try {
    const sourceApp = path.join(tempRoot, 'Electron.app')
    const sourceContents = path.join(sourceApp, 'Contents')
    const sourceMacOs = path.join(sourceContents, 'MacOS')
    mkdirSync(sourceMacOs, { recursive: true })
    writeFileSync(path.join(sourceContents, 'Info.plist'), samplePlist)
    writeFileSync(path.join(sourceMacOs, 'Electron'), '')
    const desktopRoot = path.join(tempRoot, 'desktop')
    const cacheRoot = path.join(desktopRoot, 'cache')

    const first = prepareNamedDevElectronApp({
      electronPath: path.join(sourceMacOs, 'Electron'),
      desktopRoot,
      platform: 'darwin',
      cacheRoot,
    })
    assert.equal(first.appBundlePath, path.join(cacheRoot, 'Wemux.app'))
    assert.equal(first.executablePath, path.join(cacheRoot, 'Wemux.app', 'Contents', 'MacOS', 'Electron'))
    const plist = readFileSync(path.join(first.appBundlePath, 'Contents', 'Info.plist'), 'utf8')
    assert.match(plist, /<string>Wemux<\/string>/)

    const second = prepareNamedDevElectronApp({
      electronPath: path.join(sourceMacOs, 'Electron'),
      desktopRoot,
      platform: 'darwin',
      cacheRoot,
    })
    assert.equal(second.executablePath, first.executablePath)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('prepareNamedDevElectronApp leaves non-macOS launches untouched', () => {
  const result = prepareNamedDevElectronApp({
    electronPath: '/repo/electron',
    desktopRoot: '/repo/desktop',
    platform: 'linux',
  })
  assert.equal(result.executablePath, '/repo/electron')
  assert.equal(result.appBundlePath, null)
})
