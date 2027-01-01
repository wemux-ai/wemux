import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStyledDmg, buildFinderLayoutScript } from '../scripts/create-styled-dmg.mjs'

const require = createRequire(import.meta.url)
const {
  DMG_CONTENTS,
  DMG_ICON_SIZE,
  DMG_WINDOW,
  LINUX_EXECUTABLE_NAME,
  MAC_APP_BUNDLE_NAME,
  MAC_APP_NAME,
  WINDOWS_EXECUTABLE_NAME,
} = require('../dmg-layout.cjs')
const {
  normalizePackedMacAppBundle,
  resolveMacAppPath,
} = require('../mac-packaging.cjs')

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const readRepoFile = (relativePath) => readFileSync(path.join(repoRoot, relativePath), 'utf8')

const readPngSize = (relativePath) => {
  const buffer = readFileSync(path.join(repoRoot, relativePath))
  assert.equal(buffer.toString('ascii', 1, 4), 'PNG')
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  }
}

test('packaged desktop identity is Wemux.app on macOS and Wemux.exe on Windows', () => {
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  const desktopPackage = JSON.parse(readRepoFile('apps/desktop/package.json'))
  const mainSource = readRepoFile('apps/desktop/src/main.mjs')

  assert.equal(desktopPackage.name, '@wemux/desktop')
  assert.match(builderConfig, /appId:\s*'com\.wemux\.app'/)
  assert.match(builderConfig, /productName:\s*'Wemux'/)
  assert.match(builderConfig, /executableName:\s*LINUX_EXECUTABLE_NAME/)
  assert.match(builderConfig, /win:\s*\{[\s\S]*executableName:\s*WINDOWS_EXECUTABLE_NAME/)
  assert.match(builderConfig, /mac:\s*\{[\s\S]*executableName:\s*MAC_APP_NAME/)
  assert.match(builderConfig, /CFBundleName:\s*MAC_APP_NAME/)
  assert.match(builderConfig, /CFBundleDisplayName:\s*MAC_APP_NAME/)
  assert.match(builderConfig, /artifactName:\s*'\$\{productName\}-\$\{version\}-\$\{arch\}-setup\.\$\{ext\}'/)
  assert.match(builderConfig, /artifactName:\s*'\$\{productName\}-\$\{version\}-\$\{arch\}\.\$\{ext\}'/)
  assert.doesNotMatch(builderConfig, /guid:\s*['"]/)
  assert.match(mainSource, /app\.getPath\('userData'\)/)
  assert.match(mainSource, /app\.setName\('Wemux'\)/)
  assert.match(mainSource, /app\.setPath\('userData', preservedUserDataPath\)/)
  assert.equal(MAC_APP_NAME, 'Wemux')
  assert.equal(MAC_APP_BUNDLE_NAME, 'Wemux.app')
  assert.equal(WINDOWS_EXECUTABLE_NAME, 'Wemux')
  assert.equal(LINUX_EXECUTABLE_NAME, 'wemux-desktop')
})

test('macOS DMG layout matches the dark drag-to-Applications installer UI', () => {
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  assert.match(builderConfig, /background:\s*DMG_BACKGROUND_FILE/)
  assert.match(builderConfig, /iconSize:\s*DMG_ICON_SIZE/)
  assert.match(builderConfig, /window:\s*DMG_WINDOW/)
  assert.match(builderConfig, /contents:\s*DMG_CONTENTS/)
  assert.match(builderConfig, /format:\s*'UDZO'/)
  assert.deepEqual(DMG_WINDOW, { width: 660, height: 420 })
  assert.equal(DMG_ICON_SIZE, 112)
  assert.deepEqual(DMG_CONTENTS[0], { x: 185, y: 220, type: 'file', name: 'Wemux.app' })
  assert.deepEqual(DMG_CONTENTS[1], { x: 475, y: 220, type: 'link', path: '/Applications', name: 'Applications' })
  assert.deepEqual(readPngSize('apps/desktop/assets/dmg-background.png'), { width: 660, height: 420 })
  assert.deepEqual(readPngSize('apps/desktop/assets/dmg-background@2x.png'), { width: 1320, height: 840 })
  const generator = readRepoFile('apps/desktop/scripts/generate-dmg-background.mjs')
  assert.match(generator, /\.wordmark\s*\{[\s\S]*letter-spacing:\s*-0\.02em/)
  assert.match(generator, /\.tagline\s*\{[\s\S]*letter-spacing:\s*0\.07em/)
  assert.doesNotMatch(generator, /letter-spacing:\s*0\.28em/)
  assert.doesNotMatch(generator, /letter-spacing:\s*0\.16em/)
})

test('afterPack normalizes a legacy wemux-desktop.app bundle to Wemux.app', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wemux-app-normalize-'))
  const legacyApp = path.join(root, 'wemux-desktop.app')
  mkdirSync(path.join(legacyApp, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(path.join(legacyApp, 'Contents', 'MacOS', 'wemux-desktop'), '')
  writeFileSync(path.join(legacyApp, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>wemux-desktop</string>
  <key>CFBundleDisplayName</key>
  <string>wemux-desktop</string>
  <key>CFBundleExecutable</key>
  <string>wemux-desktop</string>
</dict>
</plist>
`)

  assert.equal(
    resolveMacAppPath({ appOutDir: root, packager: { appInfo: { productFilename: 'wemux-desktop' } } }),
    legacyApp,
  )
  const normalized = normalizePackedMacAppBundle({
    appOutDir: root,
    context: { appOutDir: root, packager: { appInfo: { productFilename: 'wemux-desktop' } } },
    platform: 'linux',
  })
  assert.equal(normalized, path.join(root, 'Wemux.app'))
  const plist = readFileSync(path.join(normalized, 'Contents', 'Info.plist'), 'utf8')
  assert.match(plist, /<key>CFBundleName<\/key>\s*<string>Wemux<\/string>/)
  assert.match(plist, /<key>CFBundleDisplayName<\/key>\s*<string>Wemux<\/string>/)
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>Wemux<\/string>/)
  assert.equal(readFileSync(path.join(normalized, 'Contents', 'MacOS', 'Wemux'), 'utf8'), '')
})

test('styled DMG helper dry-run keeps the shared layout and Finder chrome hidden', () => {
  const plan = createStyledDmg({
    appPath: '/tmp/Wemux.app',
    outputPath: '/tmp/Wemux-0.3.134-arm64.dmg',
    dryRun: true,
  })
  assert.equal(plan.volumeName, 'Wemux')
  assert.equal(plan.format, 'UDZO')
  assert.equal(plan.iconSize, 112)
  assert.deepEqual(plan.window, { width: 660, height: 420 })
  const script = buildFinderLayoutScript()
  assert.match(script, /set toolbar visible of container window to false/)
  assert.match(script, /set statusbar visible of container window to false/)
  assert.match(script, /set sidebar visible of container window to false/)
  assert.match(script, /set icon size of theViewOptions to 112/)
  assert.match(script, /set position of item "Wemux.app" of container window to \{185, 220\}/)
  assert.match(script, /set position of item "Applications" of container window to \{475, 220\}/)
})
