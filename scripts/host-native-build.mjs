// [INPUT]: CLI flags, host platform/arch, and the Swift sidecar sources under apps/worker/native/host-darwin.
// [OUTPUT]: Per-arch Mach-O binaries at build/<arch>/wemux-host-darwin plus a host-arch convenience copy.
// [POS]: Shared macOS host-sidecar compile plan used by the CLI and packaging tests.
// [PROTOCOL]: Update this header when the sidecar build contract changes, then check AGENTS.md.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HOST_NATIVE_BINARY_NAME = 'wemux-host-darwin'
export const HOST_NATIVE_DEPLOYMENT_TARGET = '13.0'
export const HOST_NATIVE_ARCHES = Object.freeze(['arm64', 'x64'])

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const hostNativeSourcePath = (root = repoRoot) =>
  path.join(root, 'apps/worker/native/host-darwin/main.swift')

export const hostNativeBuildDir = (root = repoRoot) =>
  path.join(root, 'apps/worker/native/host-darwin/build')

export const hostNativeArchBinaryPath = (arch, root = repoRoot) =>
  path.join(hostNativeBuildDir(root), arch, HOST_NATIVE_BINARY_NAME)

export const hostNativeConvenienceBinaryPath = (root = repoRoot) =>
  path.join(hostNativeBuildDir(root), HOST_NATIVE_BINARY_NAME)

export const swiftTargetForArch = (arch, deploymentTarget = HOST_NATIVE_DEPLOYMENT_TARGET) => {
  if (arch === 'x64') return `x86_64-apple-macos${deploymentTarget}`
  if (arch === 'arm64') return `arm64-apple-macos${deploymentTarget}`
  return null
}

export const parseHostNativeBuildArgs = (argv = []) => {
  const requireBuild = argv.includes('--require')
  const allArch = argv.includes('--all-arch')
  const archArgIndex = argv.indexOf('--arch')
  const requestedArch = archArgIndex >= 0 ? argv[archArgIndex + 1] : undefined
  if (requestedArch && !HOST_NATIVE_ARCHES.includes(requestedArch)) {
    throw new Error(`unsupported --arch ${requestedArch}; expected arm64 or x64`)
  }
  if (allArch && requestedArch) {
    throw new Error('use either --all-arch or --arch, not both')
  }
  return { requireBuild, allArch, requestedArch }
}

export const resolveHostNativeBuildArches = ({
  allArch = false,
  requestedArch,
  hostArch = process.arch,
} = {}) => {
  if (allArch) return [...HOST_NATIVE_ARCHES]
  if (requestedArch) return [requestedArch]
  if (HOST_NATIVE_ARCHES.includes(hostArch)) return [hostArch]
  throw new Error(`unsupported host architecture ${hostArch}; pass --arch arm64 or --arch x64`)
}

const FRAMEWORKS = [
  'ScreenCaptureKit',
  'VideoToolbox',
  'CoreMedia',
  'CoreVideo',
  'CoreGraphics',
  'CoreImage',
  'ImageIO',
  'UniformTypeIdentifiers',
  'ApplicationServices',
  'AppKit',
  'Foundation',
]

export const buildSwiftcArgs = ({ sourcePath, outputPath, arch }) => {
  const swiftTarget = swiftTargetForArch(arch)
  if (!swiftTarget) {
    throw new Error(`unsupported sidecar architecture ${arch}`)
  }
  const compileArgs = ['-O', '-o', outputPath, sourcePath]
  for (const framework of FRAMEWORKS) {
    compileArgs.push('-framework', framework)
  }
  compileArgs.push('-target', swiftTarget)
  return compileArgs
}

export const compileHostNativeArch = ({
  arch,
  root = repoRoot,
  spawn = spawnSync,
  log = (message) => console.log(`[build-host-native] ${message}`),
} = {}) => {
  const sourcePath = hostNativeSourcePath(root)
  const outputPath = hostNativeArchBinaryPath(arch, root)
  mkdirSync(path.dirname(outputPath), { recursive: true })
  const compileArgs = buildSwiftcArgs({ sourcePath, outputPath, arch })
  log(`compiling ${path.relative(root, sourcePath)} -> ${path.relative(root, outputPath)} (${swiftTargetForArch(arch)})`)
  const result = spawn('swiftc', compileArgs, { cwd: root, stdio: 'inherit' })
  if (result.error) {
    throw new Error(`failed to launch swiftc: ${result.error.message}`)
  }
  if (result.status !== 0) {
    const error = new Error(`swiftc failed for ${arch}`)
    error.exitCode = result.status ?? 1
    throw error
  }
  if (!existsSync(outputPath)) {
    throw new Error(`swiftc did not produce ${outputPath}`)
  }
  log(`built ${path.relative(root, outputPath)}`)
  return outputPath
}

export const publishHostNativeConvenienceBinary = ({
  arch,
  hostArch = process.arch,
  root = repoRoot,
} = {}) => {
  if (arch !== hostArch) return null
  const sourcePath = hostNativeArchBinaryPath(arch, root)
  const conveniencePath = hostNativeConvenienceBinaryPath(root)
  mkdirSync(path.dirname(conveniencePath), { recursive: true })
  copyFileSync(sourcePath, conveniencePath)
  return conveniencePath
}
