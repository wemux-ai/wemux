// [INPUT]: Worker-side Computer action metadata (coordinates, target window bounds, action kind/outcome, stop reasons).
// [OUTPUT]: Text-free and image-free local action events on an in-process hub for the loopback SSE overlay stream.
// [POS]: Local desktop overlay event boundary; decoupled from the desktop app so the overlay can subscribe over loopback.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  COMPUTER_LOCAL_ACTION_EVENT_VERSION,
  type ComputerActionEventType,
  type ComputerLocalActionEvent,
  type ComputerLocalActionEventKind,
  type ComputerLocalPoint,
  type ComputerLocalWindowTarget,
  type ComputerRect,
} from '@shared/types'

export type ComputerLocalActionEventDraft = Omit<ComputerLocalActionEvent, 'version' | 'seq' | 'at'> & {
  at?: string
  computerId: string
}

export interface LocalComputerActionHub {
  publish(draft: ComputerLocalActionEventDraft): ComputerLocalActionEvent
  subscribe(listener: (event: ComputerLocalActionEvent) => void): () => void
  getRecent(): ComputerLocalActionEvent[]
  getSeq(): number
  reset(): void
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const readPoint = (data: Record<string, unknown> | undefined, prefix = ''): ComputerLocalPoint | undefined => {
  const x = data?.[`${prefix}x`]
  const y = data?.[`${prefix}y`]
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
    return undefined
  }
  return { x, y }
}

const readRect = (value: unknown): ComputerRect | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const record = value as Record<string, unknown>
  if (
    !isFiniteNumber(record.x) || !isFiniteNumber(record.y)
    || !isFiniteNumber(record.width) || !isFiniteNumber(record.height)
    || record.width <= 0 || record.height <= 0
  ) {
    return undefined
  }
  return { x: record.x, y: record.y, width: record.width, height: record.height }
}

const readText = (value: unknown, maxLength = 64): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined
)

const LOCAL_KIND_BY_EVENT_TYPE: Partial<Record<ComputerActionEventType, ComputerLocalActionEventKind>> = {
  cursor: 'cursor',
  click: 'click',
  type: 'type',
  key: 'key',
  scroll: 'scroll',
}

/**
 * Whitelist projection from a worker action event into overlay-safe fields.
 * Never copies typed text, element titles/values, clipboard data, or images.
 */
export const projectComputerActionEvent = (input: {
  type: ComputerActionEventType
  data?: Record<string, unknown>
  displayId?: string
  kindOverride?: ComputerLocalActionEventKind
}) => {
  const kind = input.kindOverride ?? LOCAL_KIND_BY_EVENT_TYPE[input.type]
  if (!kind) {
    return null
  }
  const data = input.data ?? {}
  const point = readPoint(data)
  const nestedWindowPoint = data.windowPoint && typeof data.windowPoint === 'object' && !Array.isArray(data.windowPoint)
    ? data.windowPoint as Record<string, unknown>
    : null
  const windowPoint = nestedWindowPoint ? readPoint(nestedWindowPoint) : readPoint(data, 'windowPoint')
  const windowId = readText(data.windowId, 32)
  const windowBounds = readRect(data.windowBounds)
  const displayId = readText(data.displayId, 32) ?? readText(input.displayId, 32)
  const target: ComputerLocalWindowTarget | undefined = windowId && windowBounds
    ? { windowId, bounds: windowBounds, ...(displayId ? { displayId } : {}) }
    : undefined
  const inputAction = readText(data.input, 24)
  const chars = kind === 'type' && isFiniteNumber(data.chars) ? Math.max(0, Math.round(data.chars)) : undefined
  const outcome = kind === 'action_end' && typeof data.outcome === 'string'
    ? (['changed', 'unchanged', 'ok', 'error', 'stopped'].includes(data.outcome) ? data.outcome as 'changed' | 'unchanged' | 'ok' | 'error' | 'stopped' : undefined)
    : undefined
  return {
    kind,
    ...(point ? { coordinateSpace: 'desktop-logical' as const, point } : {}),
    ...(windowPoint ? { windowPoint } : {}),
    ...(target ? { target } : {}),
    ...(displayId ? { displayId } : {}),
    ...(inputAction ? { input: inputAction } : {}),
    ...(chars !== undefined ? { chars } : {}),
    ...(outcome ? { outcome } : {}),
  }
}

export const createLocalComputerActionHub = (options: {
  maxBuffered?: number
  now?: () => string
} = {}): LocalComputerActionHub => {
  const maxBuffered = Math.max(1, options.maxBuffered ?? 256)
  const now = options.now ?? (() => new Date().toISOString())
  let seq = 0
  let buffer: ComputerLocalActionEvent[] = []
  const listeners = new Set<(event: ComputerLocalActionEvent) => void>()

  return {
    publish(draft) {
      seq += 1
      const { at: draftAt, ...rest } = draft
      const event: ComputerLocalActionEvent = {
        ...rest,
        version: COMPUTER_LOCAL_ACTION_EVENT_VERSION,
        seq,
        at: draftAt ?? now(),
      }
      buffer.push(event)
      if (buffer.length > maxBuffered) {
        buffer = buffer.slice(buffer.length - maxBuffered)
      }
      for (const listener of [...listeners]) {
        try {
          listener(event)
        } catch (error) {
          console.error('[local-computer-events] listener failed', error instanceof Error ? error.message : String(error))
        }
      }
      return event
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getRecent: () => [...buffer],
    getSeq: () => seq,
    reset() {
      seq = 0
      buffer = []
      listeners.clear()
    },
  }
}

/** Worker-process singleton consumed by the runtime controller and the loopback SSE route. */
export const hostComputerLocalActionHub = createLocalComputerActionHub()

/** JSON payload for `event: computer.action`; never contains data URLs or binary payloads. */
export const formatLocalActionEventSse = (event: ComputerLocalActionEvent): string => (
  `event: computer.action\ndata: ${JSON.stringify(event)}\n\n`
)
