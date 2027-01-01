// [INPUT]: Session config, permission/window overrides, and explicit synthetic frame triggers from tests.
// [OUTPUT]: In-memory HostDriver implementation that records input/config/lifecycle calls and serves synthetic window metadata without touching the OS.
// [POS]: CI/test host driver used by WEMUX_HOST_DRIVER=fake and focused host runtime tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerDisplayInfo,
  ComputerHostCapabilities,
  ComputerWindowInfo,
  DesktopInputEvent,
  DesktopSessionConfig,
} from '@shared/types'
import { COMPUTER_DESKTOP_PROTOCOL_VERSION } from '@shared/types'
import type {
  HostDriver,
  HostDriverCaptureCallbacks,
  HostDriverFrame,
  HostDriverInjectResult,
  HostDriverStatusEvent,
  HostPermissionSnapshot,
} from './types'

const FAKE_DISPLAYS: ComputerDisplayInfo[] = [
  { id: 'fake-display-1', width: 1920, height: 1080, scale: 1, primary: true },
]

const JPEG_PAYLOAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const H264_KEYFRAME_PAYLOAD = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1e, 0, 0, 0, 1, 0x68, 0xce, 0, 0, 0, 1, 0x65, 0x88])
const H264_DELTA_PAYLOAD = new Uint8Array([0, 0, 0, 1, 0x41, 0x9a])

export interface FakeHostDriverOptions {
  permissions?: Partial<HostPermissionSnapshot>
  displays?: ComputerDisplayInfo[]
  windows?: ComputerWindowInfo[]
  activeWindow?: ComputerWindowInfo | null
  platform?: NodeJS.Platform
  arch?: string
  osVersion?: string
  available?: boolean
  now?: () => number
}

export class FakeHostDriver implements HostDriver {
  readonly name = 'fake'
  private permissions: HostPermissionSnapshot
  private displays: ComputerDisplayInfo[]
  private readonly windows: ComputerWindowInfo[]
  private readonly activeWindowOverride: ComputerWindowInfo | null | undefined
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly osVersion: string
  private readonly available: boolean
  private readonly now: () => number
  private callbacks: HostDriverCaptureCallbacks | null = null
  private config: DesktopSessionConfig | null = null
  private selectedDisplayId: string | undefined
  private capturing = false
  private frameSeq = 0
  private disposed = false

  readonly startConfigs: DesktopSessionConfig[] = []
  readonly startDisplayIds: Array<string | undefined> = []
  readonly configureCalls: DesktopSessionConfig[] = []
  readonly configureDisplayIds: Array<string | undefined> = []
  readonly injectedEvents: DesktopInputEvent[] = []
  readonly statusEvents: HostDriverStatusEvent[] = []
  releaseAllInputCalls = 0
  stopCaptureCalls = 0

  constructor(options: FakeHostDriverOptions = {}) {
    this.permissions = {
      screenRecording: options.permissions?.screenRecording ?? 'granted',
      accessibility: options.permissions?.accessibility ?? 'granted',
    }
    this.displays = options.displays ?? FAKE_DISPLAYS
    const displayId = this.displays.find((display) => display.primary)?.id ?? this.displays[0]?.id
    this.windows = options.windows ?? [
      {
        windowId: 'fake-window-1',
        appName: 'TextEdit',
        bundleId: 'com.apple.TextEdit',
        title: 'notes.txt',
        bounds: { x: 80, y: 80, width: 900, height: 640 },
        ...(displayId ? { displayId } : {}),
        isActive: true,
        isOnScreen: true,
      },
      {
        windowId: 'fake-window-2',
        appName: 'Safari',
        bundleId: 'com.apple.Safari',
        title: 'Docs',
        bounds: { x: 160, y: 120, width: 1024, height: 720 },
        ...(displayId ? { displayId } : {}),
        isActive: false,
        isOnScreen: true,
      },
      {
        windowId: 'fake-window-3',
        appName: 'Notes',
        bundleId: 'com.apple.Notes',
        title: 'Scratch',
        bounds: { x: 200, y: 160, width: 720, height: 480 },
        ...(displayId ? { displayId } : {}),
        isActive: false,
        isOnScreen: false,
      },
    ]
    this.activeWindowOverride = options.activeWindow
    this.platform = options.platform ?? 'darwin'
    this.arch = options.arch ?? 'arm64'
    this.osVersion = options.osVersion ?? '15.0'
    this.available = options.available ?? true
    this.now = options.now ?? (() => Date.now())
  }

  isAvailable() {
    return this.available
  }

  getDetail() {
    return this.available ? 'fake-driver' : 'fake-driver-unavailable'
  }

  setPermissions(next: Partial<HostPermissionSnapshot>) {
    this.permissions = { ...this.permissions, ...next }
  }

  setDisplays(displays: ComputerDisplayInfo[]) {
    this.displays = displays
  }

  async getCapabilities(params: { hostVersion: string }): Promise<ComputerHostCapabilities> {
    const osFamily = this.platform === 'darwin'
      ? 'macos'
      : this.platform === 'win32'
        ? 'windows'
        : this.platform
    const screenAvailable = this.available && this.permissions.screenRecording === 'granted'
    const inputAvailable = this.available && this.permissions.accessibility === 'granted'
    return {
      protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
      os: { family: osFamily, version: this.osVersion, arch: this.arch },
      screen: {
        available: screenAvailable,
        permission: this.available ? this.permissions.screenRecording : 'denied',
        displays: screenAvailable ? this.displays : [],
        encoders: this.available ? ['h264', 'jpeg'] : [],
        maxFps: this.available ? 30 : 0,
      },
      input: {
        available: inputAvailable,
        permission: this.available ? this.permissions.accessibility : 'denied',
        methods: this.available ? ['pointer', 'keyboard', 'text'] : [],
        secureDesktopUnsupported: this.platform === 'win32',
      },
      hostVersion: params.hostVersion,
    }
  }

  async probePermissions(): Promise<HostPermissionSnapshot> {
    return { ...this.permissions }
  }

  async promptPermission(_permission: 'screenRecording' | 'accessibility'): Promise<HostPermissionSnapshot> {
    return { ...this.permissions }
  }

  async listWindows(options: { includeOffscreen?: boolean } = {}): Promise<ComputerWindowInfo[]> {
    const includeOffscreen = options.includeOffscreen === true
    return this.windows
      .filter((window) => includeOffscreen || window.isOnScreen)
      .map((window) => ({ ...window, bounds: { ...window.bounds } }))
  }

  async getActiveWindow(): Promise<ComputerWindowInfo | null> {
    if (this.activeWindowOverride !== undefined) {
      return this.activeWindowOverride
        ? { ...this.activeWindowOverride, bounds: { ...this.activeWindowOverride.bounds } }
        : null
    }
    const active = this.windows.find((window) => window.isActive) ?? null
    return active ? { ...active, bounds: { ...active.bounds } } : null
  }

  private resolveActiveDisplayId() {
    return this.selectedDisplayId
      ?? this.displays.find((display) => display.primary)?.id
      ?? this.displays[0]?.id
  }

  async startCapture(
    callbacks: HostDriverCaptureCallbacks,
    config: DesktopSessionConfig,
    options?: { displayId?: string },
  ) {
    this.assertNotDisposed()
    if (!this.available) {
      throw new Error('fake host driver is unavailable')
    }
    if (this.permissions.screenRecording !== 'granted') {
      throw new Error('screen_recording_permission_denied')
    }
    this.callbacks = callbacks
    this.config = { ...config }
    this.selectedDisplayId = options?.displayId ?? this.selectedDisplayId
    this.capturing = true
    this.startConfigs.push({ ...config })
    this.startDisplayIds.push(options?.displayId)
    this.emitStatus({ status: 'capturing', ...(this.resolveActiveDisplayId() ? { activeDisplayId: this.resolveActiveDisplayId() } : {}) })
  }

  async configure(config: DesktopSessionConfig, options?: { displayId?: string }) {
    this.assertNotDisposed()
    this.config = { ...config }
    if (options?.displayId) {
      this.selectedDisplayId = options.displayId
    }
    this.configureCalls.push({ ...config })
    this.configureDisplayIds.push(options?.displayId)
    if (!this.capturing && this.available) {
      if (!this.callbacks) {
        throw new Error('fake host driver capture callbacks are not configured')
      }
      this.capturing = true
      this.emitStatus({ status: 'capturing', ...(this.resolveActiveDisplayId() ? { activeDisplayId: this.resolveActiveDisplayId() } : {}) })
      return
    }
    if (this.capturing && options?.displayId) {
      this.emitStatus({ status: 'capturing', activeDisplayId: options.displayId })
    }
  }

  async stopCapture() {
    this.stopCaptureCalls += 1
    if (!this.capturing) {
      return
    }
    this.capturing = false
    this.emitStatus({ status: 'stopped' })
  }

  async injectInput(event: DesktopInputEvent): Promise<HostDriverInjectResult> {
    this.assertNotDisposed()
    if (!this.available || this.permissions.accessibility !== 'granted') {
      return { ok: false, reason: 'input_unavailable', message: 'accessibility_permission_denied' }
    }
    this.injectedEvents.push(event)
    return { ok: true }
  }

  async releaseAllInput() {
    this.releaseAllInputCalls += 1
  }

  async dispose() {
    this.capturing = false
    this.callbacks = null
    this.disposed = true
  }

  /**
   * Publish a synthetic frame. Tests call this explicitly; no timers or OS access.
   */
  emitFrame(overrides: Partial<HostDriverFrame> = {}) {
    if (!this.capturing || !this.callbacks) {
      return false
    }
    const config = this.config
    const codec = overrides.codec ?? config?.codec ?? 'jpeg'
    const keyframe = overrides.keyframe ?? (codec === 'jpeg' ? true : this.frameSeq % 30 === 0)
    const width = Math.max(1, Math.round(overrides.width ?? Math.min(config?.maxWidth ?? 640, 1280)))
    const height = Math.max(1, Math.round(overrides.height ?? Math.min(config?.maxHeight ?? 360, 720)))
    const payload = overrides.payload ?? (codec === 'jpeg'
      ? JPEG_PAYLOAD
      : keyframe
        ? H264_KEYFRAME_PAYLOAD
        : H264_DELTA_PAYLOAD)
    const displayId = overrides.displayId ?? this.selectedDisplayId
    const frame: HostDriverFrame = {
      codec,
      keyframe,
      tsMs: overrides.tsMs ?? this.now(),
      width,
      height,
      ...(displayId ? { displayId } : {}),
      payload,
    }
    this.frameSeq += 1
    this.callbacks.onFrame(frame)
    return true
  }

  private emitStatus(status: HostDriverStatusEvent) {
    this.statusEvents.push(status)
    this.callbacks?.onStatus?.(status)
  }

  private assertNotDisposed() {
    if (this.disposed) {
      throw new Error('fake host driver is disposed')
    }
  }
}

export const createFakeHostDriver = (options: FakeHostDriverOptions = {}) => new FakeHostDriver(options)
