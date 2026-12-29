import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import {
  compileHostNativeArch,
  hostNativeSourcePath,
  parseHostNativeBuildArgs,
  publishHostNativeConvenienceBinary,
  resolveHostNativeBuildArches,
} from './host-native-build.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const log = (message) => console.log(`[build-host-native] ${message}`)

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectRun) {
  let parsed
  try {
    parsed = parseHostNativeBuildArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[build-host-native] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  if (process.platform !== 'darwin') {
    const message = `skipping macOS host sidecar build on ${process.platform} (Windows host sidecar is P1.4)`
    if (parsed.requireBuild) {
      console.error(`[build-host-native] ${message}`)
      process.exit(1)
    }
    log(message)
    process.exit(0)
  }

  const sourcePath = hostNativeSourcePath(repoRoot)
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

  let arches
  try {
    arches = resolveHostNativeBuildArches({
      allArch: parsed.allArch,
      requestedArch: parsed.requestedArch,
      hostArch: process.arch,
    })
  } catch (error) {
    console.error(`[build-host-native] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }

  try {
    for (const arch of arches) {
      compileHostNativeArch({ arch, root: repoRoot, log })
      const conveniencePath = publishHostNativeConvenienceBinary({ arch, hostArch: process.arch, root: repoRoot })
      if (conveniencePath) {
        log(`published host-arch convenience copy ${path.relative(repoRoot, conveniencePath)}`)
      }
    }
  } catch (error) {
    console.error(`[build-host-native] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(error && typeof error === 'object' && 'exitCode' in error ? Number(error.exitCode) || 1 : 1)
  }
}
