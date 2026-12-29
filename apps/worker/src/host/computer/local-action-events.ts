// [INPUT]: Worker-side Computer action metadata (coordinates, target window bounds, action kind/outcome, stop reasons).
// [OUTPUT]: Text-free and image-free local action events on an in-process hub for the loopback SSE overlay stream.
// [POS]: Local desktop overlay event boundary; Agent Cursor overlay v1 wire compatible, decoupled from the desktop app.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  COMPUTER_LOCAL_ACTION_EVENT_VERSION,
  type ComputerActionEventType,
  type ComputerLocalActionEvent,
  type ComputerLocalActionEventKind,
  type ComputerLocalClick,
  type ComputerLocalOffset,
  type ComputerLocalPoint,
  type ComputerLocalWindowTarget,
  type ComputerRect,
} from '@shared/types'

export type ComputerLocalActionEventDraft = Omit<ComputerLocalActionEvent, 'v' | 'seq' | 'emittedAt'> & {
  emittedAt?: number
}

export type ComputerLocalActionProjection = Pick<
  ComputerLocalActionEvent,
  'kind' | 'point' | 'click' | 'windowPoint' | 'target' | 'input' | 'outcome'
>

export interface LocalComputerActionHub {
  publish(draft: ComputerLocalActionEventDraft): ComputerLocalActionEvent
  subscribe(listener: (event: ComputerLocalActionEvent) => void): () => void
  getRecent(): ComputerLocalActionEvent[]
  getSeq(): number
  reset(): void
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const readPoint = (data: Record<string, unknown> | undefined, prefix = ''): ComputerLocalOffset | undefined => {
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

const readButton = (value: unknown): ComputerLocalClick['button'] => (
  value === 'right' || value === 'middle' ? value : 'left'
)

const readClickCount = (data: Record<string, unknown>): number => {
  const raw = data.clickCount
  if (!isFiniteNumber(raw)) {
    return 1
  }
  return Math.max(1, Math.min(3, Math.round(raw)))
}

const readOutcome = (value: unknown): ComputerLocalActionEvent['outcome'] => (
  value === 'changed' || value === 'unchanged' || value === 'ok' || value === 'error' || value === 'stopped'
    ? value
    : undefined
)

const readInputAction = (value: unknown): ComputerLocalActionEvent['input'] => (
  value === 'press' || value === 'set_text' ? value : undefined
)

/** Worker event type -> overlay wire kind. Non-pointer input maps to idle (keeps the cursor resting). */
const overlayKindFor = (type: ComputerActionEventType, override?: ComputerLocalActionEventKind): ComputerLocalActionEventKind | null => {
  if (override) {
    return override
  }
  if (type === 'cursor' || type === 'click') {
    return type
  }
  if (type === 'type' || type === 'key' || type === 'scroll') {
    return 'idle'
  }
  return null
}

/**
 * Whitelist projection from a worker action event into overlay-safe overlay-v1 fields.
 * Never copies typed text, element titles/values, clipboard data, or images.
 */
export const projectComputerActionEvent = (input: {
  type: ComputerActionEventType
  data?: Record<string, unknown>
  displayId?: string
  kindOverride?: ComputerLocalActionEventKind
}) => {
  const kind = overlayKindFor(input.type, input.kindOverride)
  if (!kind) {
    return null
  }
  const data = input.data ?? {}
  const rawPoint = readPoint(data)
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
  const inputAction = readInputAction(data.input)
  const click: ComputerLocalClick | undefined = kind === 'click'
    ? { button: readButton(data.button), count: readClickCount(data) }
    : undefined
  const point: ComputerLocalPoint | undefined = kind === 'cursor' || kind === 'click'
    ? rawPoint
      ? { space: 'desktop-logical', x: rawPoint.x, y: rawPoint.y, ...(displayId ? { displayId } : {}) }
      : undefined
    : undefined
  const outcome = readOutcome(data.outcome)
  return {
    kind,
    ...(point ? { point } : {}),
    ...(click ? { click } : {}),
    ...(windowPoint ? { windowPoint } : {}),
    ...(target ? { target } : {}),
    ...(inputAction ? { input: inputAction } : {}),
    ...(outcome ? { outcome } : {}),
  } satisfies ComputerLocalActionProjection
}

/** Runtime allowlist at the hub boundary: unknown/future draft keys never reach the wire. */
const buildLocalActionEvent = (
  draft: ComputerLocalActionEventDraft,
  seq: number,
  emittedAt: number,
): ComputerLocalActionEvent => {
  const sessionId = draft.sessionId.trim().slice(0, 128) || 'computer-action'
  const actorId = draft.actor?.id?.trim().slice(0, 128)
  const actorName = draft.actor?.name?.trim().slice(0, 64)
  const pointDisplayId = draft.point?.displayId?.trim().slice(0, 64)
  const targetDisplayId = draft.target?.displayId?.trim().slice(0, 64)
  const stopReason = draft.stopReason?.trim().slice(0, 64)
  const inputAction = draft.input === 'press' || draft.input === 'set_text' ? draft.input : undefined
  const outcome = readOutcome(draft.outcome)
  const clickCount = draft.click && isFiniteNumber(draft.click.count)
    ? Math.max(1, Math.min(3, Math.round(draft.click.count)))
    : 1
  return {
    v: COMPUTER_LOCAL_ACTION_EVENT_VERSION,
    kind: draft.kind,
    origin: draft.origin,
    authoritative: draft.authoritative === true,
    ...(draft.demo === true ? { demo: true as const } : {}),
    sessionId,
    seq,
    emittedAt,
    ...(actorId ? {
      actor: {
        actorType: 'bot' as const,
        id: actorId,
        ...(actorName ? { name: actorName } : {}),
      },
    } : {}),
    ...(draft.point && draft.point.space === 'desktop-logical'
      ? {
          point: {
            space: 'desktop-logical' as const,
            x: draft.point.x,
            y: draft.point.y,
            ...(pointDisplayId ? { displayId: pointDisplayId } : {}),
          },
        }
      : {}),
    ...(draft.click ? { click: { button: draft.click.button, count: clickCount } } : {}),
    ...(draft.windowPoint ? { windowPoint: { x: draft.windowPoint.x, y: draft.windowPoint.y } } : {}),
    ...(draft.target ? {
      target: {
        windowId: draft.target.windowId.trim().slice(0, 64),
        bounds: {
          x: draft.target.bounds.x,
          y: draft.target.bounds.y,
          width: draft.target.bounds.width,
          height: draft.target.bounds.height,
        },
        ...(targetDisplayId ? { displayId: targetDisplayId } : {}),
      },
    } : {}),
    ...(inputAction ? { input: inputAction } : {}),
    ...(outcome ? { outcome } : {}),
    ...(stopReason ? { stopReason } : {}),
  }
}

export const createLocalComputerActionHub = (options: {
  maxBuffered?: number
  now?: () => number
} = {}): LocalComputerActionHub => {
  const maxBuffered = Math.max(1, options.maxBuffered ?? 256)
  const now = options.now ?? (() => Date.now())
  let seq = 0
  let buffer: ComputerLocalActionEvent[] = []
  const listeners = new Set<(event: ComputerLocalActionEvent) => void>()

  return {
    publish(draft) {
      seq += 1
      const emittedAt = draft.emittedAt ?? now()
      const event = buildLocalActionEvent(draft, seq, emittedAt)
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
