// [INPUT]: Computer host capabilities, desktop session config, captured frames, desktop input events, and window metadata.
// [OUTPUT]: HostDriver contract (including read-only window info) shared by the fake, darwin sidecar, and future win32 platform drivers.
// [POS]: Worker host native-driver abstraction; capture/input side effects stay behind this interface.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerDisplayInfo,
  ComputerHostCapabilities,
  ComputerPermissionState,
  ComputerWindowInfo,
  DesktopCodec,
  DesktopInputEvent,
  DesktopSessionConfig,
} from '@shared/types'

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
  listWindows(options?: { includeOffscreen?: boolean }): Promise<ComputerWindowInfo[]>
  getActiveWindow(): Promise<ComputerWindowInfo | null>
  startCapture(params: HostDriverCaptureCallbacks, config: DesktopSessionConfig): Promise<void>
  configure(config: DesktopSessionConfig): Promise<void>
  stopCapture(): Promise<void>
  injectInput(event: DesktopInputEvent): Promise<HostDriverInjectResult>
  releaseAllInput(): Promise<void>
  dispose(): Promise<void>
}

export interface HostDriverSearchOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  hostVersion: string
}
