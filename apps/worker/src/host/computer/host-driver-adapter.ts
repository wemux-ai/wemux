// [INPUT]: P1.3 HostDriver (darwin sidecar) capabilities, capture callbacks, and injected input events.
// [OUTPUT]: HostComputerDriver adapter for Agent computer tools backed by the existing host runtime driver.
// [POS]: Consumes P1.3 capture/input interfaces for P2 screenshot/pointer/keyboard tools without duplicating native code.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { spawn } from 'node:child_process'
import { buildComputerDisplayLayouts, toLogicalPoint } from '@shared/computer-coordinates'
import type {
  ComputerCursorInfo,
  ComputerDisplayLayout,
  ComputerHostCapabilities,
  ComputerPermissionsSnapshot,
  ComputerToolErrorCode,
  ComputerWindowInfo,
  DesktopInputEvent,
} from '@shared/types'
import type { HostDriver, HostDriverFrame } from '../drivers/types'
import { computeFittedScreenshotSize } from './screenshot-encoder'
import {
  digestWindowElements,
  enforceTargetWindowPolicy,
  normalizeWindowSnapshotElements,
  type HostComputerWindowAccessibility,
} from './window-accessibility'
import {
  HostComputerDriverError,
  type HostComputerDriver,
  type HostComputerScreenshotRequest,
  type HostComputerScreenshotResult,
  type HostComputerTypeRequest,
} from './types'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const modifierKeyCode = (modifier: string): string | null => {
  switch (modifier.trim().toLowerCase()) {
    case 'cmd':
    case 'meta':
    case 'command':
      return 'MetaLeft'
    case 'ctrl':
    case 'control':
      return 'ControlLeft'
    case 'alt':
    case 'option':
      return 'AltLeft'
    case 'shift':
      return 'ShiftLeft'
    default:
      return null
  }
}

const resolveKeyboardCode = (key: string): string | null => {
  const trimmed = key.trim()
  if (!trimmed) return null
  if (trimmed.length === 1) {
    const upper = trimmed.toUpperCase()
    if (/[A-Z]/.test(upper)) return `Key${upper}`
    if (/[0-9]/.test(trimmed)) return `Digit${trimmed}`
    const punctuation: Record<string, string> = {
      ' ': 'Space',
      '-': 'Minus',
      '=': 'Equal',
      '[': 'BracketLeft',
      ']': 'BracketRight',
      '\\': 'Backslash',
      ';': 'Semicolon',
      "'": 'Quote',
      ',': 'Comma',
      '.': 'Period',
      '/': 'Slash',
      '`': 'Backquote',
    }
    return punctuation[trimmed] ?? null
  }
  const canonical: Record<string, string> = {
    enter: 'Enter',
    return: 'Enter',
    tab: 'Tab',
    escape: 'Escape',
    esc: 'Escape',
    space: 'Space',
    backspace: 'Backspace',
    delete: 'ForwardDelete',
    del: 'ForwardDelete',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    shift: 'ShiftLeft',
    control: 'ControlLeft',
    ctrl: 'ControlLeft',
    alt: 'AltLeft',
    option: 'AltLeft',
    meta: 'MetaLeft',
    command: 'MetaLeft',
    cmd: 'MetaLeft',
  }
  const mapped = canonical[trimmed.toLowerCase()]
  if (mapped) return mapped
  if (/^f([1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase()
  return null
}

const runOpenCommand = (args: string[]): Promise<void> => new Promise((resolve, reject) => {
  const child = spawn('/usr/bin/open', args, { stdio: 'ignore', shell: false })
  child.once('error', (error) => reject(error))
  child.once('exit', (code) => {
    if (code === 0) {
      resolve()
      return
    }
    reject(new Error(`open exited with code ${code ?? 'unknown'}`))
  })
})

const mapWindowInfoError = (error: unknown): HostComputerDriverError => {
  if (error instanceof HostComputerDriverError) {
    return error
  }
  const code = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined
  if (code === 'accessibility_not_trusted') {
    return new HostComputerDriverError('accessibility_permission_denied', '辅助功能权限未授予。')
  }
  return new HostComputerDriverError('action_failed', error instanceof Error ? error.message : '读取窗口信息失败。')
}

const WINDOW_AX_ERROR_CODES = new Set<ComputerToolErrorCode>([
  'accessibility_permission_denied',
  'target_changed',
  'stale_snapshot',
  'window_not_found',
  'element_action_unsupported',
  'control_lost',
  'permission_denied',
  'approval_required',
  'invalid_arguments',
  'timeout',
])

const mapWindowAccessibilityError = (error: unknown): HostComputerDriverError => {
  if (error instanceof HostComputerDriverError) {
    return error
  }
  const record = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown; executed?: unknown; partial?: unknown } : {}
  const rawCode = typeof record.code === 'string' ? record.code : ''
  if (rawCode === 'accessibility_not_trusted') {
    return new HostComputerDriverError('accessibility_permission_denied', '辅助功能权限未授予，无法读取或操作目标窗口。')
  }
  const code: ComputerToolErrorCode = rawCode === 'snapshot_expired'
    ? 'stale_snapshot'
    : rawCode === 'sidecar_timeout'
      ? 'timeout'
      : WINDOW_AX_ERROR_CODES.has(rawCode as ComputerToolErrorCode)
        ? rawCode as ComputerToolErrorCode
        : 'action_failed'
  // Keep the driver-layer message when present; AX values/titles never flow through driver errors.
  const message = typeof record.message === 'string' && record.message.trim()
    ? record.message
    : '窗口辅助功能操作失败。'
  const partial = record.partial === true || record.executed === true
  return new HostComputerDriverError(code, message, { ...(partial ? { partial: true } : {}) })
}

const stopBeforeNativeCall = (signal?: AbortSignal) => {
  if (signal?.aborted) {
    throw new HostComputerDriverError('control_lost', '操作已被接管或取消。', { partial: false })
  }
}

const createHostDriverWindowAccessibility = (driver: HostDriver): HostComputerWindowAccessibility | undefined => {
  if (!driver.readWindowAX || !driver.actWindowAX) {
    return undefined
  }
  const preflightLiveTarget = async (
    request: { windowId: string; targetPolicy?: import('@shared/types').ComputerTargetWindowPolicy; signal?: AbortSignal },
    missingCode: 'window_not_found' | 'target_changed',
  ) => {
    stopBeforeNativeCall(request.signal)
    if (!request.targetPolicy) {
      throw new HostComputerDriverError('permission_denied', '缺少目标窗口权限策略，无法确认读取或操作权限。')
    }
    const windows = await driver.listWindows({ includeOffscreen: false })
    // A human takeover while the live window lookup was awaited aborts before any native AX call.
    stopBeforeNativeCall(request.signal)
    const liveWindow = windows.find((window) => window.windowId === request.windowId)
    if (!liveWindow || !(liveWindow.appName.trim() || liveWindow.bundleId?.trim())) {
      throw new HostComputerDriverError(missingCode, missingCode === 'window_not_found'
        ? '目标窗口不存在或已不在屏幕上。'
        : '目标窗口不存在、元数据不完整或已不在屏幕上。')
    }
    enforceTargetWindowPolicy(liveWindow, request.targetPolicy)
    stopBeforeNativeCall(request.signal)
    return liveWindow
  }
  return {
    async readWindow(request) {
      try {
        await preflightLiveTarget(request, 'window_not_found')
        stopBeforeNativeCall(request.signal)
        const response = await driver.readWindowAX!({
          windowId: request.windowId,
          ...(request.maxDepth !== undefined ? { maxDepth: request.maxDepth } : {}),
          ...(request.maxElements !== undefined ? { maxElements: request.maxElements } : {}),
        })
        return {
          window: response.window,
          snapshotId: response.snapshotId,
          elements: normalizeWindowSnapshotElements(response.elements),
          elementCount: response.elementCount,
          truncated: response.truncated,
          limits: response.limits,
        }
      } catch (error) {
        throw mapWindowAccessibilityError(error)
      }
    },
    async actWindow(request) {
      try {
        await preflightLiveTarget(request, 'target_changed')
        stopBeforeNativeCall(request.signal)
        const response = await driver.actWindowAX!({
          windowId: request.windowId,
          snapshotId: request.snapshotId,
          ref: request.ref,
          action: request.action,
          ...(request.text !== undefined ? { text: request.text } : {}),
        })
        const before = { digest: digestWindowElements(response.before.elements), elements: response.before.elements }
        const after = { digest: digestWindowElements(response.after.elements), elements: response.after.elements }
        return {
          window: response.window,
          snapshotId: response.snapshotId,
          ref: response.ref,
          action: response.action,
          element: response.element,
          before,
          after,
        }
      } catch (error) {
        throw mapWindowAccessibilityError(error)
      }
    },
    async release() {
      await driver.releaseAllInput().catch(() => undefined)
    },
  }
}

export const createHostDriverComputerToolAdapter = (params: {
  driver: HostDriver
  capabilities: ComputerHostCapabilities
}): HostComputerDriver => {
  const { driver, capabilities } = params
  const displays = buildComputerDisplayLayouts(capabilities.screen.displays)
  const primary = displays.find((display) => display.primary) ?? displays[0]
  let cursor: ComputerCursorInfo = {
    x: primary ? Math.round(primary.logicalWidth / 2) : 0,
    y: primary ? Math.round(primary.logicalHeight / 2) : 0,
    displayId: primary?.displayId,
    coordinateSpace: 'logical',
  }

  const permissions = (): ComputerPermissionsSnapshot => ({
    screenRecording: capabilities.screen.permission === 'granted' && capabilities.screen.available,
    accessibility: capabilities.input.permission === 'granted' && capabilities.input.available,
  })

  const inject = async (event: DesktopInputEvent) => {
    const result = await driver.injectInput(event)
    if (result.ok) {
      return
    }
    if (result.reason === 'input_unavailable') {
      throw new HostComputerDriverError('accessibility_permission_denied', result.message || '辅助功能权限未授予。')
    }
    if (result.reason === 'unsupported_event') {
      throw new HostComputerDriverError('invalid_arguments', result.message || '不支持的输入事件。')
    }
    throw new HostComputerDriverError('action_failed', result.message || '输入注入失败。')
  }

  const injectKey = async (key: string, modifiers?: string[]) => {
    const code = resolveKeyboardCode(key)
    if (!code) {
      throw new HostComputerDriverError('invalid_arguments', `不支持的按键：${key}`)
    }
    await inject({ kind: 'key.down', code, modifiers })
    await inject({ kind: 'key.up', code, modifiers })
  }

  const resolvePoint = (input: {
    x?: number
    y?: number
    coordinateSpace?: 'logical' | 'normalized'
    displayId?: string
  }) => {
    const resolved = toLogicalPoint({
      x: input.x ?? cursor.x,
      y: input.y ?? cursor.y,
      coordinateSpace: input.coordinateSpace ?? 'logical',
      displayId: input.displayId,
      displays,
    })
    if (!resolved.ok) {
      throw new HostComputerDriverError(resolved.code, resolved.message)
    }
    return resolved.value
  }

  const windowAccessibility = createHostDriverWindowAccessibility(driver)
  const adapter: HostComputerDriver = {
    platform: capabilities.os.family,
    ...(windowAccessibility ? { windowAccessibility } : {}),
    getCapabilities: () => capabilities,
    getDisplayLayouts: () => displays,
    getPermissions: permissions,
    getCursor: () => ({ ...cursor }),
    listWindows: async (options): Promise<ComputerWindowInfo[]> => {
      try {
        return await driver.listWindows(options)
      } catch (error) {
        throw mapWindowInfoError(error)
      }
    },
    getActiveWindow: async (): Promise<ComputerWindowInfo | null> => {
      try {
        return await driver.getActiveWindow()
      } catch (error) {
        throw mapWindowInfoError(error)
      }
    },
    async screenshot(request: HostComputerScreenshotRequest): Promise<HostComputerScreenshotResult> {
      if (!permissions().screenRecording) {
        throw new HostComputerDriverError('screen_permission_denied', '屏幕录制权限未授予。')
      }
      const fitted = computeFittedScreenshotSize({
        width: request.region?.width ?? request.display.pixelWidth,
        height: request.region?.height ?? request.display.pixelHeight,
        maxLongEdge: request.maxLongEdge,
      })
      const frame = await new Promise<HostDriverFrame>((resolve, reject) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          reject(new HostComputerDriverError('timeout', '截屏超时。'))
        }, 8_000)
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          fn()
        }
        void driver.startCapture({
          onFrame: (captured) => {
            if (captured.keyframe || captured.codec === 'jpeg') {
              finish(() => resolve(captured))
            }
          },
          onStatus: (status) => {
            if (status.status === 'error') {
              finish(() => reject(new HostComputerDriverError(
                status.error?.code === 'screen_permission_denied' ? 'screen_permission_denied' : 'action_failed',
                status.error?.message || '截屏失败。',
              )))
            }
          },
        }, {
          codec: 'jpeg',
          maxFps: 1,
          maxBitrateKbps: 2_000,
          maxWidth: fitted.width,
          maxHeight: fitted.height,
        }).catch((error) => {
          finish(() => reject(new HostComputerDriverError(
            error instanceof Error && /permission/i.test(error.message) ? 'screen_permission_denied' : 'action_failed',
            error instanceof Error ? error.message : '截屏启动失败。',
          )))
        })
      }).finally(() => {
        void driver.stopCapture().catch(() => undefined)
      })
      const codec = frame.codec === 'jpeg' ? 'jpeg' : 'jpeg'
      const mimeType = 'image/jpeg'
      return {
        imageBase64: Buffer.from(frame.payload).toString('base64'),
        mimeType,
        imageWidth: frame.width,
        imageHeight: frame.height,
        format: codec,
        quality: request.quality,
      }
    },
    async move(input) {
      const point = resolvePoint(input)
      await inject({ kind: 'pointer.move', x: point.x, y: point.y, displayId: point.displayId })
      cursor = { ...point }
      return { x: point.x, y: point.y, displayId: point.displayId }
    },
    async click(request) {
      const point = resolvePoint(request)
      await inject({ kind: 'pointer.move', x: point.x, y: point.y, displayId: point.displayId })
      const modifierCodes = (request.modifiers ?? [])
        .map(modifierKeyCode)
        .filter((code): code is string => Boolean(code))
      for (const code of modifierCodes) {
        await inject({ kind: 'key.down', code })
      }
      for (let index = 0; index < request.clickCount; index += 1) {
        await inject({ kind: 'pointer.button', x: point.x, y: point.y, button: request.button, action: 'down' })
        await inject({ kind: 'pointer.button', x: point.x, y: point.y, button: request.button, action: 'up' })
      }
      for (const code of [...modifierCodes].reverse()) {
        await inject({ kind: 'key.up', code })
      }
      cursor = { ...point }
      return { x: point.x, y: point.y, displayId: point.displayId, clickedAt: new Date().toISOString() }
    },
    async typeText(request: HostComputerTypeRequest) {
      const chars = Array.from(request.text)
      let typed = 0
      if (!request.intervalMs || request.intervalMs <= 0) {
        if (request.signal?.aborted) {
          throw new HostComputerDriverError('control_lost', '输入被打断。', { partial: false })
        }
        await inject({ kind: 'text', text: request.text })
        return { typedChars: chars.length }
      }
      for (const char of chars) {
        if (request.signal?.aborted) {
          throw new HostComputerDriverError('control_lost', '输入被打断。', { partial: typed > 0 })
        }
        await inject({ kind: 'text', text: char })
        typed += 1
        await sleep(request.intervalMs)
      }
      if (request.signal?.aborted) {
        throw new HostComputerDriverError('control_lost', '输入被打断。', { partial: typed > 0 })
      }
      return { typedChars: typed }
    },
    async key(request) {
      await injectKey(request.key, request.modifiers)
      return { key: request.key, modifiers: request.modifiers ?? [] }
    },
    async scroll(request) {
      const point = resolvePoint(request)
      await inject({ kind: 'pointer.move', x: point.x, y: point.y, displayId: point.displayId })
      await inject({ kind: 'pointer.wheel', x: point.x, y: point.y, deltaX: request.deltaX, deltaY: request.deltaY })
      cursor = { ...point }
      return { deltaX: request.deltaX, deltaY: request.deltaY }
    },
    async launchApp(request) {
      if (process.platform !== 'darwin') {
        throw new HostComputerDriverError('unsupported_platform', '当前平台暂不支持 native launch_app。')
      }
      if (!request.app && !request.file) {
        throw new HostComputerDriverError('invalid_arguments', 'launch_app 需要 app 或 file。')
      }
      const args: string[] = []
      if (request.file) {
        args.push(request.file)
      } else if (request.app) {
        const app = request.app.trim()
        if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(app)) {
          args.push('-b', app)
        } else {
          args.push('-a', app)
        }
        args.push('--args', ...(request.args ?? []))
      }
      try {
        await runOpenCommand(args)
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: string }).code : undefined
        if (code === 'ENOENT' || /Unable|not found|exited with code 1/i.test(error instanceof Error ? error.message : '')) {
          throw new HostComputerDriverError('app_not_found', request.app ? `无法启动应用：${request.app}` : '无法打开文件。')
        }
        throw new HostComputerDriverError('action_failed', error instanceof Error ? error.message : '启动应用失败。')
      }
      const waitedMs = Math.min(10_000, Math.max(0, request.waitForWindowMs ?? 0))
      if (waitedMs > 0) {
        await sleep(Math.min(waitedMs, 1_000))
      }
      return { launched: true, window: null, waitedMs }
    },
    async releaseAllModifiers() {
      await driver.releaseAllInput().catch(() => undefined)
    },
    dispose() {
      // HostRuntime owns the shared driver lifecycle; do not dispose it here.
    },
  }

  return adapter
}

export type { ComputerDisplayLayout }
