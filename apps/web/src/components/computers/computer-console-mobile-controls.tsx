// [INPUT]: Lease gating flag plus callbacks for pointer move/button/wheel, modifier keys, special keys, and text input.
// [OUTPUT]: Touch-friendly remote desktop control pad (trackpad with two-finger scroll and drag mode, arrow pad with hold repeat, click/scroll, modifier keys, soft text input).
// [POS]: Mobile WebView/browser touch mapping surface for ComputerConsole.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, Delete, Keyboard, MousePointer2, Move } from 'lucide-react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { cn } from '../../lib/utils'
import { useTranslation } from '../../lib/i18n/react'
import {
  MOBILE_ARROW_KEYS,
  averagePointerPosition,
  mapTwoFingerScrollDelta,
  resolveTrackpadPointerEnd,
  type MobileArrowDirection,
} from './computer-mobile-gestures'

export type MobileKeyboardModifiers = {
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

export interface ComputerConsoleMobileControlsProps {
  holdingControl: boolean
  onMove: (deltaX: number, deltaY: number) => void
  onClick: (button: 'left' | 'right' | 'middle') => void
  onPointerButton: (button: 'left' | 'right' | 'middle', action: 'down' | 'up') => void
  onWheel: (deltaX: number, deltaY: number) => void
  onKey: (code: string, key: string | undefined, action: 'down' | 'up', modifiers: MobileKeyboardModifiers) => void
  onText: (text: string) => void
  className?: string
}

const MODIFIER_BUTTONS: Array<{ key: keyof MobileKeyboardModifiers; code: string; label: string }> = [
  { key: 'ctrl', code: 'ControlLeft', label: 'Ctrl' },
  { key: 'alt', code: 'AltLeft', label: 'Alt' },
  { key: 'shift', code: 'ShiftLeft', label: 'Shift' },
  { key: 'meta', code: 'MetaLeft', label: '⌘' },
]

const ARROW_BUTTONS: Array<{ direction: MobileArrowDirection; icon: typeof ArrowUp }> = [
  { direction: 'up', icon: ArrowUp },
  { direction: 'left', icon: ArrowLeft },
  { direction: 'down', icon: ArrowDown },
  { direction: 'right', icon: ArrowRight },
]

const ARROW_HOLD_DELAY_MS = 350
const ARROW_HOLD_REPEAT_MS = 80

interface GestureState {
  pointerId: number | null
  moved: boolean
  dragging: boolean
  lastCentroid: { x: number; y: number } | null
}

export function ComputerConsoleMobileControls({
  holdingControl,
  onMove,
  onClick,
  onPointerButton,
  onWheel,
  onKey,
  onText,
  className,
}: ComputerConsoleMobileControlsProps) {
  const { t } = useTranslation()
  const [modifiers, setModifiers] = useState<MobileKeyboardModifiers>({
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
  })
  const [dragMode, setDragMode] = useState(false)
  const [textDraft, setTextDraft] = useState('')
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const gestureRef = useRef<GestureState>({
    pointerId: null,
    moved: false,
    dragging: false,
    lastCentroid: null,
  })
  const arrowTimersRef = useRef<Map<MobileArrowDirection, {
    timeout: ReturnType<typeof setTimeout> | null
    interval: ReturnType<typeof setInterval> | null
  }>>(new Map())
  const onKeyRef = useRef(onKey)
  onKeyRef.current = onKey
  const onPointerButtonRef = useRef(onPointerButton)
  onPointerButtonRef.current = onPointerButton
  const modifiersRef = useRef(modifiers)
  modifiersRef.current = modifiers

  const releaseActiveDrag = useCallback(() => {
    const gesture = gestureRef.current
    if (!gesture.dragging) return
    gesture.dragging = false
    onPointerButtonRef.current('left', 'up')
  }, [])

  const stopArrow = useCallback((direction: MobileArrowDirection) => {
    const pending = arrowTimersRef.current.get(direction)
    if (!pending) return
    if (pending.timeout) clearTimeout(pending.timeout)
    if (pending.interval) clearInterval(pending.interval)
    arrowTimersRef.current.delete(direction)
    const key = MOBILE_ARROW_KEYS[direction]
    onKeyRef.current(key.code, key.key, 'up', modifiersRef.current)
  }, [])

  const stopAllArrows = useCallback(() => {
    for (const direction of [...arrowTimersRef.current.keys()]) {
      stopArrow(direction)
    }
  }, [stopArrow])

  useEffect(() => {
    if (holdingControl) return
    releaseActiveDrag()
    pointersRef.current.clear()
    gestureRef.current = { pointerId: null, moved: false, dragging: false, lastCentroid: null }
    stopAllArrows()
  }, [holdingControl, releaseActiveDrag, stopAllArrows])

  useEffect(() => () => {
    releaseActiveDrag()
    stopAllArrows()
  }, [releaseActiveDrag, stopAllArrows])

  const sendKeyTap = (code: string, key?: string) => {
    if (!holdingControl) return
    onKey(code, key, 'down', modifiers)
    onKey(code, key, 'up', modifiers)
  }

  const startArrow = (direction: MobileArrowDirection, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!holdingControl) return
    event.preventDefault()
    if (arrowTimersRef.current.has(direction)) return
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best-effort.
    }
    const key = MOBILE_ARROW_KEYS[direction]
    onKeyRef.current(key.code, key.key, 'down', modifiersRef.current)
    const timer = {
      timeout: null as ReturnType<typeof setTimeout> | null,
      interval: null as ReturnType<typeof setInterval> | null,
    }
    timer.timeout = setTimeout(() => {
      timer.timeout = null
      timer.interval = setInterval(() => {
        if (!holdingControl) return
        onKeyRef.current(key.code, key.key, 'down', modifiersRef.current)
      }, ARROW_HOLD_REPEAT_MS)
    }, ARROW_HOLD_DELAY_MS)
    arrowTimersRef.current.set(direction, timer)
  }

  const finishArrow = (direction: MobileArrowDirection, event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    stopArrow(direction)
  }

  const handleTrackpadPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!holdingControl) return
    event.preventDefault()
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best-effort.
    }
    const pointerCount = pointersRef.current.size
    if (pointerCount === 1) {
      gestureRef.current = {
        pointerId: event.pointerId,
        moved: false,
        dragging: dragMode,
        lastCentroid: null,
      }
      if (dragMode) {
        onPointerButtonRef.current('left', 'down')
      }
    } else if (pointerCount === 2) {
      releaseActiveDrag()
      gestureRef.current.moved = true
      gestureRef.current.dragging = false
      const centroid = averagePointerPosition([...pointersRef.current.values()])
      gestureRef.current.lastCentroid = centroid
    }
  }

  const handleTrackpadPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!holdingControl) return
    const current = pointersRef.current.get(event.pointerId)
    if (!current) return
    const gesture = gestureRef.current
    const singleDx = event.clientX - current.x
    const singleDy = event.clientY - current.y
    current.x = event.clientX
    current.y = event.clientY
    if (pointersRef.current.size >= 2) {
      const centroid = averagePointerPosition([...pointersRef.current.values()])
      if (!centroid) return
      const previous = gesture.lastCentroid
      gesture.lastCentroid = centroid
      gesture.moved = true
      if (!previous) return
      const wheel = mapTwoFingerScrollDelta(centroid.x - previous.x, centroid.y - previous.y)
      if (wheel.deltaX !== 0 || wheel.deltaY !== 0) {
        onWheel(wheel.deltaX, wheel.deltaY)
      }
      return
    }
    if (gesture.pointerId !== event.pointerId) {
      return
    }
    if (!gesture.moved && Math.hypot(singleDx, singleDy) > 4) {
      gesture.moved = true
    }
    if (singleDx !== 0 || singleDy !== 0) {
      onMove(singleDx, singleDy)
    }
  }

  const finishTrackpadPointer = (event: ReactPointerEvent<HTMLDivElement>, allowClick: boolean) => {
    const pointer = pointersRef.current.get(event.pointerId)
    pointersRef.current.delete(event.pointerId)
    const gesture = gestureRef.current
    if (gesture.pointerId !== event.pointerId) {
      if (pointersRef.current.size === 0) {
        gestureRef.current = { pointerId: null, moved: false, dragging: false, lastCentroid: null }
      }
      return
    }
    if (pointersRef.current.size > 0) {
      if (gesture.dragging) {
        gesture.dragging = false
        onPointerButtonRef.current('left', 'up')
      }
      const remainingId = [...pointersRef.current.keys()][0] ?? null
      gestureRef.current = {
        pointerId: remainingId,
        moved: true,
        dragging: false,
        lastCentroid: null,
      }
      return
    }
    const end = resolveTrackpadPointerEnd({
      allowClick,
      moved: gesture.moved || !pointer,
      dragMode: gesture.dragging,
    })
    gestureRef.current = { pointerId: null, moved: false, dragging: false, lastCentroid: null }
    if (end.releaseDrag) {
      gesture.dragging = false
      onPointerButtonRef.current('left', 'up')
    }
    if (end.click && holdingControl) {
      onClick('left')
    }
  }

  const toggleDragMode = () => {
    if (dragMode) {
      releaseActiveDrag()
    }
    setDragMode((current) => !current)
  }

  const submitText = () => {
    const next = textDraft
    if (!next || !holdingControl) return
    onText(next)
    setTextDraft('')
  }

  return (
    <section
      aria-label={t('computers.console.mobile.controls')}
      className={cn('max-h-[55dvh] shrink-0 overflow-y-auto overscroll-contain border-t border-border bg-background px-3 py-3 text-foreground', className)}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
        <div
          role="presentation"
          aria-label={t('computers.console.mobile.trackpad')}
          data-drag-mode={dragMode ? 'true' : 'false'}
          className={cn(
            'relative flex h-36 touch-none select-none items-center justify-center rounded-lg border border-border-strong bg-muted/30 text-center text-xs text-muted-foreground',
            holdingControl ? 'cursor-crosshair' : 'opacity-55',
            dragMode && 'border-amber-500/60 bg-amber-500/5',
          )}
          onPointerDown={handleTrackpadPointerDown}
          onPointerMove={handleTrackpadPointerMove}
          onPointerUp={(event) => finishTrackpadPointer(event, true)}
          onPointerCancel={(event) => finishTrackpadPointer(event, false)}
          onContextMenu={(event) => event.preventDefault()}
        >
          <MousePointer2 className="mr-2 h-4 w-4 shrink-0" />
          <span className="px-2">
            {holdingControl
              ? dragMode
                ? t('computers.console.mobile.trackpadDragMode')
                : t('computers.console.mobile.trackpadReady')
              : t('computers.console.mobile.trackpadDisabled')}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={dragMode ? 'default' : 'outline'}
            disabled={!holdingControl}
            aria-pressed={dragMode}
            onClick={toggleDragMode}
          >
            <Move className="h-3.5 w-3.5" />
            {t('computers.console.mobile.dragMode')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => onClick('left')}>
            {t('computers.console.mobile.leftClick')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => onClick('right')}>
            {t('computers.console.mobile.rightClick')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => onWheel(0, 120)}>
            <ArrowUp className="h-3.5 w-3.5" />
            {t('computers.console.mobile.scrollUp')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => onWheel(0, -120)}>
            <ArrowDown className="h-3.5 w-3.5" />
            {t('computers.console.mobile.scrollDown')}
          </Button>
        </div>

        <div
          className="grid grid-cols-3 gap-1.5"
          role="group"
          aria-label={t('computers.console.mobile.arrows')}
        >
          <span />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!holdingControl}
            aria-label={t('computers.console.mobile.arrowUp')}
            className="touch-none select-none"
            onPointerDown={(event) => startArrow('up', event)}
            onPointerUp={(event) => finishArrow('up', event)}
            onPointerCancel={(event) => finishArrow('up', event)}
            onPointerLeave={(event) => finishArrow('up', event)}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
          <span />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!holdingControl}
            aria-label={t('computers.console.mobile.arrowLeft')}
            className="touch-none select-none"
            onPointerDown={(event) => startArrow('left', event)}
            onPointerUp={(event) => finishArrow('left', event)}
            onPointerCancel={(event) => finishArrow('left', event)}
            onPointerLeave={(event) => finishArrow('left', event)}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!holdingControl}
            aria-label={t('computers.console.mobile.arrowDown')}
            className="touch-none select-none"
            onPointerDown={(event) => startArrow('down', event)}
            onPointerUp={(event) => finishArrow('down', event)}
            onPointerCancel={(event) => finishArrow('down', event)}
            onPointerLeave={(event) => finishArrow('down', event)}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ArrowDown className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!holdingControl}
            aria-label={t('computers.console.mobile.arrowRight')}
            className="touch-none select-none"
            onPointerDown={(event) => startArrow('right', event)}
            onPointerUp={(event) => finishArrow('right', event)}
            onPointerCancel={(event) => finishArrow('right', event)}
            onPointerLeave={(event) => finishArrow('right', event)}
            onContextMenu={(event) => event.preventDefault()}
          >
            <ArrowRight className="h-4 w-4" />
          </Button>
          <span />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {MODIFIER_BUTTONS.map((item) => (
            <Button
              key={item.key}
              type="button"
              size="sm"
              variant={modifiers[item.key] ? 'default' : 'outline'}
              disabled={!holdingControl}
              aria-pressed={modifiers[item.key]}
              onClick={() => {
                setModifiers((current) => ({ ...current, [item.key]: !current[item.key] }))
              }}
            >
              {item.label}
            </Button>
          ))}
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => sendKeyTap('Backspace', 'Backspace')}>
            <Delete className="h-3.5 w-3.5" />
            {t('computers.console.mobile.backspace')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => sendKeyTap('Enter', 'Enter')}>
            <CornerDownLeft className="h-3.5 w-3.5" />
            {t('computers.console.mobile.enter')}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => sendKeyTap('Escape', 'Escape')}>
            Esc
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!holdingControl} onClick={() => sendKeyTap('Tab', 'Tab')}>
            Tab
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Keyboard className="h-4 w-4 shrink-0 text-muted-foreground" />
          <Input
            value={textDraft}
            onChange={(event) => setTextDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitText()
              }
            }}
            disabled={!holdingControl}
            placeholder={t('computers.console.mobile.textPlaceholder')}
            aria-label={t('computers.console.mobile.textLabel')}
            className="h-9 rounded-lg"
          />
          <Button type="button" size="sm" disabled={!holdingControl || !textDraft} onClick={submitText}>
            {t('computers.console.mobile.sendText')}
          </Button>
        </div>
      </div>
    </section>
  )
}
