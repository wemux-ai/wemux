// [INPUT]: electron-builder pack context, host-darwin per-arch binaries, and optional Apple signing env.
// [OUTPUT]: Target-arch sidecar copied into Contents/Resources, Mach-O arch checks, and signed-build verification helpers.
// [POS]: Desktop macOS packaging hooks for the computer-use sidecar; community unsigned packs skip codesign.
// [PROTOCOL]: Update this header when packaging hooks change, then check apps/desktop/AGENTS.md.

const { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const path = require('node:path')

const MAC_MINIMUM_SYSTEM_VERSION = '13.0'
const HOST_NATIVE_BINARY_NAME = 'wemux-host-darwin'
const HOST_NATIVE_RESOURCE_DIR = 'host-native'
const MEETING_RUNTIME_BINARY_NAME = 'wemux-meeting-runtime'
const ELECTRON_BUILDER_ARCH = Object.freeze({
  0: 'ia32',
  1: 'x64',
  3: 'arm64',
  4: 'universal',
})

const HOST_NATIVE_SIGN_PATH = `Contents/Resources/${HOST_NATIVE_RESOURCE_DIR}/${HOST_NATIVE_BINARY_NAME}`
const MEETING_RUNTIME_SIGN_PATH = `Contents/Resources/meeting-runtime/${MEETING_RUNTIME_BINARY_NAME}`

const shouldSignMac = (env = process.env) => Boolean(
  env.CSC_LINK || env.MACOS_CERTIFICATE || env.CSC_NAME,
)

const resolvePackArch = (arch) => {
  if (typeof arch === 'string' && (arch === 'arm64' || arch === 'x64')) return arch
  return ELECTRON_BUILDER_ARCH[arch] ?? null
}

const hostNativeArchBinaryPath = (repoRoot, arch) =>
  path.join(repoRoot, 'apps/worker/native/host-darwin/build', arch, HOST_NATIVE_BINARY_NAME)

const packagedHostNativePath = (appPath) =>
  path.join(appPath, 'Contents', 'Resources', HOST_NATIVE_RESOURCE_DIR, HOST_NATIVE_BINARY_NAME)

const packagedMeetingRuntimePath = (appPath) =>
  path.join(appPath, 'Contents', 'Resources', 'meeting-runtime', MEETING_RUNTIME_BINARY_NAME)

const readUInt32 = (buffer, offset, littleEndian) =>
  littleEndian ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset)

const cpuTypeToArch = (cpuType) => {
  const masked = cpuType >>> 0
  if (masked === 0x01000007) return 'x64'
  if (masked === 0x0100000c) return 'arm64'
  return null
}

const readMachOArchitectures = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return []
  const magicBE = buffer.readUInt32BE(0)
  const magicLE = buffer.readUInt32LE(0)

  const readFat = (littleEndian, is64) => {
    const archCount = readUInt32(buffer, 4, littleEndian)
    const stride = is64 ? 32 : 20
    const arches = []
    for (let index = 0; index < archCount; index += 1) {
      const offset = 8 + (index * stride)
      if (buffer.length < offset + 4) break
      const arch = cpuTypeToArch(readUInt32(buffer, offset, littleEndian))
      if (arch) arches.push(arch)
    }
    return arches
  }

  if (magicBE === 0xcafebabe) return readFat(false, false)
  if (magicLE === 0xcafebabe) return readFat(true, false)
  if (magicBE === 0xcafebabf) return readFat(false, true)
  if (magicLE === 0xcafebabf) return readFat(true, true)

  const thinMagic = magicLE === 0xfeedfacf || magicBE === 0xfeedfacf || magicLE === 0xcffaedfe || magicBE === 0xcffaedfe
  if (!thinMagic || buffer.length < 8) return []
  const littleEndian = magicLE === 0xfeedfacf || magicLE === 0xcffaedfe
  const arch = cpuTypeToArch(readUInt32(buffer, 4, littleEndian))
  return arch ? [arch] : []
}

const assertThinTargetArch = (binaryPath, expectedArch) => {
  const arches = readMachOArchitectures(readFileSync(binaryPath))
  if (arches.length !== 1 || arches[0] !== expectedArch) {
    throw new Error(
      `${binaryPath} must be a thin ${expectedArch} Mach-O for this package; found ${arches.join(', ') || 'unknown'}`,
    )
  }
}

const resolveMacAppPath = (context) => {
  const productFilename = context.packager?.appInfo?.productFilename || 'Wemux'
  return path.join(context.appOutDir, `${productFilename}.app`)
}

const ensureHostNativeBinaryForArch = ({
  repoRoot,
  arch,
  spawn = spawnSync,
  exists = existsSync,
} = {}) => {
  const outputPath = hostNativeArchBinaryPath(repoRoot, arch)
  const result = spawn(
    process.execPath,
    [path.join(repoRoot, 'scripts/build-host-native.mjs'), '--arch', arch, '--require'],
    { cwd: repoRoot, stdio: 'inherit' },
  )
  if (result.error) {
    throw new Error(`failed to build wemux-host-darwin for ${arch}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(`wemux-host-darwin ${arch} build failed with exit ${result.status ?? 1}`)
  }
  if (!exists(outputPath)) {
    throw new Error(`wemux-host-darwin ${arch} binary is missing at ${outputPath}`)
  }
  return outputPath
}

const installPackagedHostNativeBinary = ({
  repoRoot,
  appPath,
  arch,
  exists = existsSync,
} = {}) => {
  const sourcePath = hostNativeArchBinaryPath(repoRoot, arch)
  if (!exists(sourcePath)) {
    throw new Error(`missing ${arch} sidecar at ${sourcePath}; refuse to package a mismatched host-native binary`)
  }
  assertThinTargetArch(sourcePath, arch)
  const destinationPath = packagedHostNativePath(appPath)
  mkdirSync(path.dirname(destinationPath), { recursive: true })
  copyFileSync(sourcePath, destinationPath)
  chmodSync(destinationPath, 0o755)
  assertThinTargetArch(destinationPath, arch)
  return destinationPath
}

const verifySignedBinary = ({ binaryPath, spawn = spawnSync } = {}) => {
  const verify = spawn('codesign', ['--verify', '--strict', '--verbose=2', binaryPath], {
    encoding: 'utf8',
  })
  if (verify.status !== 0) {
    throw new Error(`codesign verify failed for ${binaryPath}: ${verify.stderr || verify.stdout || 'unknown error'}`)
  }
  const details = spawn('codesign', ['-dv', '--verbose=4', binaryPath], { encoding: 'utf8' })
  const output = `${details.stdout || ''}\n${details.stderr || ''}`
  if (!/Authority=Developer ID Application/.test(output)) {
    throw new Error(`${binaryPath} is not signed with Developer ID Application`)
  }
  if (!/flags=.*runtime/.test(output) && !/\bruntime\b/.test(output)) {
    throw new Error(`${binaryPath} is missing Hardened Runtime (--options runtime)`)
  }
  if (!/Timestamp=/.test(output)) {
    throw new Error(`${binaryPath} is missing a secure signing timestamp`)
  }
}

const createMacPackagingHooks = ({
  repoRoot,
  env = process.env,
  platform = process.platform,
  spawn = spawnSync,
} = {}) => {
  const beforePack = async (context) => {
    if (context.electronPlatformName !== 'darwin' || platform !== 'darwin') return
    const arch = resolvePackArch(context.arch)
    if (arch !== 'arm64' && arch !== 'x64') {
      throw new Error(`unsupported macOS pack architecture: ${String(context.arch)}`)
    }
    ensureHostNativeBinaryForArch({ repoRoot, arch, spawn })
  }

  const afterPack = async (context) => {
    if (context.electronPlatformName !== 'darwin') return
    const arch = resolvePackArch(context.arch)
    if (arch !== 'arm64' && arch !== 'x64') {
      throw new Error(`unsupported macOS pack architecture: ${String(context.arch)}`)
    }
    const appPath = resolveMacAppPath(context)
    installPackagedHostNativeBinary({ repoRoot, appPath, arch })
    const meetingRuntimePath = packagedMeetingRuntimePath(appPath)
    if (existsSync(meetingRuntimePath)) {
      chmodSync(meetingRuntimePath, 0o755)
    }
  }

  const afterSign = async (context) => {
    if (context.electronPlatformName !== 'darwin') return
    if (!shouldSignMac(env)) return
    const appPath = context.app || resolveMacAppPath(context)
    const sidecarPath = packagedHostNativePath(appPath)
    if (!existsSync(sidecarPath)) {
      throw new Error(`signed macOS app is missing ${HOST_NATIVE_SIGN_PATH}`)
    }
    verifySignedBinary({ binaryPath: sidecarPath, spawn })
    const meetingRuntimePath = packagedMeetingRuntimePath(appPath)
    if (existsSync(meetingRuntimePath)) {
      verifySignedBinary({ binaryPath: meetingRuntimePath, spawn })
    }
  }

  return { beforePack, afterPack, afterSign }
}

module.exports = {
  HOST_NATIVE_BINARY_NAME,
  HOST_NATIVE_RESOURCE_DIR,
  HOST_NATIVE_SIGN_PATH,
  MAC_MINIMUM_SYSTEM_VERSION,
  MEETING_RUNTIME_SIGN_PATH,
  assertThinTargetArch,
  createMacPackagingHooks,
  ensureHostNativeBinaryForArch,
  hostNativeArchBinaryPath,
  installPackagedHostNativeBinary,
  packagedHostNativePath,
  readMachOArchitectures,
  resolvePackArch,
  shouldSignMac,
  verifySignedBinary,
}
