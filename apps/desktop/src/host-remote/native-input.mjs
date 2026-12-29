// [INPUT]: Native host input commands and the macOS Swift CGEvent helper source.
// [OUTPUT]: Lazily compiled helper process with request/response permission and input injection commands.
// [POS]: Dev-only macOS native input boundary for the host-remote spike; unsupported platforms fail clearly.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
export const HOST_INPUT_SWIFT_SOURCE_PATH = path.join(moduleDirectory, 'host-input.swift')
const DEFAULT_COMMAND_TIMEOUT_MS = 4000
const NATIVE_COMMAND_TYPES = new Set([
  'permissions',
  'promptAccessibility',
  'promptScreenRecording',
  'mouse.move',
  'mouse.button',
  'scroll',
  'key',
])

export const ensureHostInputBinary = ({
  cacheDir,
  sourcePath = HOST_INPUT_SWIFT_SOURCE_PATH,
  platform = process.platform,
  compile = execFileSync,
} = {}) => {
  if (platform !== 'darwin') {
    throw new Error('host input helper is only implemented for macOS in this P0 spike')
  }
  if (!cacheDir) {
    throw new TypeError('cacheDir is required')
  }
  if (!existsSync(sourcePath)) {
    throw new Error(`host input helper source is missing: ${sourcePath}`)
  }

  mkdirSync(cacheDir, { recursive: true })
  const binaryPath = path.join(cacheDir, 'wemux-host-input')
  const sourceStat = statSync(sourcePath)
  let binaryFresh = false
  if (existsSync(binaryPath)) {
    const binaryStat = statSync(binaryPath)
    binaryFresh = binaryStat.mtimeMs >= sourceStat.mtimeMs && binaryStat.size > 0
  }
  if (binaryFresh) {
    return binaryPath
  }

  compile('swiftc', ['-O', '-o', binaryPath, sourcePath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (!existsSync(binaryPath)) {
    throw new Error('swiftc did not produce the host input helper binary')
  }
  return binaryPath
}

export class NativeInputController {
  #cacheDir
  #binaryPath
  #platform
  #sourcePath
  #compile
  #spawn
  #child = null
  #readline = null
  #pending = new Map()
  #nextId = 1
  #startPromise = null
  #stderr = ''

  constructor({
    cacheDir,
    binaryPath,
    platform = process.platform,
    sourcePath = HOST_INPUT_SWIFT_SOURCE_PATH,
    compile = execFileSync,
    spawnImpl = spawn,
  } = {}) {
    this.#cacheDir = cacheDir
    this.#binaryPath = binaryPath
    this.#platform = platform
    this.#sourcePath = sourcePath
    this.#compile = compile
    this.#spawn = spawnImpl
  }

  get supported() {
    return this.#platform === 'darwin'
  }

  get binaryPath() {
    return this.#binaryPath ?? null
  }

  #resolveBinary() {
    if (!this.#binaryPath) {
      this.#binaryPath = ensureHostInputBinary({
        cacheDir: this.#cacheDir,
        sourcePath: this.#sourcePath,
        platform: this.#platform,
        compile: this.#compile,
      })
    }
    return this.#binaryPath
  }

  async start() {
    if (this.#child && this.#child.exitCode === null) {
      return this
    }
    if (this.#startPromise) {
      return this.#startPromise
    }
    this.#startPromise = Promise.resolve().then(() => {
      if (!this.supported) {
        throw new Error('native input helper is unavailable on this platform')
      }
      const binaryPath = this.#resolveBinary()
      const child = this.#spawn(binaryPath, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this.#child = child
      this.#stderr = ''
      child.stderr?.on('data', (chunk) => {
        this.#stderr = `${this.#stderr}${String(chunk)}`.slice(-2000)
      })
      child.once('error', (error) => this.#failAll(error))
      child.once('exit', (code, signal) => {
        if (this.#child === child) {
          this.#child = null
          this.#readline?.close()
          this.#readline = null
        }
        this.#failAll(new Error(`native input helper exited (${code ?? signal ?? 'unknown'})`))
      })
      const readline = createInterface({ input: child.stdout })
      this.#readline = readline
      readline.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed) {
          return
        }
        let response
        try {
          response = JSON.parse(trimmed)
        } catch {
          return
        }
        const request = this.#pending.get(response?.id)
        if (!request) {
          return
        }
        this.#pending.delete(response.id)
        clearTimeout(request.timer)
        if (response.ok === true) {
          request.resolve(response)
          return
        }
        const error = new Error(
          typeof response.error === 'string' ? response.error : 'native input helper rejected the command',
        )
        error.code = typeof response.error === 'string' ? response.error : 'native_input_failed'
        error.response = response
        request.reject(error)
      })
      return this
    }).catch((error) => {
      this.#startPromise = null
      throw error
    })
    const started = await this.#startPromise
    if (this.#child && this.#child.exitCode === null) {
      this.#startPromise = null
    }
    return started
  }

  #failAll(error) {
    for (const request of this.#pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    this.#pending.clear()
  }

  async request(command, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {
    if (!command || typeof command !== 'object' || !NATIVE_COMMAND_TYPES.has(command.type)) {
      throw new TypeError('unsupported native input command')
    }
    await this.start()
    if (!this.#child || this.#child.exitCode !== null || !this.#child.stdin?.writable) {
      throw new Error(`native input helper is not running${this.#stderr ? `: ${this.#stderr.trim()}` : ''}`)
    }
    const id = this.#nextId
    this.#nextId += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`native input helper timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { resolve, reject, timer })
      try {
        this.#child.stdin.write(`${JSON.stringify({ id, ...command })}\n`)
      } catch (error) {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(error)
      }
    })
  }

  async getPermissions() {
    const response = await this.request({ type: 'permissions' })
    return {
      accessibility: response.accessibility === true,
      screenRecordingHelper: response.screenRecordingHelper === true,
    }
  }

  async promptAccessibility() {
    const response = await this.request({ type: 'promptAccessibility' })
    return {
      accessibility: response.accessibility === true,
      screenRecordingHelper: response.screenRecordingHelper === true,
    }
  }

  async inject(nativeCommand) {
    if (!nativeCommand || typeof nativeCommand !== 'object') {
      throw new TypeError('native input command is required')
    }
    return this.request(nativeCommand)
  }

  stop() {
    const child = this.#child
    this.#child = null
    try {
      this.#readline?.close()
    } catch {
      // Readline may already be closed.
    }
    this.#readline = null
    this.#failAll(new Error('native input helper stopped'))
    if (child && child.exitCode === null) {
      try {
        child.stdin?.end()
        child.kill()
      } catch {
        // Child may already be exiting.
      }
    }
  }
}
