#!/usr/bin/env node
// [INPUT]: Packed Wemux.app path, DMG background assets, and optional output path.
// [OUTPUT]: UDZO drag-to-Applications DMG with hidden Finder chrome and the shared Wemux layout.
// [POS]: Local macOS helper so hdiutil builds match electron-builder's styled DMG.
// [PROTOCOL]: Update this header when the local DMG packaging contract changes, then check apps/desktop/AGENTS.md.

import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DMG_BACKGROUND_FILE,
  DMG_BACKGROUND_RETINA_FILE,
  DMG_CONTENTS,
  DMG_ICON_SIZE,
  DMG_VOLUME_NAME,
  DMG_WINDOW,
  MAC_APP_BUNDLE_NAME,
} = require('../dmg-layout.cjs')

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const usage = `create-styled-dmg.mjs --app <Wemux.app> --out <file.dmg> [--dry-run]

  --app <path>     Packed ${MAC_APP_BUNDLE_NAME}
  --out <path>     Destination .dmg
  --dry-run        Print the resolved layout without calling hdiutil
`

const readFlag = (args, name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout || result.error || 'unknown error'}`)
  }
  return result
}

export const resolveDmgBackgroundAssets = (root = desktopRoot) => {
  const background = path.join(root, DMG_BACKGROUND_FILE)
  const retina = path.join(root, DMG_BACKGROUND_RETINA_FILE)
  if (!existsSync(background)) throw new Error(`missing DMG background at ${background}`)
  return { background, retina: existsSync(retina) ? retina : null }
}

export const buildFinderLayoutScript = ({
  volumeName = DMG_VOLUME_NAME,
  backgroundFileName = 'dmg-background.tiff',
} = {}) => {
  const appItem = DMG_CONTENTS[0]
  const applicationsItem = DMG_CONTENTS[1]
  const windowRight = 400 + DMG_WINDOW.width
  const windowBottom = 120 + DMG_WINDOW.height + 28
  return `tell application "Finder"
  tell disk "${volumeName}"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    try
      set sidebar visible of container window to false
    end try
    try
      set sidebar width of container window to 0
    end try
    set the bounds of container window to {400, 120, ${windowRight}, ${windowBottom}}
    set theViewOptions to the icon view options of container window
    set arrangement of theViewOptions to not arranged
    set icon size of theViewOptions to ${DMG_ICON_SIZE}
    set background picture of theViewOptions to file ".background:${backgroundFileName}"
    set position of item "${MAC_APP_BUNDLE_NAME}" of container window to {${appItem.x}, ${appItem.y}}
    set position of item "Applications" of container window to {${applicationsItem.x}, ${applicationsItem.y}}
    close
    open
    update without registering applications
    delay 1
    close
  end tell
end tell
`
}

const copyAppBundle = (sourceApp, targetApp) => {
  const ditto = spawnSync('ditto', [sourceApp, targetApp], { encoding: 'utf8' })
  if (ditto.status === 0) return
  cpSync(sourceApp, targetApp, { recursive: true, verbatimSymlinks: true })
}

const prepareBackground = (stageDir, assets) => {
  const backgroundDir = path.join(stageDir, '.background')
  mkdirSync(backgroundDir, { recursive: true })
  const tiffPath = path.join(backgroundDir, 'dmg-background.tiff')
  if (assets.retina) {
    run('tiffutil', ['-cathidpicheck', assets.background, assets.retina, '-out', tiffPath])
  } else {
    run('tiffutil', ['-cathidpicheck', assets.background, '-out', tiffPath])
  }
  return tiffPath
}

export const createStyledDmg = ({
  appPath,
  outputPath,
  dryRun = false,
  platform = process.platform,
} = {}) => {
  if (!appPath || !outputPath) throw new Error('createStyledDmg requires appPath and outputPath')
  const resolvedApp = path.resolve(appPath)
  const resolvedOut = path.resolve(outputPath)
  if (path.basename(resolvedApp) !== MAC_APP_BUNDLE_NAME) {
    throw new Error(`styled DMG requires ${MAC_APP_BUNDLE_NAME}, received ${path.basename(resolvedApp)}`)
  }
  const assets = resolveDmgBackgroundAssets()
  const plan = {
    appPath: resolvedApp,
    outputPath: resolvedOut,
    volumeName: DMG_VOLUME_NAME,
    window: DMG_WINDOW,
    iconSize: DMG_ICON_SIZE,
    contents: DMG_CONTENTS,
    background: assets.background,
    retina: assets.retina,
    format: 'UDZO',
  }
  if (dryRun) return plan
  if (platform !== 'darwin') {
    throw new Error('create-styled-dmg.mjs can only build a DMG on macOS')
  }
  if (!existsSync(resolvedApp)) throw new Error(`missing app bundle at ${resolvedApp}`)

  const workDir = mkdtempSync(path.join(tmpdir(), 'wemux-styled-dmg-'))
  const stageDir = path.join(workDir, 'stage')
  const rwDmg = path.join(workDir, 'wemux-rw.dmg')
  mkdirSync(stageDir, { recursive: true })
  try {
    copyAppBundle(resolvedApp, path.join(stageDir, MAC_APP_BUNDLE_NAME))
    symlinkSync('/Applications', path.join(stageDir, 'Applications'))
    prepareBackground(stageDir, assets)
    run('hdiutil', [
      'create',
      '-volname', DMG_VOLUME_NAME,
      '-srcfolder', stageDir,
      '-ov',
      '-fs', 'HFS+',
      '-format', 'UDRW',
      rwDmg,
    ])
    const attach = run('hdiutil', ['attach', '-readwrite', '-noverify', '-noautoopen', rwDmg])
    const mountLine = attach.stdout.split('\n').find((line) => line.includes(`/Volumes/${DMG_VOLUME_NAME}`))
    const mountPoint = mountLine?.split('\t').pop()?.trim() || `/Volumes/${DMG_VOLUME_NAME}`
    try {
      spawnSync('chflags', ['hidden', path.join(mountPoint, '.background')], { encoding: 'utf8' })
      const scriptPath = path.join(workDir, 'layout.applescript')
      writeFileSync(scriptPath, buildFinderLayoutScript())
      run('osascript', [scriptPath])
      run('sync', [])
    } finally {
      spawnSync('hdiutil', ['detach', mountPoint, '-quiet'], { encoding: 'utf8' })
    }
    mkdirSync(path.dirname(resolvedOut), { recursive: true })
    rmSync(resolvedOut, { force: true })
    run('hdiutil', ['convert', rwDmg, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-ov', '-o', resolvedOut])
    return plan
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage)
    process.exit(0)
  }
  const appPath = readFlag(args, '--app')
  const outputPath = readFlag(args, '--out')
  if (!appPath || !outputPath) {
    process.stderr.write(usage)
    process.exit(1)
  }
  const plan = createStyledDmg({
    appPath,
    outputPath,
    dryRun: args.includes('--dry-run'),
  })
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`)
}
