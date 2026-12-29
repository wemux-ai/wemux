// [INPUT]: Raw accessibility snapshot elements and limit parameters from the macOS sidecar or fake window driver.
// [OUTPUT]: Normalized bounded elements, deterministic digest, text-free diff, and effective snapshot limits.
// [POS]: Shared pure helpers for the window-scoped accessibility Computer tools (worker, driver, tests).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { COMPUTER_TOOL_LIMITS } from './computer-policy'
import type { ComputerRect, ComputerWindowAXElement, ComputerWindowActTargetSummary, ComputerWindowSnapshotLimits } from './types'

const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.max(min, Math.min(max, Math.round(value)))
}

export const resolveWindowSnapshotLimits = (params: { maxDepth?: unknown; maxElements?: unknown } = {}): ComputerWindowSnapshotLimits => ({
  maxDepth: clampInt(params.maxDepth, COMPUTER_TOOL_LIMITS.defaultWindowSnapshotDepth, 0, COMPUTER_TOOL_LIMITS.maxWindowSnapshotDepth),
  maxElements: clampInt(params.maxElements, COMPUTER_TOOL_LIMITS.defaultWindowSnapshotElements, 1, COMPUTER_TOOL_LIMITS.maxWindowSnapshotElements),
  maxValueChars: COMPUTER_TOOL_LIMITS.maxWindowValueChars,
})

const optionalString = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

const optionalBool = (value: unknown): boolean | undefined => (
  typeof value === 'boolean' ? value : undefined
)

const normalizeRect = (value: unknown): ComputerRect | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const record = value as Record<string, unknown>
  const x = record.x
  const y = record.y
  const width = record.width
  const height = record.height
  if (
    typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof width !== 'number' || !Number.isFinite(width) || width <= 0
    || typeof height !== 'number' || !Number.isFinite(height) || height <= 0
  ) {
    return undefined
  }
  return { x, y, width, height }
}

export const normalizeWindowSnapshotElement = (value: unknown): ComputerWindowAXElement | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const ref = typeof record.ref === 'string' ? record.ref.trim() : ''
  const role = typeof record.role === 'string' ? record.role.trim() : ''
  if (!/^e\d{1,4}$/.test(ref) || !role) {
    return null
  }
  const depth = typeof record.depth === 'number' && Number.isFinite(record.depth) && record.depth >= 0
    ? Math.round(record.depth)
    : 0
  const parentRef = typeof record.parentRef === 'string' && /^e\d{1,4}$/.test(record.parentRef) ? record.parentRef : undefined
  const safeRole = role.slice(0, 64)
  const subrole = optionalString(record.subrole, 64)
  const secureField = safeRole === 'AXSecureTextField' || subrole === 'AXSecureTextField'
  const element: ComputerWindowAXElement = {
    ref,
    depth,
    role: safeRole,
    ...(parentRef ? { parentRef } : {}),
  }
  if (subrole) element.subrole = subrole
  const title = optionalString(record.title, COMPUTER_TOOL_LIMITS.maxWindowTextTitleChars)
  if (title) element.title = title
  const description = optionalString(record.description, COMPUTER_TOOL_LIMITS.maxWindowTextTitleChars)
  if (description) element.description = description
  // Secure input fields (by role OR subrole) never carry a value in snapshots (defense in depth if a driver misbehaves).
  if (!secureField && typeof record.value === 'string' && record.value.length > 0) {
    element.value = record.value.length > COMPUTER_TOOL_LIMITS.maxWindowValueChars
      ? record.value.slice(0, COMPUTER_TOOL_LIMITS.maxWindowValueChars)
      : record.value
    if (record.valueTruncated === true || record.value.length > COMPUTER_TOOL_LIMITS.maxWindowValueChars) {
      element.valueTruncated = true
    }
  }
  const enabled = optionalBool(record.enabled)
  if (enabled !== undefined) element.enabled = enabled
  const focused = optionalBool(record.focused)
  if (focused !== undefined) element.focused = focused
  const selected = optionalBool(record.selected)
  if (selected !== undefined) element.selected = selected
  const bounds = normalizeRect(record.bounds)
  if (bounds) element.bounds = bounds
  if (Array.isArray(record.actions)) {
    const actions = Array.from(new Set(
      record.actions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 64)),
    )).slice(0, 24)
    if (actions.length > 0) element.actions = actions
  }
  return element
}

export const normalizeWindowSnapshotElements = (value: unknown): ComputerWindowAXElement[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const elements: ComputerWindowAXElement[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (elements.length >= COMPUTER_TOOL_LIMITS.maxWindowSnapshotElements) {
      break
    }
    const normalized = normalizeWindowSnapshotElement(item)
    if (!normalized || seen.has(normalized.ref)) {
      continue
    }
    seen.add(normalized.ref)
    elements.push(normalized)
  }
  return elements
}

const canonicalElement = (element: ComputerWindowAXElement): string => JSON.stringify([
  element.ref,
  element.parentRef ?? '',
  element.role,
  element.subrole ?? '',
  element.title ?? '',
  element.description ?? '',
  element.value ?? '',
  element.valueTruncated === true ? 1 : 0,
  element.enabled === undefined ? null : element.enabled ? 1 : 0,
  element.focused === undefined ? null : element.focused ? 1 : 0,
  element.selected === undefined ? null : element.selected ? 1 : 0,
  element.bounds ? [element.bounds.x, element.bounds.y, element.bounds.width, element.bounds.height] : null,
  element.actions ?? [],
])

/** FNV-1a 64-bit over the canonical element list (deterministic, no secrets in the digest input beyond the in-memory snapshot). */
export const digestWindowElements = (elements: ReadonlyArray<ComputerWindowAXElement>): string => {
  const lines = elements.map(canonicalElement).join('\n')
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let index = 0; index < lines.length; index += 1) {
    hash ^= BigInt(lines.charCodeAt(index) & 0xff)
    hash = (hash * prime) & mask
    const high = lines.charCodeAt(index) >> 8
    if (high !== 0) {
      hash ^= BigInt(high)
      hash = (hash * prime) & mask
    }
  }
  return hash.toString(16).padStart(16, '0')
}

const elementSignature = (element: ComputerWindowAXElement) => JSON.stringify([
  element.role,
  element.subrole ?? '',
  element.title ?? '',
  element.description ?? '',
  element.value ?? '',
  element.valueTruncated === true,
  element.enabled,
  element.focused,
  element.selected,
  element.bounds ?? null,
  element.actions ?? [],
])

/**
 * Text-free diff of two snapshots taken around one action.
 * Added/removed are counted by ref; changed counts same-ref nodes whose attributes differ.
 */
export const diffWindowSnapshots = (
  before: ReadonlyArray<ComputerWindowAXElement>,
  after: ReadonlyArray<ComputerWindowAXElement>,
  targetRef?: string,
) => {
  const beforeByRef = new Map(before.map((element) => [element.ref, element]))
  const afterByRef = new Map(after.map((element) => [element.ref, element]))
  let added = 0
  let removed = 0
  let changed = 0
  for (const [ref, element] of afterByRef) {
    const previous = beforeByRef.get(ref)
    if (!previous) {
      added += 1
    } else if (elementSignature(previous) !== elementSignature(element)) {
      changed += 1
    }
  }
  for (const ref of beforeByRef.keys()) {
    if (!afterByRef.has(ref)) {
      removed += 1
    }
  }
  let target: ComputerWindowActTargetSummary | undefined
  if (targetRef) {
    const previous = beforeByRef.get(targetRef)
    const next = afterByRef.get(targetRef)
    if (previous || next) {
      target = {
        ...(previous ? { roleBefore: previous.role } : {}),
        ...(next ? { roleAfter: next.role } : {}),
        ...(previous?.enabled !== undefined ? { enabledBefore: previous.enabled } : {}),
        ...(next?.enabled !== undefined ? { enabledAfter: next.enabled } : {}),
        ...(previous?.focused !== undefined ? { focusedBefore: previous.focused } : {}),
        ...(next?.focused !== undefined ? { focusedAfter: next.focused } : {}),
        ...(previous?.selected !== undefined ? { selectedBefore: previous.selected } : {}),
        ...(next?.selected !== undefined ? { selectedAfter: next.selected } : {}),
        titleChanged: (previous?.title ?? '') !== (next?.title ?? ''),
        valueChanged: (previous?.value ?? '') !== (next?.value ?? '') || (previous?.valueTruncated === true) !== (next?.valueTruncated === true),
        ...(previous ? { valueLengthBefore: (previous.value ?? '').length } : {}),
        ...(next ? { valueLengthAfter: (next.value ?? '').length } : {}),
        boundsChanged: JSON.stringify(previous?.bounds ?? null) !== JSON.stringify(next?.bounds ?? null),
      }
    }
  }
  return { added, removed, changed, ...(target ? { target } : {}) }
}
