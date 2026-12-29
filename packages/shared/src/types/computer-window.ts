// [INPUT]: Target-window accessibility snapshots and single window-scoped action outcomes.
// [OUTPUT]: Shared result contracts for computer.read_window and computer.act_window.
// [POS]: Cross-surface contract for the macOS window-scoped accessibility Computer tool path.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerWindowInfo } from './computer'

export interface ComputerRect {
  x: number
  y: number
  width: number
  height: number
}

/** One bounded accessibility node from a target window snapshot. Refs are opaque per snapshot. */
export interface ComputerWindowAXElement {
  ref: string
  parentRef?: string
  depth: number
  role: string
  subrole?: string
  title?: string
  description?: string
  /** Text/value of the element. Never set for secure input fields; truncated to the snapshot limit. */
  value?: string
  valueTruncated?: boolean
  enabled?: boolean
  focused?: boolean
  selected?: boolean
  /** Element bounds in macOS global logical points (top-left origin of the primary display). */
  bounds?: ComputerRect
  /** Accessibility action names advertised by the element (for example AXPress). */
  actions?: string[]
}

export interface ComputerWindowSnapshotLimits {
  maxDepth: number
  maxElements: number
  maxValueChars: number
}

/** Result payload of computer.read_window (the tool envelope adds actionId). */
export interface ComputerWindowReadResult {
  actionId?: string
  window: ComputerWindowInfo
  snapshotId: string
  /** Digest over the normalized element list; compared before/after a single action. */
  digest: string
  elements: ComputerWindowAXElement[]
  elementCount: number
  truncated: boolean
  limits: ComputerWindowSnapshotLimits
  /** Global logical coordinate space of every bounds value in this result. */
  coordinateSpace: 'logical'
  observedAt: string
}

export type ComputerWindowActInput = 'press' | 'set_text'

export interface ComputerWindowActTargetSummary {
  roleBefore?: string
  roleAfter?: string
  enabledBefore?: boolean
  enabledAfter?: boolean
  focusedBefore?: boolean
  focusedAfter?: boolean
  selectedBefore?: boolean
  selectedAfter?: boolean
  titleChanged: boolean
  valueChanged: boolean
  valueLengthBefore?: number
  valueLengthAfter?: number
  boundsChanged: boolean
}

/** Counts only. Never contains element text, titles or typed input. */
export interface ComputerWindowActDiff {
  added: number
  removed: number
  changed: number
  target?: ComputerWindowActTargetSummary
}

/** Result payload of computer.act_window (the tool envelope adds actionId). */
export interface ComputerWindowActResult {
  actionId?: string
  window: ComputerWindowInfo
  snapshotId: string
  ref: string
  action: ComputerWindowActInput
  element: {
    ref: string
    role: string
    bounds?: ComputerRect
  }
  executed: true
  changed: boolean
  beforeDigest: string
  afterDigest: string
  diff: ComputerWindowActDiff
  release: {
    snapshotConsumed: true
    inputsReleased: true
  }
  coordinateSpace: 'logical'
  observedAt: string
}
