// [INPUT]: macOS host sidecar command protocol, display/permission/window snapshots, and normalized desktop input events.
// [OUTPUT]: HostDriver that launches the wemux-host-darwin sidecar with a random local IPC token and adapts NDJSON frames/commands/window metadata.
// [POS]: Worker-side darwin native driver boundary; ScreenCaptureKit/VideoToolbox/CGEvent work lives in the sidecar binary. Standalone workers never compile the sidecar at runtime and fail closed with an explicit missing-binary detail.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type {
  ComputerDisplayInfo,
  ComputerEncoder,
  ComputerHostCapabilities,
  ComputerWindowInfo,
  DesktopInputEvent,
  DesktopSessionConfig,
} from '@shared/types'
import { COMPUTER_DESKTOP_PROTOCOL_VERSION } from '@shared/types'
import { normalizeWindowSnapshotElements, resolveWindowSnapshotLimits } from '@shared/computer-window'
import type { ComputerRect } from '@shared/types'
import { normalizeHostPermissionSnapshot } from '../host-permissions'
import { buildMacKeyFlags, resolveMacKeyCode } from './mac-keymap'
import type {
  HostDriver,
  HostDriverCaptureCallbacks,
  HostDriverInjectResult,
  HostPermissionName,
  HostPermissionSnapshot,
  HostWindowAXActRequest,
  HostWindowAXActResponse,
  HostWindowAXReadRequest,
  HostWindowAXReadResponse,
} from './types'

export const HOST_DARWIN_SIDECAR_BINARY_NAME = 'wemux-host-darwin'
export const HOST_DARWIN_SIDECAR_PROTOCOL_VERSION = 'wemux-host-darwin.v1'
export const HOST_DARWIN_SIDECAR_MISSING_DETAIL = [
  'wemux-host-darwin sidecar is not available to this worker.',
  'Standalone npm/installer workers do not bundle the macOS sidecar and never compile it at runtime.',
  'Build it from a source checkout with `pnpm build:host-native`, set WEMUX_HOST_NATIVE_BINARY,',
  'or place the binary at ~/.wemux/node/cache/host-native/wemux-host-darwin.',
  'The desktop app injects its packaged sidecar through WEMUX_HOST_NATIVE_BINARY.',
  'Computer host stays fail-closed until the sidecar is present.',
].join(' ')

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000

export interface ResolveHostNativeBinaryParams {
  platform?: NodeJS.Platform
  arch?: string
  env?: NodeJS.ProcessEnv
  exists?: (filePath: string) => boolean
  homedir?: string
}

export const describeMissingHostDarwinSidecar = (params: ResolveHostNativeBinaryParams = {}): string => {
  const platform = params.platform ?? process.platform
  if (platform !== 'darwin') {
    return `darwin sidecar is not supported on ${platform}`
  }
  const env = params.env ?? process.env
  const explicitBinary = env.WEMUX_HOST_NATIVE_BINARY?.trim()
  if (explicitBinary) {
    return `WEMUX_HOST_NATIVE_BINARY is set to ${explicitBinary} but that file is missing. ${HOST_DARWIN_SIDECAR_MISSING_DETAIL}`
  }
  const explicitDirectory = env.WEMUX_HOST_NATIVE_DIR?.trim()
  if (explicitDirectory) {
    return `WEMUX_HOST_NATIVE_DIR is set to ${explicitDirectory} but ${HOST_DARWIN_SIDECAR_BINARY_NAME} is missing there. ${HOST_DARWIN_SIDECAR_MISSING_DETAIL}`
  }
  return HOST_DARWIN_SIDECAR_MISSING_DETAIL
}

export const resolveHostNativeBinaryPath = (params: ResolveHostNativeBinaryParams = {}): string | null => {
  const platform = params.platform ?? process.platform
  if (platform !== 'darwin') {
    return null
  }
  const env = params.env ?? process.env
  const exists = params.exists ?? existsSync
  const homedir = params.homedir ?? os.homedir()
  const arch = params.arch ?? process.arch

  const explicitBinary = env.WEMUX_HOST_NATIVE_BINARY?.trim()
  if (explicitBinary) {
    const resolved = path.resolve(explicitBinary)
    return exists(resolved) ? resolved : null
  }
  const explicitDirectory = env.WEMUX_HOST_NATIVE_DIR?.trim()
  if (explicitDirectory) {
    const resolved = path.resolve(explicitDirectory, HOST_DARWIN_SIDECAR_BINARY_NAME)
    return exists(resolved) ? resolved : null
  }

  const archCandidates = arch === 'arm64' || arch === 'x64'
    ? [
        path.resolve(moduleDirectory, '../../../native/host-darwin/build', arch, HOST_DARWIN_SIDECAR_BINARY_NAME),
        path.resolve(process.cwd(), 'apps/worker/native/host-darwin/build', arch, HOST_DARWIN_SIDECAR_BINARY_NAME),
      ]
    : []
  const candidates = [
    ...archCandidates,
    path.resolve(moduleDirectory, '../../../native/host-darwin/build', HOST_DARWIN_SIDECAR_BINARY_NAME),
    path.resolve(process.cwd(), 'apps/worker/native/host-darwin/build', HOST_DARWIN_SIDECAR_BINARY_NAME),
    path.join(homedir, '.wemux-dev', 'node', 'cache', 'host-native', HOST_DARWIN_SIDECAR_BINARY_NAME),
    path.join(homedir, '.wemux', 'node', 'cache', 'host-native', HOST_DARWIN_SIDECAR_BINARY_NAME),
  ]
  return candidates.find((candidate) => exists(candidate)) ?? null
}

export const buildFailClosedDarwinCapabilities = (params: {
  hostVersion: string
  reason?: string
  platform?: NodeJS.Platform
}): ComputerHostCapabilities => ({
  protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
  os: {
    family: 'macos',
    version: os.release(),
    arch: process.arch,
  },
  screen: {
    available: false,
    permission: 'unknown',
    displays: [],
    encoders: [],
    maxFps: 15,
  },
  input: {
    available: false,
    permission: 'unknown',
    methods: [],
    secureDesktopUnsupported: false,
  },
  hostVersion: params.hostVersion,
})

interface SidecarResponse extends Record<string, unknown> {
  id?: number
  ok?: boolean
  error?: string
  message?: string
}

interface PendingRequest {
  resolve: (response: SidecarResponse) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface DarwinSidecarDriverOptions {
  binaryPath?: string
  spawnArgs?: string[]
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  spawnImpl?: typeof spawn
  requestTimeoutMs?: number
  now?: () => number
  exists?: (filePath: string) => boolean
  onLog?: (message: string, details?: Record<string, unknown>) => void
}

const sidecarError = (code: string, message?: string) => {
  const error = new Error(message || code) as Error & { code?: string }
  error.code = code
  return error
}

const normalizeDisplays = (value: unknown): ComputerDisplayInfo[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const displays: ComputerDisplayInfo[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    if (
      typeof record.id !== 'string'
      || typeof record.width !== 'number'
      || typeof record.height !== 'number'
      || typeof record.scale !== 'number'
      || !Number.isFinite(record.width)
      || !Number.isFinite(record.height)
      || !Number.isFinite(record.scale)
      || record.width <= 0
      || record.height <= 0
      || record.scale <= 0
    ) {
      continue
    }
    displays.push({
      id: record.id,
      width: Math.round(record.width),
      height: Math.round(record.height),
      scale: record.scale,
      primary: record.primary === true,
    })
  }
  return displays
}

const normalizeEncoders = (value: unknown): ComputerEncoder[] => {
  if (!Array.isArray(value)) {
    return ['h264', 'jpeg']
  }
  const encoders = value.filter((item): item is ComputerEncoder => item === 'h264' || item === 'jpeg')
  return encoders.length > 0 ? encoders : ['h264', 'jpeg']
}

const normalizeOptionalText = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

export const normalizeSidecarWindowInfo = (value: unknown): ComputerWindowInfo | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const rawWindowId = typeof record.windowId === 'number' && Number.isFinite(record.windowId)
    ? String(Math.round(record.windowId))
    : normalizeOptionalText(record.windowId)
  if (!rawWindowId) {
    return null
  }
  const boundsRecord = record.bounds && typeof record.bounds === 'object' && !Array.isArray(record.bounds)
    ? record.bounds as Record<string, unknown>
    : null
  const x = typeof boundsRecord?.x === 'number' && Number.isFinite(boundsRecord.x) ? boundsRecord.x : null
  const y = typeof boundsRecord?.y === 'number' && Number.isFinite(boundsRecord.y) ? boundsRecord.y : null
  const width = typeof boundsRecord?.width === 'number' && Number.isFinite(boundsRecord.width) ? boundsRecord.width : null
  const height = typeof boundsRecord?.height === 'number' && Number.isFinite(boundsRecord.height) ? boundsRecord.height : null
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
    return null
  }
  const appName = normalizeOptionalText(record.appName) ?? normalizeOptionalText(record.bundleId) ?? 'Unknown'
  const bundleId = normalizeOptionalText(record.bundleId)
  const displayId = normalizeOptionalText(record.displayId)
  return {
    windowId: rawWindowId,
    appName,
    ...(bundleId ? { bundleId } : {}),
    title: typeof record.title === 'string' ? record.title : '',
    bounds: { x, y, width, height },
    ...(displayId ? { displayId } : {}),
    isActive: record.isActive === true,
    isOnScreen: record.isOnScreen === true,
  }
}

const normalizeSidecarWindows = (value: unknown): ComputerWindowInfo[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const windows: ComputerWindowInfo[] = []
  for (const item of value) {
    const normalized = normalizeSidecarWindowInfo(item)
    if (normalized) {
      windows.push(normalized)
    }
  }
  return windows
}

const decodeBase64Payload = (value: unknown): Uint8Array | null => {
  if (typeof value !== 'string' || value.length === 0) {
    return null
  }
  try {
    return new Uint8Array(Buffer.from(value, 'base64'))
  } catch {
    return null
  }
}

export class DarwinSidecarDriver implements HostDriver {
  readonly name = 'darwin-sidecar'
  private readonly options: DarwinSidecarDriverOptions
  private readonly platform: NodeJS.Platform
  private binaryPath: string | null | undefined
  private child: ChildProcessWithoutNullStreams | null = null
  private stdoutReader: Interface | null = null
  private stderrTail = ''
  private token = ''
  private nextRequestId = 1
  private pending = new Map<number, PendingRequest>()
  private startPromise: Promise<void> | null = null
  private disposed = false
  private callbacks: HostDriverCaptureCallbacks | null = null
  private currentConfig: DesktopSessionConfig | null = null
  private cachedDisplays: ComputerDisplayInfo[] = []
  private cachedEncoders: ComputerEncoder[] = ['h264', 'jpeg']
  private cachedPermissions: HostPermissionSnapshot = {
    screenRecording: 'unknown',
    accessibility: 'unknown',
  }
  private selectedDisplayId: string | undefined
  private capturing = false

  constructor(options: DarwinSidecarDriverOptions = {}) {
    this.options = options
    this.platform = options.platform ?? process.platform
  }

  private resolveBinaryPath() {
    if (this.binaryPath !== undefined) {
      return this.binaryPath
    }
    if (this.options.binaryPath) {
      const exists = this.options.exists ?? existsSync
      this.binaryPath = exists(this.options.binaryPath) ? this.options.binaryPath : null
      return this.binaryPath
    }
    this.binaryPath = resolveHostNativeBinaryPath({
      platform: this.platform,
      env: this.options.env,
      exists: this.options.exists,
    })
    return this.binaryPath
  }

  isAvailable() {
    return this.platform === 'darwin' && Boolean(this.resolveBinaryPath())
  }

  getDetail() {
    if (this.platform !== 'darwin') {
      return `darwin sidecar is not supported on ${this.platform}`
    }
    const binary = this.resolveBinaryPath()
    return binary ?? describeMissingHostDarwinSidecar({
      platform: this.platform,
      env: this.options.env,
    })
  }

  private log(message: string, details?: Record<string, unknown>) {
    this.options.onLog?.(message, details)
  }

  private timeoutMs() {
    return this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  private rejectAllPending(error: Error) {
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer)
      request.reject(error)
      this.pending.delete(id)
    }
  }

  private handleSidecarLine(line: string) {
    const trimmed = line.trim()
    if (!trimmed) {
      return
    }
    let parsed: SidecarResponse
    try {
      parsed = JSON.parse(trimmed) as SidecarResponse
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') {
      return
    }
    if (typeof parsed.id === 'number') {
      const pending = this.pending.get(parsed.id)
      if (!pending) {
        return
      }
      this.pending.delete(parsed.id)
      clearTimeout(pending.timer)
      if (parsed.ok === true) {
        pending.resolve(parsed)
      } else {
        const code = typeof parsed.error === 'string' ? parsed.error : 'sidecar_command_failed'
        const error = sidecarError(code, typeof parsed.message === 'string' ? parsed.message : code) as Error & {
          response?: SidecarResponse
          executed?: boolean
        }
        error.response = parsed
        if (parsed.executed === true) {
          error.executed = true
        }
        pending.reject(error)
      }
      return
    }
    if (parsed.type === 'event' && typeof parsed.event === 'string') {
      this.handleSidecarEvent(parsed)
    }
  }

  private handleSidecarEvent(event: SidecarResponse) {
    if (event.event === 'frame') {
      const payload = decodeBase64Payload(event.dataBase64)
      if (!payload || payload.byteLength === 0) {
        return
      }
      const header = event.header && typeof event.header === 'object'
        ? event.header as Record<string, unknown>
        : {}
      const codec = header.codec === 'h264' ? 'h264' : 'jpeg'
      const width = typeof header.width === 'number' && Number.isFinite(header.width) ? Math.round(header.width) : 0
      const height = typeof header.height === 'number' && Number.isFinite(header.height) ? Math.round(header.height) : 0
      if (width <= 0 || height <= 0) {
        return
      }
      const tsMs = typeof header.tsMs === 'number' && Number.isFinite(header.tsMs)
        ? header.tsMs
        : this.options.now?.() ?? Date.now()
      this.callbacks?.onFrame({
        codec,
        keyframe: header.keyframe === true,
        tsMs,
        width,
        height,
        ...(typeof header.displayId === 'string' && header.displayId.trim() ? { displayId: header.displayId.trim() } : {}),
        payload,
      })
      return
    }
    if (event.event === 'captureStatus') {
      const status = event.status === 'error' ? 'error' : event.status === 'stopped' ? 'stopped' : 'capturing'
      const permissions = event.permissions && typeof event.permissions === 'object'
        ? normalizeHostPermissionSnapshot(event.permissions as Partial<HostPermissionSnapshot>)
        : undefined
      const displays = event.displays ? normalizeDisplays(event.displays) : undefined
      const activeDisplayId = normalizeOptionalText(event.displayId)
      const error = event.error && typeof event.error === 'object'
        ? event.error as { code?: unknown; message?: unknown }
        : undefined
      if (permissions) {
        this.cachedPermissions = permissions
      }
      if (displays) {
        this.cachedDisplays = displays
      }
      if (activeDisplayId) {
        this.selectedDisplayId = activeDisplayId
      }
      if (status !== 'capturing') {
        this.capturing = false
      }
      this.callbacks?.onStatus?.({
        status,
        ...(permissions ? { permissions } : {}),
        ...(displays ? { displays } : {}),
        ...(activeDisplayId ? { activeDisplayId } : {}),
        ...(status === 'error'
          ? {
              error: {
                code: typeof error?.code === 'string' ? error.code : 'capture_error',
                message: typeof error?.message === 'string' ? error.message : 'sidecar capture error',
              },
            }
          : {}),
      })
      return
    }
    if (event.event === 'permissions') {
      this.cachedPermissions = normalizeHostPermissionSnapshot(event as Partial<HostPermissionSnapshot>)
    }
  }

  private async ensureStarted() {
    if (this.disposed) {
      throw sidecarError('driver_disposed', 'darwin host sidecar driver is disposed')
    }
    if (this.child && this.child.exitCode === null) {
      return
    }
    if (this.startPromise) {
      return this.startPromise
    }
    const binaryPath = this.resolveBinaryPath()
    if (!binaryPath) {
      throw sidecarError('sidecar_unavailable', this.getDetail() ?? 'sidecar unavailable')
    }
    this.startPromise = Promise.resolve().then(() => {
      const token = randomBytes(24).toString('hex')
      this.token = token
      const spawnImpl = this.options.spawnImpl ?? spawn
      const child = spawnImpl(binaryPath, this.options.spawnArgs ?? [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          ...this.options.env,
          WEMUX_HOST_NATIVE_TOKEN: token,
        },
      }) as ChildProcessWithoutNullStreams
      this.child = child
      this.stderrTail = ''
      child.stderr?.on('data', (chunk) => {
        this.stderrTail = `${this.stderrTail}${String(chunk)}`.slice(-2000)
      })
      child.once('error', (error) => {
        if (this.child === child) {
          this.child = null
          this.startPromise = null
        }
        this.rejectAllPending(sidecarError('sidecar_spawn_failed', error.message))
        this.callbacks?.onStatus?.({
          status: 'error',
          error: { code: 'sidecar_spawn_failed', message: error.message },
        })
      })
      child.once('exit', (code, signal) => {
        if (this.child === child) {
          this.child = null
        }
        this.startPromise = null
        this.capturing = false
        try {
          this.stdoutReader?.close()
        } catch {
          // Reader may already be closed.
        }
        this.stdoutReader = null
        const detail = this.stderrTail.trim()
        this.rejectAllPending(sidecarError(
          'sidecar_exited',
          `sidecar exited (${code ?? signal ?? 'unknown'})${detail ? `: ${detail}` : ''}`,
        ))
        if (!this.disposed) {
          this.callbacks?.onStatus?.({
            status: 'error',
            error: {
              code: 'sidecar_exited',
              message: `sidecar exited (${code ?? signal ?? 'unknown'})`,
            },
          })
        }
      })
      const reader = createInterface({ input: child.stdout })
      this.stdoutReader = reader
      reader.on('line', (line) => this.handleSidecarLine(line))
      return Promise.resolve()
    }).catch((error) => {
      this.startPromise = null
      throw error
    })
    await this.startPromise
    if (this.child && this.child.exitCode === null) {
      this.startPromise = null
    }
  }

  private async request<T extends SidecarResponse = SidecarResponse>(
    command: Record<string, unknown>,
    timeoutMs = this.timeoutMs(),
  ): Promise<T> {
    await this.ensureStarted()
    const child = this.child
    if (!child || child.exitCode !== null || !child.stdin?.writable) {
      throw sidecarError('sidecar_not_running', `darwin host sidecar is not running${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`)
    }
    const id = this.nextRequestId
    this.nextRequestId += 1
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(sidecarError('sidecar_timeout', `sidecar command ${String(command.type)} timed out`))
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        resolve: (response) => resolve(response as T),
        reject,
        timer,
      })
      try {
        child.stdin.write(`${JSON.stringify({ id, token: this.token, ...command })}\n`)
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : sidecarError('sidecar_write_failed', String(error)))
      }
    })
  }

  private async refreshHello() {
    const hello = await this.request<SidecarResponse & Record<string, unknown>>({ type: 'hello' })
    const permissions = normalizeHostPermissionSnapshot(hello as Partial<HostPermissionSnapshot>)
    this.cachedPermissions = permissions
    this.cachedDisplays = normalizeDisplays(hello.displays)
    this.cachedEncoders = normalizeEncoders(hello.encoders)
    return {
      permissions,
      displays: this.cachedDisplays,
      encoders: this.cachedEncoders,
    }
  }

  async getCapabilities(params: { hostVersion: string }): Promise<ComputerHostCapabilities> {
    if (!this.isAvailable()) {
      return buildFailClosedDarwinCapabilities({ hostVersion: params.hostVersion })
    }
    let permissions = this.cachedPermissions
    let displays = this.cachedDisplays
    let encoders = this.cachedEncoders
    try {
      const hello = await this.refreshHello()
      permissions = hello.permissions
      displays = hello.displays
      encoders = hello.encoders
    } catch (error) {
      this.log('sidecar hello failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      return buildFailClosedDarwinCapabilities({ hostVersion: params.hostVersion })
    }
    const screenAvailable = permissions.screenRecording === 'granted' && displays.length > 0
    const inputAvailable = permissions.accessibility === 'granted'
    return {
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      os: {
        family: 'macos',
        version: os.release(),
        arch: process.arch,
      },
      screen: {
        available: screenAvailable,
        permission: permissions.screenRecording,
        displays,
        encoders,
        maxFps: 30,
      },
      input: {
        available: inputAvailable,
        permission: permissions.accessibility,
        methods: ['pointer', 'keyboard', 'text'],
        secureDesktopUnsupported: false,
      },
      hostVersion: params.hostVersion,
    }
  }

  async probePermissions(): Promise<HostPermissionSnapshot> {
    if (!this.isAvailable()) {
      return { screenRecording: 'unknown', accessibility: 'unknown' }
    }
    try {
      const permissions = await this.request<SidecarResponse & Record<string, unknown>>({ type: 'permissions' })
      this.cachedPermissions = normalizeHostPermissionSnapshot(permissions as Partial<HostPermissionSnapshot>)
      return { ...this.cachedPermissions }
    } catch (error) {
      this.log('sidecar permissions probe failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      return { ...this.cachedPermissions }
    }
  }

  async promptPermission(permission: HostPermissionName): Promise<HostPermissionSnapshot> {
    if (!this.isAvailable()) {
      return { screenRecording: 'unknown', accessibility: 'unknown' }
    }
    const commandType = permission === 'screenRecording' ? 'promptScreenRecording' : 'promptAccessibility'
    try {
      const response = await this.request<SidecarResponse & Record<string, unknown>>(
        { type: commandType },
        Math.max(10_000, this.timeoutMs()),
      )
      this.cachedPermissions = normalizeHostPermissionSnapshot(response as Partial<HostPermissionSnapshot>)
      return { ...this.cachedPermissions }
    } catch (error) {
      this.log('sidecar permission prompt failed', {
        permission,
        error: error instanceof Error ? error.message : String(error),
      })
      return this.probePermissions()
    }
  }

  async listWindows(options: { includeOffscreen?: boolean } = {}): Promise<ComputerWindowInfo[]> {
    if (!this.isAvailable()) {
      return []
    }
    const response = await this.request<SidecarResponse & { windows?: unknown }>({
      type: 'windows',
      includeOffscreen: options.includeOffscreen === true,
    })
    return normalizeSidecarWindows(response.windows)
  }

  async getActiveWindow(): Promise<ComputerWindowInfo | null> {
    if (!this.isAvailable()) {
      return null
    }
    const response = await this.request<SidecarResponse & { window?: unknown }>({ type: 'activeWindow' })
    return normalizeSidecarWindowInfo(response.window)
  }

  async readWindowAX(request: HostWindowAXReadRequest): Promise<HostWindowAXReadResponse> {
    if (!this.isAvailable()) {
      throw sidecarError('sidecar_unavailable', this.getDetail() ?? HOST_DARWIN_SIDECAR_MISSING_DETAIL)
    }
    const limits = resolveWindowSnapshotLimits({ maxDepth: request.maxDepth, maxElements: request.maxElements })
    const response = await this.request<SidecarResponse & Record<string, unknown>>({
      type: 'readWindowAX',
      windowId: request.windowId,
      maxDepth: limits.maxDepth,
      maxElements: limits.maxElements,
    })
    const window = normalizeSidecarWindowInfo(response.window)
    const snapshotId = typeof response.snapshotId === 'string' ? response.snapshotId.trim() : ''
    if (!window || !snapshotId) {
      throw sidecarError('invalid_response', 'sidecar readWindowAX returned an invalid window or snapshot id')
    }
    const elements = normalizeWindowSnapshotElements(response.elements)
    const elementCount = typeof response.elementCount === 'number' && Number.isFinite(response.elementCount)
      ? Math.max(elements.length, Math.round(response.elementCount))
      : elements.length
    return {
      window,
      snapshotId,
      elements,
      elementCount,
      truncated: response.truncated === true || elements.length < elementCount,
      limits,
    }
  }

  async actWindowAX(request: HostWindowAXActRequest): Promise<HostWindowAXActResponse> {
    if (!this.isAvailable()) {
      throw sidecarError('sidecar_unavailable', this.getDetail() ?? HOST_DARWIN_SIDECAR_MISSING_DETAIL)
    }
    // Longer timeout: the sidecar waits briefly for the app to settle, then re-reads the target window.
    const response = await this.request<SidecarResponse & Record<string, unknown>>({
      type: 'actWindowAX',
      windowId: request.windowId,
      snapshotId: request.snapshotId,
      ref: request.ref,
      action: request.action,
      ...(request.action === 'set_text' ? { text: request.text ?? '' } : {}),
    }, Math.max(8_000, this.timeoutMs()))
    const window = normalizeSidecarWindowInfo(response.window)
    const snapshotId = typeof response.snapshotId === 'string' ? response.snapshotId.trim() : ''
    const ref = typeof response.ref === 'string' ? response.ref.trim() : ''
    const action = response.action === 'set_text' ? 'set_text' : response.action === 'press' ? 'press' : null
    if (!window || !snapshotId || !ref || !action) {
      throw sidecarError('invalid_response', 'sidecar actWindowAX returned an invalid result envelope')
    }
    const elementRecord = response.element && typeof response.element === 'object' && !Array.isArray(response.element)
      ? response.element as Record<string, unknown>
      : {}
    const elementRole = typeof elementRecord.role === 'string' && elementRecord.role.trim() ? elementRecord.role.trim() : 'AXUnknown'
    const elementBounds = elementRecord.bounds && typeof elementRecord.bounds === 'object' && !Array.isArray(elementRecord.bounds)
      ? elementRecord.bounds as Record<string, unknown>
      : null
    const bounds: ComputerRect | undefined = elementBounds
      && typeof elementBounds.x === 'number' && typeof elementBounds.y === 'number'
      && typeof elementBounds.width === 'number' && typeof elementBounds.height === 'number'
      && elementBounds.width > 0 && elementBounds.height > 0
      ? { x: elementBounds.x, y: elementBounds.y, width: elementBounds.width, height: elementBounds.height }
      : undefined
    const before = response.before && typeof response.before === 'object'
      ? normalizeWindowSnapshotElements((response.before as Record<string, unknown>).elements)
      : []
    const after = response.after && typeof response.after === 'object'
      ? normalizeWindowSnapshotElements((response.after as Record<string, unknown>).elements)
      : []
    return {
      window,
      snapshotId,
      ref,
      action,
      element: { ref, role: elementRole, ...(bounds ? { bounds } : {}) },
      before: { elements: before },
      after: { elements: after },
    }
  }

  private serializeConfig(config: DesktopSessionConfig) {
    return {
      codec: config.codec === 'jpeg' ? 'jpeg' : 'h264',
      maxFps: Math.max(1, Math.round(config.maxFps)),
      maxBitrateKbps: Math.max(100, Math.round(config.maxBitrateKbps)),
      maxWidth: Math.max(64, Math.round(config.maxWidth)),
      maxHeight: Math.max(64, Math.round(config.maxHeight)),
    }
  }

  async startCapture(
    callbacks: HostDriverCaptureCallbacks,
    config: DesktopSessionConfig,
    options?: { displayId?: string },
  ) {
    if (!this.isAvailable()) {
      throw sidecarError('sidecar_unavailable', this.getDetail() ?? HOST_DARWIN_SIDECAR_MISSING_DETAIL)
    }
    this.callbacks = callbacks
    this.currentConfig = { ...config }
    if (options?.displayId) {
      this.selectedDisplayId = options.displayId
    }
    await this.request({
      type: 'startCapture',
      config: this.serializeConfig(config),
      ...(this.selectedDisplayId ? { displayId: this.selectedDisplayId } : {}),
    }, 8_000)
    this.capturing = true
  }

  async configure(config: DesktopSessionConfig, options?: { displayId?: string }) {
    if (!this.isAvailable()) {
      throw sidecarError('sidecar_unavailable', this.getDetail() ?? HOST_DARWIN_SIDECAR_MISSING_DETAIL)
    }
    this.currentConfig = { ...config }
    if (options?.displayId) {
      this.selectedDisplayId = options.displayId
    }
    await this.request({
      type: 'configure',
      config: this.serializeConfig(config),
      ...(this.selectedDisplayId ? { displayId: this.selectedDisplayId } : {}),
    })
  }

  async stopCapture() {
    if (!this.child || this.child.exitCode !== null) {
      this.capturing = false
      return
    }
    try {
      await this.request({ type: 'stopCapture' }, 2_000)
    } catch (error) {
      this.log('sidecar stopCapture failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      this.capturing = false
    }
  }

  private mapInputEvent(event: DesktopInputEvent): Record<string, unknown> | null {
    if (event.kind === 'pointer.move') {
      return {
        type: 'input',
        input: {
          kind: 'pointer.move',
          x: event.x,
          y: event.y,
          ...(event.displayId ? { displayId: event.displayId } : {}),
        },
      }
    }
    if (event.kind === 'pointer.button') {
      return {
        type: 'input',
        input: {
          kind: 'pointer.button',
          x: event.x,
          y: event.y,
          button: event.button,
          action: event.action,
          ...(event.displayId ? { displayId: event.displayId } : {}),
        },
      }
    }
    if (event.kind === 'pointer.wheel') {
      return {
        type: 'input',
        input: {
          kind: 'pointer.wheel',
          x: event.x,
          y: event.y,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          ...(event.displayId ? { displayId: event.displayId } : {}),
        },
      }
    }
    if (event.kind === 'key.down' || event.kind === 'key.up') {
      const keyCode = resolveMacKeyCode(event.code)
      if (keyCode === null) {
        return null
      }
      return {
        type: 'input',
        input: {
          kind: 'key',
          action: event.kind === 'key.down' ? 'down' : 'up',
          keyCode,
          flags: buildMacKeyFlags(event.modifiers),
        },
      }
    }
    if (event.kind === 'text') {
      return {
        type: 'input',
        input: {
          kind: 'text',
          text: event.text,
        },
      }
    }
    return null
  }

  async injectInput(event: DesktopInputEvent): Promise<HostDriverInjectResult> {
    if (!this.isAvailable()) {
      return { ok: false, reason: 'input_unavailable', message: this.getDetail() ?? HOST_DARWIN_SIDECAR_MISSING_DETAIL }
    }
    const command = this.mapInputEvent(event)
    if (!command) {
      return { ok: false, reason: 'unsupported_event', message: 'unsupported_key_code' }
    }
    try {
      await this.request(command, 2_500)
      return { ok: true }
    } catch (error) {
      const code = error instanceof Error && typeof (error as unknown as { code?: unknown }).code === 'string'
        ? (error as unknown as { code: string }).code
        : 'input_failed'
      if (code === 'accessibility_not_trusted' || code === 'input_unavailable') {
        return { ok: false, reason: 'input_unavailable', message: code }
      }
      if (code === 'invalid_key_code' || code === 'invalid_coordinates' || code === 'unsupported_display') {
        return { ok: false, reason: 'unsupported_event', message: code }
      }
      return { ok: false, reason: 'injection_failed', message: code }
    }
  }

  async releaseAllInput() {
    if (!this.child || this.child.exitCode !== null) {
      return
    }
    try {
      await this.request({ type: 'releaseAllInput' }, 2_000)
    } catch (error) {
      this.log('sidecar releaseAllInput failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  async dispose() {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.capturing = false
    this.callbacks = null
    const child = this.child
    this.child = null
    this.rejectAllPending(sidecarError('driver_disposed', 'darwin host sidecar driver is disposed'))
    try {
      this.stdoutReader?.close()
    } catch {
      // Reader may already be closed.
    }
    this.stdoutReader = null
    if (child && child.exitCode === null) {
      try {
        child.stdin?.write(`${JSON.stringify({ id: 0, token: this.token, type: 'stop' })}\n`)
        child.stdin?.end()
      } catch {
        // Child may already be exiting.
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGTERM')
          } catch {
            // Ignore already-exited child.
          }
          resolve()
        }, 250)
        timer.unref?.()
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
}

export const createDarwinSidecarDriver = (options: DarwinSidecarDriverOptions = {}) =>
  new DarwinSidecarDriver(options)
