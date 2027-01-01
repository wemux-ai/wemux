import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { WINDOWS_EXECUTABLE_NAME, LINUX_EXECUTABLE_NAME } = require('../dmg-layout.cjs')
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const readRepoFile = (relativePath) => readFileSync(`${repoRoot}${relativePath}`, 'utf8')

test('Windows packaging installs Wemux.exe under Programs\\Wemux and keeps updater identity', () => {
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  const installer = readRepoFile('apps/desktop/nsis/installer.nsh')

  assert.equal(WINDOWS_EXECUTABLE_NAME, 'Wemux')
  assert.equal(LINUX_EXECUTABLE_NAME, 'wemux-desktop')
  assert.match(builderConfig, /appId:\s*'com\.wemux\.app'/)
  assert.match(builderConfig, /productName:\s*'Wemux'/)
  assert.match(builderConfig, /executableName:\s*LINUX_EXECUTABLE_NAME/)
  assert.match(builderConfig, /win:\s*\{[\s\S]*executableName:\s*WINDOWS_EXECUTABLE_NAME/)
  assert.match(builderConfig, /artifactName:\s*'\$\{productName\}-\$\{version\}-\$\{arch\}-setup\.\$\{ext\}'/)
  assert.match(builderConfig, /include:\s*'nsis\/installer\.nsh'/)
  assert.match(builderConfig, /oneClick:\s*false/)
  assert.doesNotMatch(builderConfig, /guid:\s*['"]/)
  assert.match(installer, /\$INSTDIR\\Wemux\.exe/)
  assert.match(installer, /Programs\\wemux-desktop/)
})

test('NSIS customInit migrates 0.3.136 wemux-desktop install dirs without changing appId', () => {
  const installer = readRepoFile('apps/desktop/nsis/installer.nsh')
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')

  assert.match(installer, /!macro customInit/)
  assert.match(installer, /migrateLegacyWindowsInstallDir/)
  assert.match(installer, /\\wemux-desktop/)
  assert.match(installer, /\\Wemux/)
  assert.match(builderConfig, /appId:\s*'com\.wemux\.app'/)
  assert.doesNotMatch(builderConfig, /nsis:[\s\S]*guid:/)
})

test('NSIS customInstall registers wemux:// against Wemux.exe and cleans leftover 0.3.136 files', () => {
  const installer = readRepoFile('apps/desktop/nsis/installer.nsh')

  assert.match(installer, /!macro customInstall/)
  assert.match(installer, /WriteRegStr HKCU "Software\\Classes\\wemux" "" "URL:Wemux Protocol"/)
  assert.match(installer, /WriteRegStr HKCU "Software\\Classes\\wemux" "URL Protocol" ""/)
  assert.match(installer, /WriteRegStr HKCU "Software\\Classes\\wemux\\DefaultIcon" "" "\$INSTDIR\\Wemux\.exe,0"/)
  assert.match(installer, /WriteRegStr HKCU "Software\\Classes\\wemux\\shell\\open\\command" "" '"\$INSTDIR\\Wemux\.exe" "%1"'/)
  assert.match(installer, /cleanupLegacyWindowsInstall/)
  assert.match(installer, /wemux-desktop\.exe/)
  assert.match(installer, /\$R9 != \$INSTDIR/)
  assert.doesNotMatch(installer, /RMDir \/r \$APPDATA/)
  assert.doesNotMatch(installer, /RMDir \/r \$LOCALAPPDATA\\wemux/)
})

test('NSIS customUnInstall removes wemux:// only when it points at $INSTDIR and not during updates', () => {
  const installer = readRepoFile('apps/desktop/nsis/installer.nsh')
  assert.match(installer, /!macro customUnInstall/)
  assert.match(installer, /\$\{ifNot\} \$\{isUpdated\}/)
  assert.match(installer, /unregisterWemuxUrlProtocol/)
  assert.match(installer, /Software\\Classes\\wemux\\shell\\open\\command/)
  assert.match(installer, /DeleteRegKey HKCU "Software\\Classes\\wemux"/)
})

test('runtime protocol registration still uses the wemux scheme after the executable rename', () => {
  const mainSource = readRepoFile('apps/desktop/src/main.mjs')
  assert.match(mainSource, /const DEEP_LINK_SCHEME = 'wemux'/)
  assert.match(mainSource, /app\.setAsDefaultProtocolClient\(DEEP_LINK_SCHEME\)/)
})
