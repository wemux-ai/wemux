#!/usr/bin/env node
// [INPUT]: Optional --skip-native / --arch flags and a local macOS packaging environment.
// [OUTPUT]: Packed Wemux.app plus a styled UDZO DMG via create-styled-dmg.mjs.
// [POS]: Local macOS desktop build entry that matches the electron-builder DMG layout used by CI.
// [PROTOCOL]: Update this header when the local macOS build flow changes, then check AGENTS.md.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { MAC_APP_BUNDLE_NAME } = require('../apps/desktop/dmg-layout.cjs')

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const desktopRoot = path.join(repoRoot, 'apps/desktop')

const usage = `build-desktop-macos-local.mjs [--arch arm64|x64] [--skip-native] [--skip-web]

  Builds native sidecars, packs ${MAC_APP_BUNDLE_NAME}, then writes a styled DMG.
`

const readFlag = (args, name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const run = (command, args, cwd = repoRoot) => {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status ?? 1}`)
  }
}

const findPackedApp = (distDir) => {
  if (!existsSync(distDir)) return null
  const direct = path.join(distDir, MAC_APP_BUNDLE_NAME)
  if (existsSync(direct)) return direct
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(distDir, entry.name, MAC_APP_BUNDLE_NAME)
    if (existsSync(candidate)) return candidate
  }
  return null
}

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(usage)
  process.exit(0)
}

if (process.platform !== 'darwin') {
  process.stderr.write('build-desktop-macos-local.mjs must run on macOS\n')
  process.exit(1)
}

const arch = readFlag(args, '--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64')
if (arch !== 'arm64' && arch !== 'x64') {
  throw new Error(`unsupported --arch ${arch}`)
}

if (!args.includes('--skip-native')) {
  run('pnpm', ['build:meeting-runtime'])
  run('pnpm', ['build:host-native', '--', '--arch', arch])
}
if (!args.includes('--skip-web')) {
  run('pnpm', ['build:native:web-static'])
}

run('pnpm', [
  'exec',
  'electron-builder',
  '--dir',
  '--mac',
  `--${arch}`,
  '--config',
  'electron-builder.config.cjs',
], desktopRoot)

const packedApp = findPackedApp(path.join(desktopRoot, 'dist'))
if (!packedApp) {
  throw new Error(`packed ${MAC_APP_BUNDLE_NAME} was not found under apps/desktop/dist`)
}

const productPackage = require('../package.json')
const outputPath = path.join(desktopRoot, 'dist', `Wemux-${productPackage.version}-${arch}.dmg`)
run(process.execPath, [
  path.join(desktopRoot, 'scripts/create-styled-dmg.mjs'),
  '--app', packedApp,
  '--out', outputPath,
])
process.stdout.write(`[desktop-macos-local] wrote ${outputPath}\n`)
