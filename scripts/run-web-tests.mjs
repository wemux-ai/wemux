// [INPUT]: apps/web/src/**/*.test.ts(x) and root tsx CLI.
// [OUTPUT]: Spawns the full web test suite through Node/tsx without shell/xargs command-line limits.
// [POS]: Cross-platform runner for `pnpm test:web` (Windows cannot pass 100+ files through cmd.exe/xargs).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const webSrcDir = path.join(rootDir, 'apps/web/src')
const tsxCliPath = path.join(rootDir, 'node_modules/tsx/dist/cli.mjs')

const collectTestFiles = (dir) => {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue
    }
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectTestFiles(fullPath))
    } else if (/\.test\.tsx?$/.test(entry.name)) {
      files.push(fullPath)
    }
  }
  return files.sort()
}

const testFiles = collectTestFiles(webSrcDir)
if (testFiles.length === 0) {
  console.error('No web test files found under apps/web/src')
  process.exit(1)
}

const child = spawn(process.execPath, [tsxCliPath, '--test', ...testFiles], {
  cwd: rootDir,
  stdio: 'inherit',
})

child.on('error', (error) => {
  console.error(error)
  process.exit(1)
})
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})
