// [INPUT]: Driver/platform capabilities, display layouts, and Computer tool call contexts.
// [OUTPUT]: Driver contract plus structured driver errors consumed by the worker host-computer controller.
// [POS]: Worker host-computer driver abstraction (fake driver for CI/dev; native drivers arrive via P1.3 sidecar).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerActionEvent,
  ComputerCursorInfo,
  ComputerDisplayLayout,
  ComputerHostCapabilities,
  ComputerPermissionsSnapshot,
  ComputerToolErrorCode,
  ComputerToolResult,
  ComputerWindowInfo,
} from '@shared/types'

export class HostComputerDriverError extends Error {
  code: ComputerToolErrorCode
  details?: Record<string, unknown>
  partial?: boolean

  constructor(code: ComputerToolErrorCode, message: string, options: { details?: Record<string, unknown>; partial?: boolean } = {}) {
    super(message)
    this.name = 'HostComputerDriverError'
    this.code = code
    this.details = options.details
    this.partial = options.partial
  }
}

export type HostComputerScreenshotRequest = {
  display: ComputerDisplayLayout
  format: 'jpeg' | 'webp' | 'png'
  quality: number
  maxLongEdge: number
  region?: { x: number; y: number; width: number; height: number }
}

export type HostComputerScreenshotResult = {
  imageBase64: string
  mimeType: 'image/jpeg' | 'image/webp' | 'image/png'
  imageWidth: number
  imageHeight: number
  format: 'jpeg' | 'webp' | 'png'
  quality: number
}

export type HostComputerClickRequest = {
  x: number
  y: number
  displayId?: string
  button: 'left' | 'right' | 'middle'
  clickCount: number
  modifiers?: string[]
}

export type HostComputerTypeRequest = {
  text: string
  intervalMs?: number
  submit?: boolean
  signal?: AbortSignal
}

export type HostComputerKeyRequest = {
  key: string
  modifiers?: string[]
}

export type HostComputerScrollRequest = {
  x: number
  y: number
  displayId?: string
  deltaX: number
  deltaY: number
}

export type HostComputerLaunchAppRequest = {
  app?: string
  file?: string
  args?: string[]
  waitForWindowMs?: number
}

export interface HostComputerDriver {
  platform: string
  getCapabilities(): ComputerHostCapabilities
  getDisplayLayouts(): ComputerDisplayLayout[]
  getPermissions(): ComputerPermissionsSnapshot
  getCursor(): ComputerCursorInfo
  listWindows(options?: { includeOffscreen?: boolean }): Promise<ComputerWindowInfo[]>
  getActiveWindow(): Promise<ComputerWindowInfo | null>
  screenshot(request: HostComputerScreenshotRequest): Promise<HostComputerScreenshotResult>
  move(input: { x: number; y: number; displayId?: string }): Promise<{ x: number; y: number; displayId?: string }>
  click(request: HostComputerClickRequest): Promise<{ x: number; y: number; displayId?: string; clickedAt: string }>
  typeText(request: HostComputerTypeRequest): Promise<{ typedChars: number }>
  key(request: HostComputerKeyRequest): Promise<{ key: string; modifiers: string[] }>
  scroll(request: HostComputerScrollRequest): Promise<{ deltaX: number; deltaY: number }>
  launchApp(request: HostComputerLaunchAppRequest): Promise<{ launched: true; pid?: number; window?: ComputerWindowInfo | null; waitedMs: number }>
  releaseAllModifiers(): Promise<void>
  /** Window-scoped accessibility actions (macOS sidecar). Absent on platforms that cannot target one window precisely. */
  windowAccessibility?: import('./window-accessibility').HostComputerWindowAccessibility
  dispose?(): void
}

export type HostComputerRuntimeResult = {
  ok: boolean
  actionId: string
  result?: ComputerToolResult
  error?: {
    code: ComputerToolErrorCode
    message: string
    retryable?: boolean
    details?: Record<string, unknown>
  }
  events?: ComputerActionEvent[]
}
