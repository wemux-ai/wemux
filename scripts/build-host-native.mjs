import { existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.join(repoRoot, 'apps/worker/native/host-darwin/main.swift')
const buildDir = path.join(repoRoot, 'apps/worker/native/host-darwin/build')
const binaryName = 'wemux-host-darwin'
const outputPath = path.join(buildDir, binaryName)

const args = process.argv.slice(2)
const requireBuild = args.includes('--require')
const archArgIndex = args.indexOf('--arch')
const requestedArch = archArgIndex >= 0 ? args[archArgIndex + 1] : undefined
const platform = process.platform

const log = (message) => console.log(`[build-host-native] ${message}`)

if (platform !== 'darwin') {
  const message = `skipping macOS host sidecar build on ${platform} (Windows host sidecar is P1.4)`
  if (requireBuild) {
    console.error(`[build-host-native] ${message}`)
    process.exit(1)
  }
  log(message)
  process.exit(0)
}

if (!existsSync(sourcePath)) {
  console.error(`[build-host-native] Swift source is missing: ${sourcePath}`)
  process.exit(1)
}

const swiftcCheck = spawnSync('swiftc', ['--version'], { stdio: 'pipe', encoding: 'utf8' })
if (swiftcCheck.error || swiftcCheck.status !== 0) {
  console.error('[build-host-native] swiftc is not available; install Xcode Command Line Tools to build the macOS host sidecar')
  if (swiftcCheck.stderr) {
    console.error(String(swiftcCheck.stderr).trim())
  }
  process.exit(1)
}

mkdirSync(buildDir, { recursive: true })

const architecture = requestedArch || process.arch
const swiftTarget = architecture === 'x64'
  ? 'x86_64-apple-macos12.3'
  : architecture === 'arm64'
    ? 'arm64-apple-macos12.3'
    : undefined

const compileArgs = [
  '-O',
  '-o',
  outputPath,
  sourcePath,
  '-framework', 'ScreenCaptureKit',
  '-framework', 'VideoToolbox',
  '-framework', 'CoreMedia',
  '-framework', 'CoreVideo',
  '-framework', 'CoreGraphics',
  '-framework', 'CoreImage',
  '-framework', 'ImageIO',
  '-framework', 'UniformTypeIdentifiers',
  '-framework', 'ApplicationServices',
  '-framework', 'AppKit',
  '-framework', 'Foundation',
]
if (swiftTarget) {
  compileArgs.push('-target', swiftTarget)
}

log(`compiling ${path.relative(repoRoot, sourcePath)} -> ${path.relative(repoRoot, outputPath)}${swiftTarget ? ` (${swiftTarget})` : ''}`)
const result = spawnSync('swiftc', compileArgs, { cwd: repoRoot, stdio: 'inherit' })
if (result.error) {
  console.error(`[build-host-native] failed to launch swiftc: ${result.error.message}`)
  process.exit(1)
}
if (result.status !== 0) {
  process.exit(result.status ?? 1)
}
if (!existsSync(outputPath)) {
  console.error(`[build-host-native] swiftc did not produce ${outputPath}`)
  process.exit(1)
}
log(`built ${path.relative(repoRoot, outputPath)}`)
