// [INPUT]: Computer overlay state (BOT cursor/click ripples/typing/waiting approval) and primary display logical size.
// [OUTPUT]: Pointer-events-none overlay with BOT avatar cursor, name tag, click ripple, typing/approval status.
// [POS]: Computer console overlay surface (P2); reuses canvas coordinate space and restrained dark styling.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerActionActor } from '@shared/types'
import { cn } from '../../lib/utils'
import type { ComputerOverlayState } from './use-computer-events'

export interface ComputerActionOverlayProps {
  overlay: ComputerOverlayState
  logicalWidth: number
  logicalHeight: number
  className?: string
}

const actorLabel = (actor: ComputerActionActor) => actor.name || actor.id

const actorInitials = (actor: ComputerActionActor) => {
  const label = actorLabel(actor).trim()
  if (!label) return actor.actorType === 'bot' ? 'B' : '你'
  return label.slice(0, 2)
}

export function ComputerActionOverlay({
  overlay,
  logicalWidth,
  logicalHeight,
  className,
}: ComputerActionOverlayProps) {
  const safeWidth = Math.max(1, logicalWidth)
  const safeHeight = Math.max(1, logicalHeight)
  const toPercent = (x: number, y: number) => ({
    left: `${Math.max(0, Math.min(100, (x / safeWidth) * 100))}%`,
    top: `${Math.max(0, Math.min(100, (y / safeHeight) * 100))}%`,
  })
  const activeActor = overlay.cursor?.actor ?? overlay.activeActor
  const isBot = activeActor?.actorType === 'bot'

  return (
    <div
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
      data-computer-overlay="true"
      data-overlay-state={overlay.state}
    >
      {overlay.ripples.map((ripple) => (
        <span
          key={ripple.id}
          className={cn(
            'absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2',
            ripple.actor.actorType === 'bot'
              ? 'border-amber-300/80 bg-amber-300/15'
              : 'border-sky-300/80 bg-sky-300/15',
          )}
          style={toPercent(ripple.x, ripple.y)}
        />
      ))}

      {overlay.cursor ? (
        <div
          className="absolute -translate-x-2 -translate-y-2 transition-[left,top] duration-75 ease-linear"
          style={toPercent(overlay.cursor.x, overlay.cursor.y)}
        >
          <div className="flex items-start gap-1.5">
            <span
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-semibold shadow-lg ring-2 ring-black/50',
                isBot
                  ? 'border-amber-300/70 bg-amber-500/90 text-amber-950'
                  : 'border-sky-300/70 bg-sky-500/90 text-sky-950',
              )}
            >
              {actorInitials(overlay.cursor.actor)}
            </span>
            <span
              className={cn(
                'mt-6 max-w-[160px] truncate rounded-md border px-2 py-0.5 text-[11px] shadow-lg backdrop-blur',
                isBot
                  ? 'border-amber-300/30 bg-black/70 text-amber-100'
                  : 'border-sky-300/30 bg-black/70 text-sky-100',
              )}
            >
              {actorLabel(overlay.cursor.actor)}
              {overlay.typing && overlay.typing.actor.id === overlay.cursor.actor.id ? ' · 正在输入…' : ''}
            </span>
          </div>
        </div>
      ) : null}

      {overlay.typing && !overlay.cursor ? (
        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-md border border-amber-300/30 bg-black/70 px-2 py-1 text-[11px] text-amber-100 shadow-lg backdrop-blur">
          <span>{actorLabel(overlay.typing.actor)} 正在输入</span>
          <span className="inline-flex gap-0.5">
            <span className="h-1 w-1 animate-bounce rounded-full bg-amber-200 [animation-delay:-0.2s]" />
            <span className="h-1 w-1 animate-bounce rounded-full bg-amber-200 [animation-delay:-0.1s]" />
            <span className="h-1 w-1 animate-bounce rounded-full bg-amber-200" />
          </span>
        </div>
      ) : null}

      {overlay.state === 'waiting_approval' ? (
        <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-md border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-100 shadow-lg backdrop-blur">
          {activeActor ? `${actorLabel(activeActor)} 正在等待你的确认` : '正在等待你的确认'}
        </div>
      ) : null}
    </div>
  )
}
