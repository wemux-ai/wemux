// [INPUT]: Computer host capabilities, desktop session config, captured frames, desktop input events, and window metadata.
// [OUTPUT]: HostDriver contract (including read-only window info) shared by the fake, darwin sidecar, and future win32 platform drivers.
// [POS]: Worker host native-driver abstraction; capture/input side effects stay behind this interface.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerDisplayInfo,
  ComputerHostCapabilities,
  ComputerPermissionState,
  ComputerRect,
  ComputerWindowAXElement,
  ComputerWindowInfo,
  ComputerWindowSnapshotLimits,
  DesktopCodec,
  DesktopInputEvent,
  DesktopSessionConfig,
} from '@shared/types'

export interface HostWindowAXReadRequest {
  windowId: string
  maxDepth?: number
  maxElements?: number
}

export interface HostWindowAXReadResponse {
  window: ComputerWindowInfo
  snapshotId: string
  elements: ComputerWindowAXElement[]
  elementCount: number
  truncated: boolean
  limits: ComputerWindowSnapshotLimits
}

export interface HostWindowAXActRequest {
  windowId: string
  snapshotId: string
  ref: string
  action: 'press' | 'set_text'
  text?: string
}

export interface HostWindowAXActResponse {
  window: ComputerWindowInfo
  snapshotId: string
  ref: string
  action: 'press' | 'set_text'
  element: { ref: string; role: string; bounds?: ComputerRect }
  before: { elements: ComputerWindowAXElement[] }
  after: { elements: ComputerWindowAXElement[] }
}

export type HostPermissionName = 'screenRecording' | 'accessibility'

export interface HostPermissionSnapshot {
  screenRecording: ComputerPermissionState
  accessibility: ComputerPermissionState
}

export interface HostDriverFrame {
  codec: DesktopCodec
  keyframe: boolean
  tsMs: number
  width: number
  height: number
  displayId?: string
  payload: Uint8Array
}

export interface HostDriverStatusEvent {
  status: 'capturing' | 'stopped' | 'error'
  permissions?: HostPermissionSnapshot
  displays?: ComputerDisplayInfo[]
  activeDisplayId?: string
  error?: { code: string; message: string }
}

export type HostDriverInjectResult =
  | { ok: true }
  | {
      ok: false
      reason: 'input_unavailable' | 'unsupported_event' | 'injection_failed'
      message?: string
    }

export interface HostDriverCaptureCallbacks {
  onFrame: (frame: HostDriverFrame) => void
  onStatus?: (status: HostDriverStatusEvent) => void
}

export interface HostDriver {
  readonly name: string
  /** True when the native helper/driver is present and can be launched on this host. */
  isAvailable(): boolean
  /** Optional diagnostic detail (for example the resolved sidecar binary path). */
  getDetail?(): string | undefined
  getCapabilities(params: { hostVersion: string }): Promise<ComputerHostCapabilities>
  probePermissions(): Promise<HostPermissionSnapshot>
  /** Optional OS authorization prompt (for example macOS screen recording / accessibility). Never grants silently. */
  promptPermission?(permission: HostPermissionName): Promise<HostPermissionSnapshot>
  listWindows(options?: { includeOffscreen?: boolean }): Promise<ComputerWindowInfo[]>
  getActiveWindow(): Promise<ComputerWindowInfo | null>
  startCapture(
    params: HostDriverCaptureCallbacks,
    config: DesktopSessionConfig,
    options?: { displayId?: string },
  ): Promise<void>
  configure(config: DesktopSessionConfig, options?: { displayId?: string }): Promise<void>
  stopCapture(): Promise<void>
  injectInput(event: DesktopInputEvent): Promise<HostDriverInjectResult>
  releaseAllInput(): Promise<void>
  /** macOS sidecar: window-scoped AX snapshot read (no CGEvent, no pointer move, no focus steal). */
  readWindowAX?(request: HostWindowAXReadRequest): Promise<HostWindowAXReadResponse>
  /** macOS sidecar: one AXPress or value write on an element ref from the latest snapshot, then re-read. */
  actWindowAX?(request: HostWindowAXActRequest): Promise<HostWindowAXActResponse>
  dispose(): Promise<void>
}

export interface HostDriverSearchOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  hostVersion: string
}
