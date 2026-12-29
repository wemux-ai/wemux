import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  HOST_NATIVE_DEPLOYMENT_TARGET,
  buildSwiftcArgs,
  parseHostNativeBuildArgs,
  resolveHostNativeBuildArches,
  swiftTargetForArch,
} from '../../../scripts/host-native-build.mjs'

const require = createRequire(import.meta.url)
const {
  HOST_NATIVE_SIGN_PATH,
  MAC_MINIMUM_SYSTEM_VERSION,
  MEETING_RUNTIME_SIGN_PATH,
  createMacPackagingHooks,
  installPackagedHostNativeBinary,
  readMachOArchitectures,
  resolvePackArch,
  shouldSignMac,
  verifySignedBinary,
} = require('../mac-packaging.cjs')

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const readRepoFile = (relativePath) => readFileSync(path.join(repoRoot, relativePath), 'utf8')

const thinMachO = (arch) => {
  const buffer = Buffer.alloc(32)
  buffer.writeUInt32LE(0xfeedfacf, 0)
  buffer.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4)
  return buffer
}

test('macOS desktop packaging declares signing, notarize, per-arch sidecar hooks, and macOS 13 floor', () => {
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  const entitlements = readRepoFile('apps/desktop/assets/macos/entitlements.mac.plist')
  const inheritEntitlements = readRepoFile('apps/desktop/assets/macos/entitlements.mac.inherit.plist')
  const desktopPackage = JSON.parse(readRepoFile('apps/desktop/package.json'))
  const meetingRuntimeBuild = readRepoFile('scripts/build-meeting-runtime.mjs')
  const meetingRuntimeCmake = readRepoFile('apps/meeting-runtime/native/CMakeLists.txt')

  assert.equal(MAC_MINIMUM_SYSTEM_VERSION, '13.0')
  assert.equal(HOST_NATIVE_DEPLOYMENT_TARGET, MAC_MINIMUM_SYSTEM_VERSION)
  assert.match(builderConfig, /minimumSystemVersion:\s*MAC_MINIMUM_SYSTEM_VERSION/)
  assert.match(builderConfig, /hardenedRuntime:\s*macSigningEnabled/)
  assert.match(builderConfig, /notarize:\s*shouldNotarize/)
  assert.match(builderConfig, /beforePack:\s*macPackagingHooks\.beforePack/)
  assert.match(builderConfig, /afterPack:\s*macPackagingHooks\.afterPack/)
  assert.match(builderConfig, /afterSign:\s*macPackagingHooks\.afterSign/)
  assert.match(builderConfig, /HOST_NATIVE_SIGN_PATH/)
  assert.match(builderConfig, /MEETING_RUNTIME_SIGN_PATH/)
  assert.match(builderConfig, /entitlements:\s*'assets\/macos\/entitlements\.mac\.plist'/)
  assert.match(builderConfig, /NSScreenCaptureUsageDescription/)
  assert.doesNotMatch(builderConfig, /minimumSystemVersion:\s*'10\.15'/)
  assert.doesNotMatch(builderConfig, /signIgnore/)
  assert.equal(HOST_NATIVE_SIGN_PATH, 'Contents/Resources/host-native/wemux-host-darwin')
  assert.equal(MEETING_RUNTIME_SIGN_PATH, 'Contents/Resources/meeting-runtime/wemux-meeting-runtime')
  assert.match(entitlements, /com\.apple\.security\.cs\.allow-jit/)
  assert.match(entitlements, /com\.apple\.security\.cs\.allow-unsigned-executable-memory/)
  assert.doesNotMatch(entitlements, /disable-library-validation/)
  assert.match(inheritEntitlements, /com\.apple\.security\.cs\.allow-jit/)
  assert.match(desktopPackage.scripts.build, /build:host-native -- --all-arch/)
  assert.match(desktopPackage.scripts.pack, /build:host-native -- --all-arch/)
  assert.match(meetingRuntimeBuild, /CMAKE_OSX_DEPLOYMENT_TARGET=13\.0/)
  assert.match(meetingRuntimeCmake, /CMAKE_OSX_DEPLOYMENT_TARGET "13\.0"/)
  assert.match(builderConfig, /arch:\s*\['arm64',\s*'x64'\]/)
})

test('community unsigned mac builds stay unsigned and signed builds require Developer ID secrets', () => {
  assert.equal(shouldSignMac({}), false)
  assert.equal(shouldSignMac({ CSC_LINK: '/tmp/cert.p12' }), true)
  assert.equal(shouldSignMac({ MACOS_CERTIFICATE: 'base64' }), true)
  assert.equal(shouldSignMac({ CSC_NAME: 'Developer ID Application: Wemux' }), true)
  const builderConfig = readRepoFile('apps/desktop/electron-builder.config.cjs')
  assert.match(builderConfig, /identity:\s*macSigningEnabled \? undefined : null/)
})

test('host-native build plan compiles thin arm64 and x64 slices for macOS 13', () => {
  assert.equal(swiftTargetForArch('arm64'), 'arm64-apple-macos13.0')
  assert.equal(swiftTargetForArch('x64'), 'x86_64-apple-macos13.0')
  assert.deepEqual(resolveHostNativeBuildArches({ allArch: true }), ['arm64', 'x64'])
  assert.deepEqual(resolveHostNativeBuildArches({ requestedArch: 'x64', hostArch: 'arm64' }), ['x64'])
  assert.deepEqual(parseHostNativeBuildArgs(['--all-arch', '--require']), {
    requireBuild: true,
    allArch: true,
    requestedArch: undefined,
  })
  assert.throws(() => parseHostNativeBuildArgs(['--all-arch', '--arch', 'x64']), /either --all-arch or --arch/)
  const args = buildSwiftcArgs({
    sourcePath: '/repo/main.swift',
    outputPath: '/repo/build/arm64/wemux-host-darwin',
    arch: 'arm64',
  })
  assert.ok(args.includes('-target'))
  assert.ok(args.includes('arm64-apple-macos13.0'))
})

test('Mach-O reader distinguishes thin arm64 and x64 sidecars', () => {
  assert.deepEqual(readMachOArchitectures(thinMachO('arm64')), ['arm64'])
  assert.deepEqual(readMachOArchitectures(thinMachO('x64')), ['x64'])
  assert.equal(resolvePackArch(3), 'arm64')
  assert.equal(resolvePackArch(1), 'x64')
})

test('afterPack installs only the matching thin sidecar into the target app bundle', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wemux-host-pack-'))
  const arm64Binary = path.join(root, 'apps/worker/native/host-darwin/build/arm64/wemux-host-darwin')
  const x64Binary = path.join(root, 'apps/worker/native/host-darwin/build/x64/wemux-host-darwin')
  mkdirSync(path.dirname(arm64Binary), { recursive: true })
  mkdirSync(path.dirname(x64Binary), { recursive: true })
  writeFileSync(arm64Binary, thinMachO('arm64'))
  writeFileSync(x64Binary, thinMachO('x64'))
  chmodSync(arm64Binary, 0o755)
  chmodSync(x64Binary, 0o755)

  const x64App = path.join(root, 'mac-x64', 'Wemux.app')
  mkdirSync(path.join(x64App, 'Contents', 'Resources'), { recursive: true })
  const installed = installPackagedHostNativeBinary({
    repoRoot: root,
    appPath: x64App,
    arch: 'x64',
  })
  assert.equal(installed, path.join(x64App, 'Contents/Resources/host-native/wemux-host-darwin'))
  assert.deepEqual(readMachOArchitectures(readFileSync(installed)), ['x64'])

  writeFileSync(x64Binary, thinMachO('arm64'))
  assert.throws(
    () => installPackagedHostNativeBinary({ repoRoot: root, appPath: x64App, arch: 'x64' }),
    /thin x64 Mach-O/,
  )
})

test('unsigned afterSign skips codesign and signed verification requires runtime plus timestamp', async () => {
  const unsignedHooks = createMacPackagingHooks({
    repoRoot,
    env: {},
    platform: 'linux',
    spawn: () => {
      throw new Error('unsigned afterSign must not invoke codesign')
    },
  })
  await unsignedHooks.afterSign({ electronPlatformName: 'darwin', appOutDir: '/tmp' })

  const calls = []
  verifySignedBinary({
    binaryPath: '/tmp/wemux-host-darwin',
    spawn: (command, args) => {
      calls.push([command, ...args])
      if (args[0] === '--verify') return { status: 0, stdout: '', stderr: '' }
      return {
        status: 0,
        stdout: '',
        stderr: 'Authority=Developer ID Application: Wemux\nflags=0x10000(runtime)\nTimestamp=Dec 29, 2026\n',
      }
    },
  })
  assert.equal(calls[0][0], 'codesign')

  assert.throws(
    () => verifySignedBinary({
      binaryPath: '/tmp/wemux-host-darwin',
      spawn: (_command, args) => {
        if (args[0] === '--verify') return { status: 0, stdout: '', stderr: '' }
        return { status: 0, stdout: '', stderr: 'Signature=adhoc\n' }
      },
    }),
    /Developer ID Application/,
  )
})

test('linux beforePack is a no-op so community Linux CI packaging stays clean', async () => {
  const hooks = createMacPackagingHooks({
    repoRoot,
    env: {},
    platform: 'linux',
    spawn: () => {
      throw new Error('linux pack must not compile the macOS sidecar')
    },
  })
  await hooks.beforePack({ electronPlatformName: 'linux', arch: 1 })
  await hooks.afterPack({ electronPlatformName: 'linux', arch: 1, appOutDir: '/tmp' })
})
