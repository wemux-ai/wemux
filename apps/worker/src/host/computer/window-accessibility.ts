// [INPUT]: Bounded accessibility snapshots returned by the macOS sidecar or the fake window driver.
// [OUTPUT]: Driver contract for window read/single action, target-policy enforcement, and text-free action summary.
// [POS]: Worker host-computer window-accessibility boundary shared by native adapter, fake driver, and controller.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { classifyComputerTargetWindowAction } from '@shared/computer-policy'
import {
  diffWindowSnapshots,
  digestWindowElements,
  normalizeWindowSnapshotElements,
  resolveWindowSnapshotLimits,
} from '@shared/computer-window'
import type {
  ComputerRect,
  ComputerTargetWindowPolicy,
  ComputerWindowAXElement,
  ComputerWindowInfo,
  ComputerWindowSnapshotLimits,
} from '@shared/types'
import { HostComputerDriverError } from './types'

export {
  diffWindowSnapshots,
  digestWindowElements,
  normalizeWindowSnapshotElement,
  normalizeWindowSnapshotElements,
  resolveWindowSnapshotLimits,
} from '@shared/computer-window'

export interface WindowSnapshotPayload {
  digest: string
  elements: ComputerWindowAXElement[]
}

export interface RawWindowSnapshot {
  window: ComputerWindowInfo
  snapshotId: string
  elements: ComputerWindowAXElement[]
  elementCount: number
  truncated: boolean
  limits: ComputerWindowSnapshotLimits
}

export interface RawWindowActResult {
  window: ComputerWindowInfo
  snapshotId: string
  ref: string
  action: 'press' | 'set_text'
  element: { ref: string; role: string; bounds?: ComputerRect }
  before: WindowSnapshotPayload
  after: WindowSnapshotPayload
}

export interface WindowAccessibilityReadRequest {
  windowId: string
  maxDepth?: number
  maxElements?: number
  /** Control-plane policy for the target window's app; re-checked before reading. */
  targetPolicy?: ComputerTargetWindowPolicy
  signal?: AbortSignal
}

export interface WindowAccessibilityActRequest {
  windowId: string
  snapshotId: string
  ref: string
  action: 'press' | 'set_text'
  text?: string
  /** Control-plane policy for the target window's app; re-checked against the live window. */
  targetPolicy?: ComputerTargetWindowPolicy
  signal?: AbortSignal
}

export interface HostComputerWindowAccessibility {
  readWindow(request: WindowAccessibilityReadRequest): Promise<RawWindowSnapshot>
  actWindow(request: WindowAccessibilityActRequest): Promise<RawWindowActResult>
  /** Drop every cached snapshot and release any transient state (called on stop/takeover). */
  release(): Promise<void>
}

/** Throw a structured driver error unless the live target window is allowed by the target policy. */
export const enforceTargetWindowPolicy = (window: ComputerWindowInfo, policy?: ComputerTargetWindowPolicy) => {
  const verdict = classifyComputerTargetWindowAction({ window, policy })
  if (verdict.decision === 'allow') {
    return
  }
  if (verdict.decision === 'deny') {
    throw new HostComputerDriverError('permission_denied', `目标窗口所属应用不被允许（${verdict.reason}）。`)
  }
  throw new HostComputerDriverError('approval_required', '目标窗口包含敏感应用，需要所有者批准本次操作。')
}

/** Compare before/after snapshots around one executed action; never copies text into the result. */
export const summarizeWindowAct = (raw: RawWindowActResult) => {
  const beforeDigest = digestWindowElements(raw.before.elements)
  const afterDigest = digestWindowElements(raw.after.elements)
  const diff = diffWindowSnapshots(raw.before.elements, raw.after.elements, raw.ref)
  return {
    executed: true as const,
    changed: beforeDigest !== afterDigest,
    beforeDigest,
    afterDigest,
    diff,
  }
}

/** Center point of an element in macOS global logical points plus its window-relative offset. */
export const resolveElementPoints = (bounds: ComputerRect | undefined, window: ComputerWindowInfo) => {
  if (!bounds) {
    return null
  }
  const x = Math.round((bounds.x + bounds.width / 2) * 100) / 100
  const y = Math.round((bounds.y + bounds.height / 2) * 100) / 100
  return {
    point: { x, y },
    windowPoint: {
      x: Math.round((x - window.bounds.x) * 100) / 100,
      y: Math.round((y - window.bounds.y) * 100) / 100,
    },
  }
}
