// [INPUT]: Optional Electron spike flags passed from the desktop package scripts.
// [OUTPUT]: Dev-gated Electron process running src/host-remote/electron-main.mjs.
// [POS]: Launcher that sets WEMUX_HOST_REMOTE_DEV=1 without touching the shipped desktop entry.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

import { spawn } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'

const entryPath = fileURLToPath(new URL('./electron-main.mjs', import.meta.url))
const args = process.argv.slice(2)
const child = spawn(electronPath, [entryPath, ...args], {
  stdio: 'inherit',
  env: {
    ...process.env,
    WEMUX_HOST_REMOTE_DEV: '1',
  },
})

const forwardSignal = (signal) => {
  if (child.exitCode === null) {
    child.kill(signal)
  }
}

process.on('SIGINT', () => forwardSignal('SIGINT'))
process.on('SIGTERM', () => forwardSignal('SIGTERM'))

child.once('error', (error) => {
  console.error('[host-remote] failed to launch Electron:', error instanceof Error ? error.message : String(error))
  process.exit(1)
})

child.once('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
