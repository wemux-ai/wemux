// [INPUT]: Electron executable path, desktop root, platform, and environment overrides.
// [OUTPUT]: Cached Wemux-named macOS dev app bundle path and rewritten Info.plist metadata.
// [POS]: Developer-mode macOS Electron launcher naming bridge; packaged builds use electron-builder naming directly.
// [PROTOCOL]: 变更时更新此头部，然后检查 apps/desktop/AGENTS.md

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

export const DEV_DESKTOP_APP_NAME = 'Wemux'
export const DEV_DESKTOP_BUNDLE_ID = 'com.wemux.desktop.dev'

const escapeXml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

export const setPlistStringValue = (plistXml, key, value) => {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`)
  if (!pattern.test(plistXml)) {
    return plistXml
  }
  return plistXml.replace(pattern, `$1${escapeXml(value)}$2`)
}

export const buildDevElectronInfoPlist = (plistXml, options = {}) => {
  const appName = options.appName?.trim() || DEV_DESKTOP_APP_NAME
  const bundleId = options.bundleId?.trim() || DEV_DESKTOP_BUNDLE_ID
  let next = setPlistStringValue(plistXml, 'CFBundleDisplayName', appName)
  next = setPlistStringValue(next, 'CFBundleName', appName)
  next = setPlistStringValue(next, 'CFBundleIdentifier', bundleId)
  return next
}

export const resolveMacElectronAppBundle = (electronExecutablePath) => {
  if (typeof electronExecutablePath !== 'string') {
    return null
  }
  const raw = electronExecutablePath.replace(/\\/g, '/')
  const normalized = /^[A-Za-z]:\//.test(raw)
    ? raw
    : raw.startsWith('/')
      ? path.posix.normalize(raw)
      : path.resolve(electronExecutablePath).replace(/\\/g, '/')
  const match = normalized.match(/^(.*\.app)\/Contents\/MacOS\/([^/]+)$/)
  if (!match?.[1] || !match[2]) {
    return null
  }
  return {
    appBundlePath: match[1],
    executableName: match[2],
  }
}

const copyAppBundle = (sourceApp, targetApp) => {
  try {
    // APFS clone copy is near-instant and copy-on-write; fall back to cpSync when unavailable.
    execFileSync('cp', ['-Rc', sourceApp, targetApp], { stdio: 'ignore' })
    return
  } catch {
    rmSync(targetApp, { recursive: true, force: true })
  }
  cpSync(sourceApp, targetApp, { recursive: true, verbatimSymlinks: true })
}

export const prepareNamedDevElectronApp = ({
  electronPath,
  desktopRoot,
  platform = process.platform,
  appName = DEV_DESKTOP_APP_NAME,
  bundleId = DEV_DESKTOP_BUNDLE_ID,
  cacheRoot,
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
  writeText = (filePath, content) => writeFileSync(filePath, content, 'utf8'),
  stat = (filePath) => statSync(filePath),
} = {}) => {
  if (platform !== 'darwin') {
    return {
      electronPath,
      appBundlePath: null,
      executablePath: electronPath,
      appName,
    }
  }
  const source = resolveMacElectronAppBundle(electronPath)
  if (!source) {
    return {
      electronPath,
      appBundlePath: null,
      executablePath: electronPath,
      appName,
    }
  }
  const resolvedDesktopRoot = desktopRoot || process.cwd()
  const resolvedCacheRoot = cacheRoot || path.join(resolvedDesktopRoot, 'node_modules', '.cache', 'wemux-electron-dev')
  const targetApp = path.join(resolvedCacheRoot, `${appName}.app`)
  const targetExecutable = path.join(targetApp, 'Contents', 'MacOS', source.executableName)
  const sourcePlistPath = path.join(source.appBundlePath, 'Contents', 'Info.plist')
  const targetPlistPath = path.join(targetApp, 'Contents', 'Info.plist')
  const markerPath = path.join(resolvedCacheRoot, `${appName}.app.marker.json`)
  const sourceStat = stat(sourcePlistPath)
  const marker = {
    sourceApp: source.appBundlePath,
    sourcePlistMtimeMs: sourceStat.mtimeMs,
    sourcePlistSize: sourceStat.size,
    appName,
    bundleId,
  }
  let cached = false
  if (exists(targetExecutable) && exists(targetPlistPath) && exists(markerPath)) {
    try {
      const parsed = JSON.parse(readText(markerPath))
      cached = parsed?.sourceApp === marker.sourceApp
        && parsed?.sourcePlistMtimeMs === marker.sourcePlistMtimeMs
        && parsed?.sourcePlistSize === marker.sourcePlistSize
        && parsed?.appName === marker.appName
        && parsed?.bundleId === marker.bundleId
        && readText(targetPlistPath).includes(`<string>${escapeXml(appName)}</string>`)
    } catch {
      cached = false
    }
  }
  if (!cached) {
    mkdirSync(resolvedCacheRoot, { recursive: true })
    rmSync(targetApp, { recursive: true, force: true })
    copyAppBundle(source.appBundlePath, targetApp)
    const sourcePlist = readText(sourcePlistPath)
    const nextPlist = buildDevElectronInfoPlist(sourcePlist, { appName, bundleId })
    writeText(targetPlistPath, nextPlist)
    writeText(markerPath, `${JSON.stringify(marker, null, 2)}\n`)
  }
  return {
    electronPath,
    appBundlePath: targetApp,
    executablePath: targetExecutable,
    appName,
  }
}

export const devElectronAppDisplayName = (platform = process.platform) => (
  platform === 'darwin' ? DEV_DESKTOP_APP_NAME : os.hostname()
)
