// [INPUT]: Window read/single-action requests from the worker controller (tests, CI, Mac dev without Accessibility access).
// [OUTPUT]: Deterministic in-memory target window with accessibility tree, TTL snapshots, one-shot actions, target-change and permission failures.
// [POS]: Fake window-accessibility driver; never touches WindowServer, AXUIElement, CGEvent, or TCC permissions.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'
import { COMPUTER_TOOL_LIMITS } from '@shared/computer-policy'
import type {
  ComputerRect,
  ComputerWindowAXElement,
  ComputerWindowInfo,
} from '@shared/types'
import { HostComputerDriverError } from './types'
import {
  digestWindowElements,
  enforceTargetWindowPolicy,
  resolveWindowSnapshotLimits,
  type HostComputerWindowAccessibility,
  type RawWindowActResult,
  type RawWindowSnapshot,
  type WindowAccessibilityActRequest,
  type WindowAccessibilityReadRequest,
} from './window-accessibility'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface FakeWindowAccessibilityState {
  count: number
  text: string
  pressed: number
  textWrites: number
  fieldSecure: boolean
}

export type FakeWindowAccessibilityDriver = HostComputerWindowAccessibility & {
  readonly windowInfo: ComputerWindowInfo
  readonly actions: Array<Record<string, unknown>>
  readonly state: FakeWindowAccessibilityState
  getReleases(): number
  getSnapshotCount(): number
  setAccessibilityGranted(granted: boolean): void
  /** Make the editable field secure (role stays AXTextField, subrole becomes AXSecureTextField). */
  setFieldSecure(secure: boolean): void
  setWindowPatch(patch: Partial<ComputerWindowInfo>): void
  removeWindow(): void
  restoreWindow(patch?: Partial<ComputerWindowInfo>): void
  /** Simulate an external UI change after a snapshot was taken (target no longer reliable). */
  markExternalChange(): void
  expireSnapshots(): void
}

const baseWindow = (): ComputerWindowInfo => ({
  // Matches the background Safari window of fake-driver.ts so list_windows/read_window stay coherent.
  windowId: 'fake-window-2',
  appName: 'Safari',
  bundleId: 'com.apple.Safari',
  title: 'Docs',
  bounds: { x: 160, y: 120, width: 1024, height: 720 },
  displayId: 'fake-display-1',
  isActive: false,
  isOnScreen: true,
})

const rect = (x: number, y: number, width: number, height: number): ComputerRect => ({ x, y, width, height })

export const createFakeWindowAccessibilityDriver = (options: {
  now?: () => number
  snapshotTtlMs?: number
  accessibilityGranted?: boolean
  actDelayMs?: number
  readDelayMs?: number
} = {}): FakeWindowAccessibilityDriver => {
  const now = options.now ?? (() => Date.now())
  const snapshotTtlMs = options.snapshotTtlMs ?? COMPUTER_TOOL_LIMITS.windowSnapshotTtlMs
  let accessibilityGranted = options.accessibilityGranted ?? true
  let windowInfo = baseWindow()
  let windowPresent = true
  let externalRevision = 0
  let releases = 0
  let snapshotCounter = 0
  const actions: Array<Record<string, unknown>> = []
  const state: FakeWindowAccessibilityState = { count: 0, text: 'initial', pressed: 0, textWrites: 0, fieldSecure: false }
  const snapshots = new Map<string, {
    windowId: string
    window: ComputerWindowInfo
    revision: number
    createdAt: number
    elements: ComputerWindowAXElement[]
  }>()

  const buildElements = (limits = resolveWindowSnapshotLimits()): ComputerWindowAXElement[] => {
    const { x, y, width, height } = windowInfo.bounds
    const all: ComputerWindowAXElement[] = [
      {
        ref: 'e0',
        depth: 0,
        role: 'AXWindow',
        title: windowInfo.title,
        enabled: true,
        focused: windowInfo.isActive,
        bounds: rect(x, y, width, height),
        actions: ['AXRaise'],
      },
      {
        ref: 'e1',
        parentRef: 'e0',
        depth: 1,
        role: 'AXStaticText',
        value: `Count: ${state.count}`,
        enabled: true,
        bounds: rect(x + 40, y + 60, 160, 24),
      },
      {
        ref: 'e2',
        parentRef: 'e0',
        depth: 1,
        role: 'AXButton',
        title: 'Increment',
        description: 'Increments the counter',
        enabled: true,
        bounds: rect(x + 40, y + 120, 120, 32),
        actions: ['AXPress'],
      },
      {
        ref: 'e3',
        parentRef: 'e0',
        depth: 1,
        role: 'AXTextField',
        ...(state.fieldSecure ? { subrole: 'AXSecureTextField' } : {}),
        title: 'Message',
        ...(state.fieldSecure ? {} : { value: state.text }),
        enabled: true,
        focused: false,
        bounds: rect(x + 40, y + 200, 240, 28),
        ...(state.fieldSecure ? {} : { actions: ['AXPress', 'AXConfirm'] }),
      },
      {
        ref: 'e4',
        parentRef: 'e0',
        depth: 1,
        role: 'AXButton',
        title: 'Disabled',
        enabled: false,
        bounds: rect(x + 200, y + 120, 120, 32),
        actions: ['AXPress'],
      },
      {
        ref: 'e5',
        parentRef: 'e0',
        depth: 2,
        role: 'AXStaticText',
        value: 'Static label',
        enabled: true,
        bounds: rect(x + 40, y + 260, 160, 20),
      },
    ]
    const byDepth = all.filter((element) => element.depth <= limits.maxDepth)
    const limited = byDepth.slice(0, limits.maxElements)
    return limited.map((element) => ({
      ...element,
      ...(element.bounds ? { bounds: { ...element.bounds } } : {}),
      ...(element.actions ? { actions: [...element.actions] } : {}),
    }))
  }

  const assertPermission = () => {
    if (!accessibilityGranted) {
      snapshots.clear()
      throw new HostComputerDriverError('accessibility_permission_denied', '辅助功能权限未授予，无法读取或操作目标窗口。')
    }
  }

  const sameWindowIdentity = (a: ComputerWindowInfo, b: ComputerWindowInfo) => (
    a.windowId === b.windowId
    && a.appName === b.appName
    && (a.bundleId ?? '') === (b.bundleId ?? '')
    && a.bounds.x === b.bounds.x
    && a.bounds.y === b.bounds.y
    && a.bounds.width === b.bounds.width
    && a.bounds.height === b.bounds.height
    && a.isOnScreen === b.isOnScreen
  )

  const pruneExpired = () => {
    const at = now()
    for (const [snapshotId, snapshot] of snapshots) {
      if (at - snapshot.createdAt > snapshotTtlMs) {
        snapshots.delete(snapshotId)
      }
    }
  }

  const driver: FakeWindowAccessibilityDriver = {
    windowInfo,
    actions,
    state,
    getReleases: () => releases,
    getSnapshotCount: () => snapshots.size,
    setAccessibilityGranted(granted) {
      accessibilityGranted = granted
      if (!granted) snapshots.clear()
    },
    setFieldSecure(secure) {
      state.fieldSecure = secure
    },
    setWindowPatch(patch) {
      windowInfo = { ...windowInfo, ...patch, bounds: patch.bounds ? { ...patch.bounds } : { ...windowInfo.bounds } }
      ;(driver as { windowInfo: ComputerWindowInfo }).windowInfo = windowInfo
    },
    removeWindow() {
      windowPresent = false
    },
    restoreWindow(patch) {
      windowPresent = true
      windowInfo = { ...baseWindow(), ...patch, bounds: patch?.bounds ? { ...patch.bounds } : { ...baseWindow().bounds } }
    },
    markExternalChange() {
      externalRevision += 1
    },
    expireSnapshots() {
      const expiredAt = now() - snapshotTtlMs - 1_000
      for (const snapshot of snapshots.values()) {
        snapshot.createdAt = expiredAt
      }
    },

    async readWindow(request: WindowAccessibilityReadRequest): Promise<RawWindowSnapshot> {
      assertPermission()
      pruneExpired()
      if (request.signal?.aborted) {
        throw new HostComputerDriverError('control_lost', '操作已被接管或取消。', { partial: false })
      }
      if (!request.targetPolicy) {
        throw new HostComputerDriverError('permission_denied', '缺少目标窗口权限策略，无法确认读取权限。')
      }
      if (!windowPresent || windowInfo.windowId !== request.windowId || !windowInfo.isOnScreen) {
        throw new HostComputerDriverError('window_not_found', '目标窗口不存在或已不在屏幕上。')
      }
      enforceTargetWindowPolicy(windowInfo, request.targetPolicy)
      if (options.readDelayMs && options.readDelayMs > 0) {
        await sleep(options.readDelayMs)
        if (request.signal?.aborted) {
          throw new HostComputerDriverError('control_lost', '操作已被接管或取消。', { partial: false })
        }
      }
      actions.push({ type: 'read', windowId: request.windowId })
      const limits = resolveWindowSnapshotLimits({ maxDepth: request.maxDepth, maxElements: request.maxElements })
      const all = buildElements({ ...limits, maxElements: COMPUTER_TOOL_LIMITS.maxWindowSnapshotElements })
      const elements = all.slice(0, limits.maxElements)
      const truncated = elements.length < all.length
      snapshotCounter += 1
      const snapshotId = `snap-${String(snapshotCounter).padStart(6, '0')}-${randomUUID().slice(0, 8)}`
      snapshots.set(snapshotId, {
        windowId: request.windowId,
        window: { ...windowInfo, bounds: { ...windowInfo.bounds } },
        revision: externalRevision,
        createdAt: now(),
        elements,
      })
      return {
        window: { ...windowInfo, bounds: { ...windowInfo.bounds } },
        snapshotId,
        elements,
        elementCount: all.length,
        truncated,
        limits,
      }
    },

    async actWindow(request: WindowAccessibilityActRequest): Promise<RawWindowActResult> {
      assertPermission()
      pruneExpired()
      const snapshot = snapshots.get(request.snapshotId)
      // One-shot: the snapshot is consumed before any validation/action so it can never be replayed.
      snapshots.delete(request.snapshotId)
      if (!snapshot || snapshot.windowId !== request.windowId) {
        throw new HostComputerDriverError('stale_snapshot', '窗口快照不存在、已过期或已被使用，请重新读取窗口。')
      }
      if (!windowPresent || !sameWindowIdentity(snapshot.window, windowInfo) || snapshot.revision !== externalRevision) {
        actions.push({ type: 'act_rejected', reason: 'target_changed', windowId: request.windowId })
        throw new HostComputerDriverError('target_changed', '目标窗口已变更或不再可靠，操作已停止。')
      }
      enforceTargetWindowPolicy(windowInfo, request.targetPolicy)
      const before = snapshot.elements
      const target = before.find((element) => element.ref === request.ref)
      if (!target) {
        throw new HostComputerDriverError('stale_snapshot', '元素引用不在该窗口快照中，请重新读取窗口。')
      }
      // Live identity check mirrors the macOS sidecar: role OR subrole changes (including a normal
      // field becoming AXSecureTextField) stop before any action is attempted.
      const liveTarget = buildElements().find((element) => element.ref === target.ref)
      if (!liveTarget || liveTarget.role !== target.role || (liveTarget.subrole ?? '') !== (target.subrole ?? '')) {
        actions.push({ type: 'act_rejected', reason: 'target_changed', windowId: request.windowId })
        throw new HostComputerDriverError('target_changed', '目标元素身份已变化，操作已停止。')
      }
      if (liveTarget.role === 'AXSecureTextField' || liveTarget.subrole === 'AXSecureTextField') {
        actions.push({ type: 'act_rejected', reason: 'element_action_unsupported', windowId: request.windowId })
        throw new HostComputerDriverError('element_action_unsupported', '安全输入字段不允许脚本操作。')
      }
      if (target.enabled === false) {
        throw new HostComputerDriverError('element_action_unsupported', '目标元素当前不可用。')
      }
      if (request.signal?.aborted) {
        throw new HostComputerDriverError('control_lost', '操作已被接管或取消。', { partial: false })
      }
      if (request.action === 'press' && !(target.actions ?? []).includes('AXPress')) {
        throw new HostComputerDriverError('element_action_unsupported', '目标元素不支持 AXPress。')
      }
      if (request.action === 'set_text' && !['AXTextField', 'AXTextArea', 'AXSearchField'].includes(target.role)) {
        throw new HostComputerDriverError('element_action_unsupported', '目标元素不是可写文本输入框。')
      }
      if (request.action === 'set_text' && typeof request.text !== 'string') {
        throw new HostComputerDriverError('invalid_arguments', 'set_text 需要 text。')
      }
      if (options.actDelayMs && options.actDelayMs > 0) {
        await sleep(options.actDelayMs)
        if (request.signal?.aborted) {
          throw new HostComputerDriverError('control_lost', '操作已被接管或取消。', { partial: false })
        }
      }
      if (request.action === 'press') {
        state.pressed += 1
        if (target.ref === 'e2') {
          state.count += 1
        }
      } else if (request.action === 'set_text') {
        state.text = request.text ?? ''
        state.textWrites += 1
      }
      actions.push({
        type: 'act',
        windowId: request.windowId,
        snapshotId: request.snapshotId,
        ref: request.ref,
        action: request.action,
        ...(request.action === 'set_text' ? { textLength: request.text?.length ?? 0 } : {}),
      })
      const after = buildElements()
      return {
        window: { ...windowInfo, bounds: { ...windowInfo.bounds } },
        snapshotId: request.snapshotId,
        ref: request.ref,
        action: request.action,
        element: { ref: target.ref, role: target.role, ...(target.bounds ? { bounds: { ...target.bounds } } : {}) },
        before: { digest: digestWindowElements(before), elements: before },
        after: { digest: digestWindowElements(after), elements: after },
      }
    },

    async release() {
      snapshots.clear()
      releases += 1
    },
  }

  return driver
}
