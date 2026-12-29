// [INPUT]: executor.computer.request messages, lease-state updates, and async HostComputerDriver window metadata.
// [OUTPUT]: Idempotent Computer tool execution (including read-only window/active-window info), redacted action events, structured errors, and control_lost cancellation.
// [POS]: Worker-side Computer tool controller; bridges executor transport to fake/native drivers with lease fencing.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import type {
  ComputerActionEvent,
  ComputerActionEventType,
  ComputerToolCallContext,
  ComputerToolError,
  ComputerToolErrorCode,
  ComputerToolResult,
} from '@shared/types'
import {
  COMPUTER_TOOL_LIMITS,
  buildComputerTypeEventData,
  redactComputerToolArgs,
} from '@shared/computer-policy'
import { parseComputerToolArguments } from '@shared/computer-tool-args'
import { clampScreenshotRegion, resolveDisplayById, toLogicalPoint } from '@shared/computer-coordinates'
import { createFakeHostComputerDriver } from './fake-driver'
import { createHostComputerLeaseGuard, type HostComputerLeaseGuard, type LocalLeaseState } from './lease-guard'
import { buildScreenshotMeta, computeFittedScreenshotSize, isScreenshotBase64WithinLimit, isScreenshotWithinByteLimit } from './screenshot-encoder'
import { HostComputerDriverError, type HostComputerDriver, type HostComputerRuntimeResult } from './types'

export type HostComputerRequestMessage = {
  executorId: string
  requestId: string
  call: ComputerToolCallContext
  leaseId?: string
  leaseGeneration?: number
  leaseEpoch?: number
  at: string
}

export type HostComputerControllerDependencies = {
  driver: HostComputerDriver
  computerId: string
  now?: () => string
  generateId?: () => string
  leaseGuard?: HostComputerLeaseGuard
  maxCachedResponses?: number
}

const toolError = (
  code: ComputerToolErrorCode,
  message: string,
  options: { retryable?: boolean; details?: ComputerToolError['details'] } = {},
): ComputerToolError => ({
  code,
  message,
  ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
  ...(options.details ? { details: options.details } : {}),
})

const delay = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) {
    reject(new HostComputerDriverError('control_lost', '操作已取消。'))
    return
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', abort)
    resolve()
  }, ms)
  const abort = () => {
    clearTimeout(timer)
    reject(new HostComputerDriverError('control_lost', '操作已取消。'))
  }
  signal?.addEventListener('abort', abort, { once: true })
})

export const createHostComputerController = (deps: HostComputerControllerDependencies) => {
  const driver = deps.driver
  const computerId = deps.computerId
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const maxCachedResponses = deps.maxCachedResponses ?? 200
  const activeControllers = new Map<string, AbortController>()
  const cachedResponses = new Map<string, HostComputerRuntimeResult>()
  const inFlight = new Set<string>()

  const leaseGuard = deps.leaseGuard ?? createHostComputerLeaseGuard({
    onControlLost: async () => {
      for (const controller of activeControllers.values()) {
        controller.abort()
      }
      try {
        await driver.releaseAllModifiers()
      } catch {
        // Best effort modifier release; never let it mask control_lost.
      }
    },
  })

  const rememberResponse = (requestId: string, response: HostComputerRuntimeResult) => {
    cachedResponses.set(requestId, response)
    while (cachedResponses.size > maxCachedResponses) {
      const oldest = cachedResponses.keys().next().value
      if (!oldest) break
      cachedResponses.delete(oldest)
    }
  }

  const buildEvent = (
    input: {
      type: ComputerActionEventType
      call: ComputerToolCallContext
      actionId: string
      displayId?: string
      data?: Record<string, unknown>
    },
  ): ComputerActionEvent => ({
    id: generateId(),
    computerId,
    seq: 0,
    at: now(),
    type: input.type,
    actor: {
      actorType: 'bot',
      id: input.call.botId,
    },
    workspaceId: input.call.workspaceId,
    workspaceSessionId: input.call.workspaceSessionId,
    requestId: input.call.requestId,
    actionId: input.actionId,
    displayId: input.displayId,
    data: input.data,
  })

  const fail = (
    requestId: string,
    actionId: string,
    error: ComputerToolError,
    extra: { events?: ComputerActionEvent[] } = {},
  ): HostComputerRuntimeResult => {
    const response: HostComputerRuntimeResult = {
      ok: false,
      actionId,
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        details: error.details,
      },
      ...(extra.events ? { events: extra.events } : {}),
    }
    rememberResponse(requestId, response)
    return response
  }

  const ensurePermissionsForTool = (tool: ComputerToolCallContext['tool']) => {
    const capabilities = driver.getCapabilities()
    const permissions = driver.getPermissions()
    if (tool === 'computer.screenshot' && !permissions.screenRecording) {
      throw new HostComputerDriverError('screen_permission_denied', '屏幕录制权限未授予，请在系统设置中授权。')
    }
    if (
      (tool === 'computer.move'
        || tool === 'computer.click'
        || tool === 'computer.double_click'
        || tool === 'computer.right_click'
        || tool === 'computer.type'
        || tool === 'computer.key'
        || tool === 'computer.scroll'
        || tool === 'computer.launch_app')
      && !permissions.accessibility
    ) {
      throw new HostComputerDriverError('accessibility_permission_denied', '辅助功能权限未授予，请在系统设置中授权。')
    }
    if (capabilities.os.family === 'windows' && tool === 'computer.launch_app') {
      // Windows launch_app can be deferred; explicit error instead of pretending success.
      throw new HostComputerDriverError('unsupported_platform', 'Windows launch_app 在当前版本暂未支持。')
    }
  }

  const executeTool = async (
    call: ComputerToolCallContext,
    args: Record<string, unknown>,
    actionId: string,
    signal: AbortSignal,
  ): Promise<{ result: ComputerToolResult; events: ComputerActionEvent[] }> => {
    const events: ComputerActionEvent[] = []
    const displays = driver.getDisplayLayouts()
    const pushEvent = (type: ComputerActionEventType, data?: Record<string, unknown>, displayId?: string) => {
      events.push(buildEvent({ type, call, actionId, displayId, data }))
    }

    const tool = call.tool
    const readActiveWindowSafe = async () => {
      try {
        return await driver.getActiveWindow()
      } catch {
        return null
      }
    }

    if (tool === 'computer.info') {
      const include = new Set<string>(Array.isArray(args.include) ? args.include as string[] : ['displays', 'cursor', 'activeWindow', 'permissions', 'lease'])
      const activeWindow = include.has('activeWindow') ? await readActiveWindowSafe() : undefined
      const result: ComputerToolResult = {
        actionId,
        coordinateSpace: 'logical',
        displays: include.has('displays') ? displays : [],
        ...(include.has('permissions') ? { permissions: driver.getPermissions() } : {}),
        ...(include.has('cursor') ? { cursor: driver.getCursor() } : {}),
        ...(include.has('activeWindow') ? { activeWindow } : {}),
        ...(include.has('lease') ? { lease: leaseGuard.getState() } : {}),
      }
      return { result, events }
    }

    if (tool === 'computer.cursor') {
      return { result: { actionId, ...driver.getCursor() }, events }
    }

    if (tool === 'computer.list_windows') {
      const filter = typeof args.app === 'string' ? args.app.trim().toLowerCase() : ''
      const includeOffscreen = args.includeOffscreen === true
      const windows = (await driver.listWindows({ includeOffscreen }))
        .filter((window) => !filter || `${window.appName} ${window.bundleId ?? ''}`.toLowerCase().includes(filter))
        .filter((window) => includeOffscreen || window.isOnScreen)
      return { result: { actionId, windows }, events }
    }

    if (tool === 'computer.active_window') {
      return { result: { actionId, window: await driver.getActiveWindow() }, events }
    }

    if (tool === 'computer.screenshot') {
      const display = resolveDisplayById(displays, typeof args.displayId === 'string' ? args.displayId : undefined)
      if (!display) {
        throw new HostComputerDriverError('display_not_found', '目标显示器不存在。')
      }
      let region: { x: number; y: number; width: number; height: number } | undefined
      if (args.region && typeof args.region === 'object') {
        const raw = args.region as { x: number; y: number; width: number; height: number }
        const clamped = clampScreenshotRegion({ ...raw, display })
        if (!clamped.ok) {
          throw new HostComputerDriverError(clamped.code, clamped.message)
        }
        region = clamped.value
      }
      const format = args.format === 'png' || args.format === 'webp' || args.format === 'jpeg' ? args.format : 'jpeg'
      const quality = typeof args.quality === 'number'
        ? Math.max(1, Math.min(COMPUTER_TOOL_LIMITS.maxScreenshotQuality, Math.round(args.quality)))
        : COMPUTER_TOOL_LIMITS.defaultScreenshotQuality
      const maxLongEdge = typeof args.maxLongEdge === 'number'
        ? Math.max(320, Math.min(COMPUTER_TOOL_LIMITS.maxScreenshotLongEdge, Math.round(args.maxLongEdge)))
        : COMPUTER_TOOL_LIMITS.defaultScreenshotLongEdge
      const screenshot = await driver.screenshot({ display, format, quality, maxLongEdge, region })
      if (!isScreenshotBase64WithinLimit(screenshot.imageBase64)) {
        throw new HostComputerDriverError('action_failed', '截图超过大小上限。')
      }
      // Base64 size estimate: 4 chars ~= 3 bytes.
      const estimatedBytes = Math.floor((screenshot.imageBase64.length * 3) / 4)
      if (!isScreenshotWithinByteLimit(estimatedBytes)) {
        throw new HostComputerDriverError('action_failed', '截图超过大小上限。')
      }
      const fitted = computeFittedScreenshotSize({
        width: region?.width ?? display.pixelWidth,
        height: region?.height ?? display.pixelHeight,
        maxLongEdge,
      })
      const meta = buildScreenshotMeta({
        imageWidth: screenshot.imageWidth || fitted.width,
        imageHeight: screenshot.imageHeight || fitted.height,
        logicalWidth: region?.width ?? display.logicalWidth,
        logicalHeight: region?.height ?? display.logicalHeight,
        scaleFactor: display.scaleFactor,
        displayId: display.displayId,
        format: screenshot.format,
        quality: screenshot.quality,
        capturedAt: now(),
      })
      return {
        result: {
          actionId,
          screenshotId: generateId(),
          ...meta,
          imageBase64: screenshot.imageBase64,
          mimeType: screenshot.mimeType,
          cursor: driver.getCursor(),
          activeWindow: await readActiveWindowSafe(),
          ...(region ? { region } : {}),
        },
        events,
      }
    }

    if (tool === 'computer.move') {
      const point = toLogicalPoint({
        x: args.x,
        y: args.y,
        coordinateSpace: args.coordinateSpace as 'logical' | 'normalized' | undefined,
        displayId: typeof args.displayId === 'string' ? args.displayId : undefined,
        displays,
      })
      if (!point.ok) throw new HostComputerDriverError(point.code, point.message)
      const moved = await driver.move(point.value)
      pushEvent('cursor', { x: moved.x, y: moved.y, coordinateSpace: 'logical' }, moved.displayId)
      return {
        result: { actionId, cursor: { x: moved.x, y: moved.y, displayId: moved.displayId } },
        events,
      }
    }

    if (tool === 'computer.click' || tool === 'computer.double_click' || tool === 'computer.right_click') {
      const hasCoords = typeof args.x === 'number' && typeof args.y === 'number'
      const cursor = driver.getCursor()
      const point = toLogicalPoint({
        x: hasCoords ? args.x : cursor.x,
        y: hasCoords ? args.y : cursor.y,
        coordinateSpace: args.coordinateSpace as 'logical' | 'normalized' | undefined,
        displayId: typeof args.displayId === 'string' ? args.displayId : undefined,
        displays,
      })
      if (!point.ok) throw new HostComputerDriverError(point.code, point.message)
      const button = tool === 'computer.right_click'
        ? 'right'
        : args.button === 'right' || args.button === 'middle' || args.button === 'left'
          ? args.button
          : 'left'
      const clickCount = tool === 'computer.double_click'
        ? 2
        : typeof args.clickCount === 'number'
          ? args.clickCount
          : 1
      const clicked = await driver.click({
        x: point.value.x,
        y: point.value.y,
        displayId: point.value.displayId,
        button,
        clickCount,
        modifiers: Array.isArray(args.modifiers) ? args.modifiers as string[] : undefined,
      })
      pushEvent('click', {
        x: clicked.x,
        y: clicked.y,
        button,
        clickCount,
        coordinateSpace: 'logical',
      }, clicked.displayId)
      return {
        result: {
          actionId,
          cursor: { x: clicked.x, y: clicked.y, displayId: clicked.displayId },
          clickedAt: clicked.clickedAt,
        },
        events,
      }
    }

    if (tool === 'computer.type') {
      const text = String(args.text ?? '')
      const activeWindow = await readActiveWindowSafe()
      const typingResult = await driver.typeText({
        text,
        intervalMs: typeof args.intervalMs === 'number' ? args.intervalMs : undefined,
        submit: args.submit === true,
        signal,
      })
      if (args.submit === true) {
        await driver.key({ key: 'Enter' })
      }
      pushEvent('type', {
        ...buildComputerTypeEventData(text),
        targetApp: activeWindow?.appName,
      }, activeWindow?.displayId)
      return {
        result: {
          actionId,
          typedChars: typingResult.typedChars,
          redacted: true,
          ...(args.submit === true ? { submitted: true } : {}),
        },
        events,
      }
    }

    if (tool === 'computer.key') {
      const key = String(args.key ?? '')
      const modifiers = Array.isArray(args.modifiers) ? args.modifiers as string[] : []
      await driver.key({ key, modifiers })
      pushEvent('key', { key, modifiers })
      return { result: { actionId, key, modifiers }, events }
    }

    if (tool === 'computer.scroll') {
      const hasCoords = typeof args.x === 'number' && typeof args.y === 'number'
      const cursor = driver.getCursor()
      const point = toLogicalPoint({
        x: hasCoords ? args.x : cursor.x,
        y: hasCoords ? args.y : cursor.y,
        coordinateSpace: args.coordinateSpace as 'logical' | 'normalized' | undefined,
        displayId: typeof args.displayId === 'string' ? args.displayId : undefined,
        displays,
      })
      if (!point.ok) throw new HostComputerDriverError(point.code, point.message)
      const direction = typeof args.direction === 'string' ? args.direction : undefined
      const amount = typeof args.amount === 'number' ? Math.max(1, Math.min(COMPUTER_TOOL_LIMITS.maxScrollAmount, args.amount)) : 3
      const unit = 60
      const deltaX = typeof args.deltaX === 'number'
        ? args.deltaX
        : direction === 'left' ? -unit * amount : direction === 'right' ? unit * amount : 0
      const deltaY = typeof args.deltaY === 'number'
        ? args.deltaY
        : direction === 'up' ? -unit * amount : direction === 'down' ? unit * amount : 0
      const scrolled = await driver.scroll({
        x: point.value.x,
        y: point.value.y,
        displayId: point.value.displayId,
        deltaX,
        deltaY,
      })
      pushEvent('scroll', { x: point.value.x, y: point.value.y, deltaX: scrolled.deltaX, deltaY: scrolled.deltaY }, point.value.displayId)
      return { result: { actionId, scrolled }, events }
    }

    if (tool === 'computer.launch_app') {
      const launched = await driver.launchApp({
        app: typeof args.app === 'string' ? args.app : undefined,
        file: typeof args.file === 'string' ? args.file : undefined,
        args: Array.isArray(args.args) ? args.args as string[] : undefined,
        waitForWindowMs: typeof args.waitForWindowMs === 'number' ? args.waitForWindowMs : undefined,
      })
      pushEvent('launch', {
        app: typeof args.app === 'string' ? args.app : undefined,
        file: typeof args.file === 'string' ? args.file : undefined,
        argCount: Array.isArray(args.args) ? args.args.length : 0,
        waitedMs: launched.waitedMs,
      })
      return { result: { actionId, ...launched }, events }
    }

    if (tool === 'computer.wait') {
      const ms = typeof args.ms === 'number' ? Math.max(0, Math.min(COMPUTER_TOOL_LIMITS.maxWaitMs, Math.round(args.ms))) : 0
      if (ms > 0) {
        await delay(ms, signal)
      }
      return { result: { actionId, waitedMs: ms }, events }
    }

    if (tool === 'computer.request_control' || tool === 'computer.release_control') {
      // Control lease tools are owned by the control plane; worker treats them as no-op success if forwarded.
      return { result: { actionId, handledByControlPlane: true }, events }
    }

    throw new HostComputerDriverError('invalid_arguments', `未知电脑工具：${tool}`)
  }

  const controller = {
    leaseGuard,

    applyLeaseState(message: LocalLeaseState) {
      leaseGuard.applyLeaseState(message)
    },

    async handleRequest(message: HostComputerRequestMessage): Promise<HostComputerRuntimeResult> {
      const requestId = message.requestId
      const call = message.call
      const actionId = generateId()
      if (cachedResponses.has(requestId)) {
        return cachedResponses.get(requestId)!
      }
      if (inFlight.has(requestId)) {
        return {
          ok: false,
          actionId,
          error: {
            code: 'action_failed',
            message: '重复的电脑请求正在执行中。',
          },
        }
      }
      if (call.computerId !== computerId) {
        return {
          ok: false,
          actionId,
          error: {
            code: 'computer_owner_mismatch',
            message: '请求目标电脑与当前宿主不匹配。',
          },
        }
      }

      const parsed = parseComputerToolArguments(call.tool, call.arguments)
      if (!parsed.ok) {
        return fail(requestId, actionId, parsed.error)
      }
      const args = parsed.args

      if (leaseGuard.isInputLeaseRequiredTool(call.tool)) {
        const lease = leaseGuard.validateInputLease({
          leaseId: message.leaseId,
          leaseGeneration: message.leaseGeneration,
          leaseEpoch: message.leaseEpoch,
        })
        if (!lease.ok) {
          return fail(requestId, actionId, toolError(lease.code, lease.message, {
            ...(lease.code === 'control_busy' ? { retryable: true } : {}),
            details: { partial: false },
          }))
        }
      }

      inFlight.add(requestId)
      const abortController = new AbortController()
      activeControllers.set(requestId, abortController)
      try {
        ensurePermissionsForTool(call.tool)
        const executed = await executeTool(call, args, actionId, abortController.signal)
        const response: HostComputerRuntimeResult = {
          ok: true,
          actionId,
          result: executed.result,
          events: executed.events,
        }
        rememberResponse(requestId, response)
        return response
      } catch (error) {
        if (error instanceof HostComputerDriverError) {
          const code = error.code === 'control_lost' && abortController.signal.aborted
            ? 'control_lost'
            : error.code
          return fail(requestId, actionId, toolError(code, error.message, {
            ...(code === 'control_lost' ? { details: { partial: error.partial === true } } : error.details ? { details: error.details as ComputerToolError['details'] } : {}),
          }))
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return fail(requestId, actionId, toolError('control_lost', '操作已被接管或取消。', {
            details: { partial: true },
          }))
        }
        console.error('[host-computer] action failed', {
          tool: call.tool,
          argsSummary: redactComputerToolArgs(call.tool, args),
          error: error instanceof Error ? error.message : String(error),
        })
        return fail(requestId, actionId, toolError('action_failed', '电脑操作执行失败。'))
      } finally {
        inFlight.delete(requestId)
        activeControllers.delete(requestId)
      }
    },

    reset() {
      activeControllers.clear()
      cachedResponses.clear()
      inFlight.clear()
      leaseGuard.reset()
    },
  }

  return controller
}

export type HostComputerController = ReturnType<typeof createHostComputerController>

const createUnavailableHostComputerDriver = (hostVersion?: string): HostComputerDriver => {
  const unavailable = (): never => {
    throw new HostComputerDriverError('unsupported_platform', '当前节点尚未安装电脑原生驱动（需要 P1.3 host sidecar）。')
  }
  const capabilities = {
    protocolVersion: 'computer-desktop.v1',
    os: { family: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform, version: '', arch: process.arch },
    screen: { available: false, permission: 'denied' as const, displays: [], encoders: [], maxFps: 0 },
    input: { available: false, permission: 'denied' as const, methods: [] },
    hostVersion: hostVersion ?? '0.0.0',
  }
  return {
    platform: capabilities.os.family,
    getCapabilities: () => capabilities,
    getDisplayLayouts: () => [],
    getPermissions: () => ({ screenRecording: false, accessibility: false }),
    getCursor: () => ({ x: 0, y: 0, coordinateSpace: 'logical' }),
    listWindows: async () => [],
    getActiveWindow: async () => null,
    async screenshot() { return unavailable() },
    async move() { return unavailable() },
    async click() { return unavailable() },
    async typeText() { return unavailable() },
    async key() { return unavailable() },
    async scroll() { return unavailable() },
    async launchApp() { return unavailable() },
    async releaseAllModifiers() {},
  }
}

export const createDefaultHostComputerDriver = (params: {
  driver?: string
  hostVersion?: string
  capabilities?: import('@shared/types').ComputerHostCapabilities
} = {}): HostComputerDriver => {
  const driver = (params.driver ?? process.env.WEMUX_HOST_DRIVER ?? '').trim().toLowerCase()
  if (driver === 'fake') {
    return createFakeHostComputerDriver({
      hostVersion: params.hostVersion,
      ...(params.capabilities ? { capabilities: params.capabilities } : {}),
    })
  }
  // Native ScreenCaptureKit/CGEvent (macOS) is consumed from P1.3 HostDriver via host-driver-adapter.ts.
  // Without a live driver, fail explicitly instead of pretending a real desktop is controllable.
  return createUnavailableHostComputerDriver(params.hostVersion)
}
