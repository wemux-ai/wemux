// [INPUT]: Synthetic Computer host capabilities and tool requests from the worker controller.
// [OUTPUT]: Deterministic in-memory desktop driver (cursor/input log/windows/apps/synthetic PNG screenshot) for CI and Mac dev proof.
// [POS]: Fake host-computer driver; never touches real OS screen/input permissions.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerCursorInfo,
  ComputerDisplayLayout,
  ComputerHostCapabilities,
  ComputerPermissionsSnapshot,
  ComputerWindowInfo,
} from '@shared/types'
import { buildComputerDisplayLayouts, clampScreenshotRegion, toLogicalPoint } from '@shared/computer-coordinates'
import { buildHostCapabilities } from '../host-capabilities'
import { createFakeWindowAccessibilityDriver } from './fake-window-accessibility'
import { buildScreenshotMeta, computeFittedScreenshotSize } from './screenshot-encoder'
import {
  HostComputerDriverError,
  type HostComputerClickRequest,
  type HostComputerDriver,
  type HostComputerKeyRequest,
  type HostComputerLaunchAppRequest,
  type HostComputerScreenshotRequest,
  type HostComputerScreenshotResult,
  type HostComputerScrollRequest,
  type HostComputerTypeRequest,
} from './types'

// 1x1 transparent PNG. Enough for MCP image content and size-limit tests without native encoders.
const FAKE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export type FakeHostComputerDriver = HostComputerDriver & {
  readonly actions: Array<Record<string, unknown>>
  reset(): void
}

export const createFakeHostComputerDriver = (options: {
  capabilities?: ComputerHostCapabilities
  hostVersion?: string
} = {}): FakeHostComputerDriver => {
  const capabilities = options.capabilities ?? buildHostCapabilities({
    platform: process.platform,
    hostVersion: options.hostVersion ?? '0.0.0-fake',
    driver: 'fake',
  })
  const displays = buildComputerDisplayLayouts(capabilities.screen.displays)
  const primaryDisplay = displays.find((display) => display.primary) ?? displays[0]
  let cursor: ComputerCursorInfo = {
    x: primaryDisplay ? Math.round(primaryDisplay.logicalWidth / 2) : 0,
    y: primaryDisplay ? Math.round(primaryDisplay.logicalHeight / 2) : 0,
    displayId: primaryDisplay?.displayId,
    coordinateSpace: 'logical',
  }
  const actions: Array<Record<string, unknown>> = []
  let windows: ComputerWindowInfo[] = [
    {
      windowId: 'fake-window-1',
      appName: 'TextEdit',
      bundleId: 'com.apple.TextEdit',
      title: 'notes.txt',
      bounds: { x: 80, y: 80, width: 900, height: 640 },
      displayId: primaryDisplay?.displayId,
      isActive: true,
      isOnScreen: true,
    },
    {
      windowId: 'fake-window-2',
      appName: 'Safari',
      bundleId: 'com.apple.Safari',
      title: 'Docs',
      bounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: primaryDisplay?.displayId,
      isActive: false,
      isOnScreen: true,
    },
    {
      windowId: 'fake-window-3',
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
      title: 'Scratch',
      bounds: { x: 200, y: 160, width: 720, height: 480 },
      displayId: primaryDisplay?.displayId,
      isActive: false,
      isOnScreen: false,
    },
  ]
  let foregroundApp: { appName: string; bundleId?: string; title: string } = {
    appName: 'TextEdit',
    bundleId: 'com.apple.TextEdit',
    title: 'notes.txt',
  }

  const resolvePoint = (params: {
    x?: number
    y?: number
    coordinateSpace?: 'logical' | 'normalized'
    displayId?: string
  }) => {
    const targetX = params.x ?? cursor.x
    const targetY = params.y ?? cursor.y
    const resolved = toLogicalPoint({
      x: targetX,
      y: targetY,
      coordinateSpace: params.coordinateSpace ?? 'logical',
      displayId: params.displayId,
      displays,
    })
    if (!resolved.ok) {
      throw new HostComputerDriverError(resolved.code, resolved.message)
    }
    return resolved.value
  }

  const windowAccessibility = createFakeWindowAccessibilityDriver()
  const driver: FakeHostComputerDriver = {
    platform: capabilities.os.family,
    actions,
    windowAccessibility,
    reset() {
      actions.length = 0
      cursor = {
        x: primaryDisplay ? Math.round(primaryDisplay.logicalWidth / 2) : 0,
        y: primaryDisplay ? Math.round(primaryDisplay.logicalHeight / 2) : 0,
        displayId: primaryDisplay?.displayId,
        coordinateSpace: 'logical',
      }
      windows = windows.map((window) => ({ ...window }))
    },
    getCapabilities: () => capabilities,
    getDisplayLayouts: () => displays,
    getPermissions: (): ComputerPermissionsSnapshot => ({
      screenRecording: capabilities.screen.permission === 'granted' && capabilities.screen.available,
      accessibility: capabilities.input.permission === 'granted' && capabilities.input.available,
    }),
    getCursor: () => ({ ...cursor }),
    async listWindows(options) {
      const includeOffscreen = options?.includeOffscreen === true
      return windows
        .filter((window) => includeOffscreen || window.isOnScreen)
        .map((window) => ({ ...window, bounds: { ...window.bounds } }))
    },
    async getActiveWindow() {
      const active = windows.find((window) => window.isActive) ?? null
      return active ? { ...active, bounds: { ...active.bounds } } : null
    },
    async screenshot(request: HostComputerScreenshotRequest): Promise<HostComputerScreenshotResult> {
      if (!driver.getPermissions().screenRecording) {
        throw new HostComputerDriverError('screen_permission_denied', '屏幕录制权限未授予。')
      }
      const baseWidth = request.region?.width ?? request.display.pixelWidth
      const baseHeight = request.region?.height ?? request.display.pixelHeight
      const fitted = computeFittedScreenshotSize({
        width: baseWidth,
        height: baseHeight,
        maxLongEdge: request.maxLongEdge,
      })
      const mimeType = request.format === 'png'
        ? 'image/png' as const
        : request.format === 'webp'
          ? 'image/webp' as const
          : 'image/jpeg' as const
      // A real encoder returns compressed bytes; the fake keeps a valid tiny image but reports
      // the requested logical mapping so tests/overlay coordinate math sees consistent metadata.
      return {
        imageBase64: FAKE_PNG_BASE64,
        mimeType,
        imageWidth: fitted.width,
        imageHeight: fitted.height,
        format: request.format,
        quality: request.quality,
      }
    },
    async move(input) {
      const point = resolvePoint(input)
      cursor = { ...point }
      actions.push({ type: 'move', ...point })
      return { x: point.x, y: point.y, displayId: point.displayId }
    },
    async click(request: HostComputerClickRequest) {
      const point = resolvePoint(request)
      cursor = { ...point }
      actions.push({
        type: 'click',
        x: point.x,
        y: point.y,
        displayId: point.displayId,
        button: request.button,
        clickCount: request.clickCount,
        modifiers: request.modifiers,
      })
      return { x: point.x, y: point.y, displayId: point.displayId, clickedAt: new Date().toISOString() }
    },
    async typeText(request: HostComputerTypeRequest) {
      let typed = 0
      const chars = Array.from(request.text)
      for (const char of chars) {
        if (request.signal?.aborted) {
          throw new HostComputerDriverError('control_lost', '输入被打断。', { partial: typed > 0 })
        }
        typed += 1
        if (request.intervalMs && request.intervalMs > 0) {
          await sleep(request.intervalMs)
          if (request.signal?.aborted) {
            throw new HostComputerDriverError('control_lost', '输入被打断。', { partial: typed > 0 })
          }
        }
        actions.push({ type: 'type', char })
      }
      return { typedChars: typed }
    },
    async key(request: HostComputerKeyRequest) {
      actions.push({ type: 'key', key: request.key, modifiers: request.modifiers ?? [] })
      return { key: request.key, modifiers: request.modifiers ?? [] }
    },
    async scroll(request: HostComputerScrollRequest) {
      const point = resolvePoint(request)
      actions.push({
        type: 'scroll',
        x: point.x,
        y: point.y,
        deltaX: request.deltaX,
        deltaY: request.deltaY,
      })
      return { deltaX: request.deltaX, deltaY: request.deltaY }
    },
    async launchApp(request: HostComputerLaunchAppRequest) {
      if (!request.app && !request.file) {
        throw new HostComputerDriverError('invalid_arguments', 'launch_app 需要 app 或 file。')
      }
      const appName = request.app?.trim() || request.file?.trim() || 'App'
      if (/not-?found/i.test(appName)) {
        throw new HostComputerDriverError('app_not_found', `未找到应用：${appName}`)
      }
      const nextWindow: ComputerWindowInfo = {
        windowId: `fake-window-${windows.length + 1}`,
        appName,
        title: `${appName} Window`,
        bounds: { x: 120, y: 100, width: 1000, height: 700 },
        displayId: primaryDisplay?.displayId,
        isActive: true,
        isOnScreen: true,
      }
      windows = [...windows.map((window) => ({ ...window, isActive: false })), nextWindow]
      foregroundApp = { appName, title: nextWindow.title }
      actions.push({ type: 'launch', appName, file: request.file, argCount: request.args?.length ?? 0 })
      const waitedMs = Math.min(10000, Math.max(0, request.waitForWindowMs ?? 0))
      if (waitedMs > 0) {
        await sleep(Math.min(waitedMs, 20))
      }
      return { launched: true, pid: 4242, window: nextWindow, waitedMs }
    },
    async releaseAllModifiers() {
      actions.push({ type: 'release_modifiers' })
      // Dropping cached window snapshots mirrors the sidecar's releaseAllInput behaviour.
      await windowAccessibility.release().catch(() => undefined)
    },
  }

  // Keep foregroundApp referenced for future window-title based policy metadata.
  void foregroundApp
  return driver
}

export const buildFakeScreenshotMeta = (params: {
  request: HostComputerScreenshotRequest
  result: HostComputerScreenshotResult
}) => {
  const { request, result } = params
  const region = request.region
    ? clampScreenshotRegion({
        x: request.region.x,
        y: request.region.y,
        width: request.region.width,
        height: request.region.height,
        display: request.display,
      })
    : null
  const logicalWidth = region?.ok ? region.value.width : request.display.logicalWidth
  const logicalHeight = region?.ok ? region.value.height : request.display.logicalHeight
  return buildScreenshotMeta({
    imageWidth: result.imageWidth,
    imageHeight: result.imageHeight,
    logicalWidth,
    logicalHeight,
    scaleFactor: request.display.scaleFactor,
    displayId: request.display.displayId,
    format: result.format,
    quality: result.quality,
    capturedAt: new Date().toISOString(),
  })
}
