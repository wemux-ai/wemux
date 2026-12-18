// [INPUT]: Lease gating flag plus callbacks for pointer move/click/wheel, modifier keys, special keys, and text input.
// [OUTPUT]: Touch-friendly minimal remote desktop control pad (trackpad, click/scroll, modifier keys, soft text input).
// [POS]: Mobile WebView/browser touch mapping surface for ComputerConsole.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowDown, ArrowUp, CornerDownLeft, Delete, Keyboard, MousePointer2 } from 'lucide-react'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { cn } from '../../lib/utils'
import { useTranslation } from '../../lib/i18n/react'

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

export function ComputerConsoleMobileControls({
  holdingControl,
  onMove,
  onClick,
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
  const [textDraft, setTextDraft] = useState('')
  const pointerStateRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)

  const sendKeyTap = (code: string, key?: string) => {
    if (!holdingControl) return
    onKey(code, key, 'down', modifiers)
    onKey(code, key, 'up', modifiers)
  }

  const handleTrackpadPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!holdingControl) return
    event.preventDefault()
    pointerStateRef.current = {
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best-effort.
    }
  }

  const handleTrackpadPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = pointerStateRef.current
    if (!state || state.pointerId !== event.pointerId || !holdingControl) return
    const dx = event.clientX - state.lastX
    const dy = event.clientY - state.lastY
    state.lastX = event.clientX
    state.lastY = event.clientY
    if (!state.moved && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 4) {
      state.moved = true
    }
    if (state.moved && (dx !== 0 || dy !== 0)) {
      onMove(dx, dy)
    }
  }

  const finishTrackpadPointer = (event: ReactPointerEvent<HTMLDivElement>, allowClick: boolean) => {
    const state = pointerStateRef.current
    if (!state || state.pointerId !== event.pointerId) return
    pointerStateRef.current = null
    if (allowClick && !state.moved && holdingControl) {
      onClick('left')
    }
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
      className={cn('border-t border-border bg-background px-3 py-3 text-foreground', className)}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
        <div
          role="presentation"
          aria-label={t('computers.console.mobile.trackpad')}
          className={cn(
            'relative flex h-36 touch-none select-none items-center justify-center rounded-lg border border-border-strong bg-muted/30 text-xs text-muted-foreground',
            holdingControl ? 'cursor-crosshair' : 'opacity-55',
          )}
          onPointerDown={handleTrackpadPointerDown}
          onPointerMove={handleTrackpadPointerMove}
          onPointerUp={(event) => finishTrackpadPointer(event, true)}
          onPointerCancel={(event) => finishTrackpadPointer(event, false)}
        >
          <MousePointer2 className="mr-2 h-4 w-4" />
          {holdingControl ? t('computers.console.mobile.trackpadReady') : t('computers.console.mobile.trackpadDisabled')}
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
