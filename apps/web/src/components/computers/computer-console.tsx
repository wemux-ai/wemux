// [INPUT]: Computer id (route param), owner Computer DTO, viewer desktop hook state, and media frame renderer.
// [OUTPUT]: Full-screen remote desktop console with canvas/WebCodecs rendering, lease banner/actions, gated pointer/keyboard/text capture, status strip, and mobile touch controls.
// [POS]: `/computers/$computerId` page surface; browser/mobile viewer UI for Computer remote desktop.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  Bot,
  CircleAlert,
  LoaderCircle,
  Monitor,
  MousePointer2,
  RefreshCw,
  Wifi,
  WifiOff,
} from 'lucide-react'
import type { ComputerApprovalRequestRecord, ComputerDto, DesktopMediaFrameHeader } from '@shared/types'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { useTranslation } from '../../lib/i18n/react'
import { api } from '../../lib/api'
import { cn } from '../../lib/utils'
import { createComputerFrameRenderer, type ComputerFrameRenderer } from './computer-frame-renderer'
import {
  clampWheelDelta,
  mapTrackpadDelta,
  normalizeViewerPointer,
  readErrorCode,
  readErrorMessage,
  readErrorStatus,
  sanitizeDesktopTextEvent,
} from './computer-desktop-protocol'
import { useComputerDesktop } from './use-computer-desktop'
import { useComputerEvents } from './use-computer-events'
import { ComputerActionOverlay } from './computer-action-overlay'
import { ComputerLeaseBanner } from './computer-lease-banner'
import { ComputerBotBindingsPanel } from './computer-bot-bindings-panel'
import {
  ComputerConsoleMobileControls,
  type MobileKeyboardModifiers,
} from './computer-console-mobile-controls'

export interface ComputerConsoleProps {
  computerId: string
}

const MOBILE_CONTROL_WIDTH_QUERY = '(max-width: 767px)'
const COARSE_POINTER_QUERY = '(pointer: coarse)'

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

const readKeyboardModifiers = (event: KeyboardEvent): string[] => {
  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('ctrl')
  if (event.altKey) modifiers.push('alt')
  if (event.shiftKey) modifiers.push('shift')
  if (event.metaKey) modifiers.push('meta')
  return modifiers
}

const readMobileModifiers = (modifiers: MobileKeyboardModifiers): string[] => {
  const output: string[] = []
  if (modifiers.ctrl) output.push('ctrl')
  if (modifiers.alt) output.push('alt')
  if (modifiers.shift) output.push('shift')
  if (modifiers.meta) output.push('meta')
  return output
}

const readPointerButton = (button: number): 'left' | 'right' | 'middle' | null => {
  if (button === 0) return 'left'
  if (button === 1) return 'middle'
  if (button === 2) return 'right'
  return null
}

export function ComputerConsole({ computerId }: ComputerConsoleProps) {
  const { t } = useTranslation()
  const [computer, setComputer] = useState<ComputerDto | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadStatus, setLoadStatus] = useState<number | null>(null)
  const [connectionNonce, setConnectionNonce] = useState(0)
  const [windowFocused, setWindowFocused] = useState(true)
  const [isTouchDevice, setIsTouchDevice] = useState(false)
  const [isNarrowViewport, setIsNarrowViewport] = useState(false)
  const [desktopTextDraft, setDesktopTextDraft] = useState('')
  const [bindingsOpen, setBindingsOpen] = useState(false)
  const [pendingApprovals, setPendingApprovals] = useState<ComputerApprovalRequestRecord[]>([])
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null)
  const [rendererStats, setRendererStats] = useState<{
    decodedFrames: number
    droppedFrames: number
    decodeErrors: number
    lastError?: string
  } | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<ComputerFrameRenderer | null>(null)
  const lastPointerRef = useRef({ x: 0.5, y: 0.5 })
  const pressedKeysRef = useRef<Set<string>>(new Set())
  const pressedButtonsRef = useRef<Map<number, { button: 'left' | 'right' | 'middle'; x: number; y: number }>>(new Map())

  const loadComputer = useCallback(async () => {
    try {
      const next = await api.getComputer(computerId)
      setComputer(next)
      setLoadState('ready')
      setLoadError(null)
      setLoadStatus(null)
    } catch (error) {
      setLoadState('error')
      setLoadError(readErrorMessage(error))
      setLoadStatus(readErrorStatus(error) ?? null)
    }
  }, [computerId])

  const refreshApprovals = useCallback(async () => {
    try {
      const response = await api.listComputerApprovals(computerId)
      setPendingApprovals(response.approvals ?? [])
    } catch {
      // Approvals endpoint is best-effort; console connection state remains authoritative.
    }
  }, [computerId])

  useEffect(() => {
    setLoadState('loading')
    void loadComputer()
  }, [loadComputer])

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        void loadComputer()
      }
    }
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadComputer()
      }
    }, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', refresh)
    }
  }, [loadComputer])

  useEffect(() => {
    const readMedia = () => {
      setIsTouchDevice(typeof window.matchMedia === 'function' && window.matchMedia(COARSE_POINTER_QUERY).matches)
      setIsNarrowViewport(typeof window.matchMedia === 'function' && window.matchMedia(MOBILE_CONTROL_WIDTH_QUERY).matches)
    }
    readMedia()
    window.addEventListener('resize', readMedia)
    return () => window.removeEventListener('resize', readMedia)
  }, [])

  const canConnect = Boolean(
    computer
    && computer.approvalStatus === 'approved'
    && computer.accessPolicy.allowRemoteDesktop
    && computer.online,
  )

  const handleFrame = useCallback((header: DesktopMediaFrameHeader, payload: Uint8Array) => {
    rendererRef.current?.pushFrame(header, payload)
  }, [])

  const desktop = useComputerDesktop({
    computerId,
    enabled: canConnect,
    connectionKey: connectionNonce,
    onFrame: handleFrame,
  })

  const computerEvents = useComputerEvents({
    computerId,
    enabled: canConnect,
    onApprovalSignal: () => void refreshApprovals(),
  })

  useEffect(() => {
    if (!canConnect) {
      setPendingApprovals([])
      return
    }
    void refreshApprovals()
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshApprovals()
      }
    }, 4_000)
    return () => clearInterval(interval)
  }, [canConnect, refreshApprovals, computerEvents.approvalSignal])

  const {
    phase,
    error,
    errorCode,
    sessionState,
    lease,
    holdingControl,
    controlLost,
    leaseRejection,
    inputRejectionReason,
    latencyMs,
    stats,
    pendingControlAction,
    activeDisplayId,
    displayError,
    acquireControl,
    takeoverControl,
    releaseControl,
    selectDisplay,
    sendInput,
    disconnect,
  } = desktop

  const captureActive = holdingControl && windowFocused && phase === 'connected'

  const releasePressedInputs = useCallback(() => {
    const keys = [...pressedKeysRef.current]
    pressedKeysRef.current.clear()
    const buttons = [...pressedButtonsRef.current.values()]
    pressedButtonsRef.current.clear()
    for (const code of keys) {
      sendInput({ kind: 'key.up', code })
    }
    for (const button of buttons) {
      sendInput({
        kind: 'pointer.button',
        button: button.button,
        action: 'up',
        x: button.x,
        y: button.y,
      })
    }
  }, [sendInput])

  useEffect(() => {
    if (!canConnect) {
      return
    }
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }
    const renderer = createComputerFrameRenderer(canvas)
    rendererRef.current = renderer
    const statsInterval = setInterval(() => {
      setRendererStats(renderer.getStats())
    }, 1_000)
    return () => {
      clearInterval(statsInterval)
      renderer.dispose()
      if (rendererRef.current === renderer) {
        rendererRef.current = null
      }
    }
  }, [canConnect])

  useEffect(() => {
    if (!holdingControl) {
      releasePressedInputs()
      setRendererStats(null)
    }
  }, [holdingControl, releasePressedInputs])

  useEffect(() => {
    const handleWindowBlur = () => {
      setWindowFocused(false)
      releasePressedInputs()
    }
    const handleWindowFocus = () => {
      setWindowFocused(true)
    }
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [releasePressedInputs])

  useEffect(() => {
    if (!holdingControl || !windowFocused) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || isEditableTarget(event.target)) {
        return
      }
      if (!event.code) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      pressedKeysRef.current.add(event.code)
      sendInput({
        kind: 'key.down',
        code: event.code,
        key: event.key,
        modifiers: readKeyboardModifiers(event),
      })
    }
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.isComposing || isEditableTarget(event.target)) {
        return
      }
      const wasPressed = pressedKeysRef.current.delete(event.code)
      event.preventDefault()
      event.stopPropagation()
      if (!wasPressed) {
        return
      }
      sendInput({
        kind: 'key.up',
        code: event.code,
        key: event.key,
        modifiers: readKeyboardModifiers(event),
      })
    }
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    window.addEventListener('keyup', handleKeyUp, { capture: true })
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
      window.removeEventListener('keyup', handleKeyUp, { capture: true })
    }
  }, [holdingControl, windowFocused, sendInput])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !canConnect) {
      return
    }
    const handleWheel = (event: WheelEvent) => {
      if (!captureActive) {
        return
      }
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const point = normalizeViewerPointer(event.clientX, event.clientY, rect)
      if (point) {
        lastPointerRef.current = point
      }
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      sendInput({
        kind: 'pointer.wheel',
        x: lastPointerRef.current.x,
        y: lastPointerRef.current.y,
        deltaX: clampWheelDelta(event.deltaX, scale),
        deltaY: clampWheelDelta(event.deltaY, scale),
      })
    }
    canvas.addEventListener('wheel', handleWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', handleWheel)
  }, [canConnect, captureActive, sendInput])

  useEffect(() => {
    if (!canConnect) {
      disconnect()
    }
  }, [canConnect, disconnect])

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const point = normalizeViewerPointer(event.clientX, event.clientY, canvas.getBoundingClientRect())
    if (!point) return
    lastPointerRef.current = point
    if (!captureActive) return
    sendInput({ kind: 'pointer.move', ...point })
  }

  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!captureActive) {
      return
    }
    const canvas = canvasRef.current
    if (!canvas) return
    const point = normalizeViewerPointer(event.clientX, event.clientY, canvas.getBoundingClientRect())
    if (!point) return
    const button = readPointerButton(event.button)
    if (!button) return
    event.preventDefault()
    lastPointerRef.current = point
    canvas.focus({ preventScroll: true })
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best-effort.
    }
    pressedButtonsRef.current.set(event.pointerId, { button, ...point })
    sendInput({ kind: 'pointer.button', button, action: 'down', ...point })
  }

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pressed = pressedButtonsRef.current.get(event.pointerId)
    if (!pressed) {
      return
    }
    pressedButtonsRef.current.delete(event.pointerId)
    event.preventDefault()
    sendInput({
      kind: 'pointer.button',
      button: pressed.button,
      action: 'up',
      x: lastPointerRef.current.x,
      y: lastPointerRef.current.y,
    })
  }

  const handleReleaseControl = () => {
    releasePressedInputs()
    releaseControl()
  }

  const respondApproval = async (approvalId: string, decision: 'approve' | 'reject') => {
    setApprovalBusyId(approvalId)
    try {
      await api.respondComputerApproval(computerId, approvalId, decision)
      await refreshApprovals()
    } catch (error) {
      setLoadError(readErrorMessage(error))
    } finally {
      setApprovalBusyId(null)
    }
  }

  const handleMobileMove = useCallback((deltaX: number, deltaY: number) => {
    const next = mapTrackpadDelta(lastPointerRef.current, deltaX, deltaY)
    lastPointerRef.current = next
    sendInput({ kind: 'pointer.move', ...next })
  }, [sendInput])

  const handleMobileClick = useCallback((button: 'left' | 'right' | 'middle') => {
    const point = lastPointerRef.current
    sendInput({ kind: 'pointer.button', button, action: 'down', ...point })
    sendInput({ kind: 'pointer.button', button, action: 'up', ...point })
  }, [sendInput])

  const handleMobilePointerButton = useCallback((button: 'left' | 'right' | 'middle', action: 'down' | 'up') => {
    sendInput({ kind: 'pointer.button', button, action, ...lastPointerRef.current })
  }, [sendInput])

  const handleMobileWheel = useCallback((deltaX: number, deltaY: number) => {
    const point = lastPointerRef.current
    sendInput({
      kind: 'pointer.wheel',
      x: point.x,
      y: point.y,
      deltaX: clampWheelDelta(deltaX),
      deltaY: clampWheelDelta(deltaY),
    })
  }, [sendInput])

  const handleMobileKey = useCallback((
    code: string,
    key: string | undefined,
    action: 'down' | 'up',
    modifiers: MobileKeyboardModifiers,
  ) => {
    sendInput({
      kind: action === 'down' ? 'key.down' : 'key.up',
      code,
      key,
      modifiers: readMobileModifiers(modifiers),
    })
  }, [sendInput])

  const handleMobileText = useCallback((text: string) => {
    sendInput({ kind: 'text', text: sanitizeDesktopTextEvent(text) })
  }, [sendInput])

  const submitDesktopText = () => {
    if (!desktopTextDraft || !holdingControl) {
      return
    }
    sendInput({ kind: 'text', text: sanitizeDesktopTextEvent(desktopTextDraft) })
    setDesktopTextDraft('')
  }

  const handleBack = () => {
    disconnect()
  }

  const renderStageOverlay = () => {
    if (phase === 'joining' || phase === 'connecting' || phase === 'reconnecting') {
      const label = phase === 'joining'
        ? t('computers.console.status.joining')
        : phase === 'connecting'
          ? t('computers.console.status.connecting')
          : t('computers.console.status.reconnecting')
      return (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 text-sm text-white/85">
          <LoaderCircle className="h-5 w-5 animate-spin" />
          <span>{label}</span>
          {error ? <span className="max-w-md text-center text-xs text-white/60">{error}</span> : null}
        </div>
      )
    }
    if (phase === 'error' || phase === 'closed') {
      return (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-6">
          <div className="flex max-w-md flex-col items-center gap-3 text-center text-sm text-white/85">
            <CircleAlert className="h-6 w-6 text-amber-300" />
            <p className="font-medium text-white">
              {phase === 'closed' ? t('computers.console.status.closed') : t('computers.console.status.error')}
            </p>
            <p className="text-xs leading-5 text-white/65">
              {error || t('computers.console.status.closedHint')}
            </p>
            <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setConnectionNonce((current) => current + 1)}
                className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t('computers.console.actions.retry')}
              </Button>
              <Button asChild size="sm" variant="ghost" className="text-white/80 hover:bg-white/10 hover:text-white">
                <Link to={'/computers' as never} onClick={handleBack}>
                  {t('computers.console.actions.backToList')}
                </Link>
              </Button>
            </div>
          </div>
        </div>
      )
    }
    if (phase === 'connected' && sessionState && (sessionState.status === 'waiting_host' || sessionState.status === 'opening')) {
      return (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 text-sm text-white/85">
          <LoaderCircle className="h-5 w-5 animate-spin" />
          <span>{t('computers.console.status.waitingHost')}</span>
        </div>
      )
    }
    if (phase === 'connected' && stats.frames === 0) {
      return (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 text-xs text-white/70">
          {t('computers.console.status.waitingFrame')}
        </div>
      )
    }
    return null
  }

  const renderLeaseNotice = () => {
    if (leaseRejection) {
      const holder = leaseRejection.holder?.name || leaseRejection.holder?.id
      const message = leaseRejection.reason === 'control_busy' || leaseRejection.reason === 'human_has_priority'
        ? t('computers.console.lease.rejectedBusy', { holder: holder || t('computers.console.lease.anotherViewer') })
        : t('computers.console.lease.rejectedOther')
      return <p className="text-xs text-amber-500">{message}</p>
    }
    if (controlLost) {
      const nextHolder = controlLost.newHolder?.name || controlLost.newHolder?.id
      const message = controlLost.newHolder
        ? t('computers.console.lease.lostTo', { holder: nextHolder || t('computers.console.lease.anotherViewer') })
        : controlLost.reason === 'takeover'
          ? t('computers.console.lease.lostTakeover')
          : controlLost.reason === 'heartbeat_timeout'
            ? t('computers.console.lease.lostTimeout')
            : controlLost.reason === 'host_disconnected'
              ? t('computers.console.lease.lostHostDisconnected')
              : t('computers.console.lease.lostReleased')
      return <p className="text-xs text-muted-foreground">{message}</p>
    }
    if (inputRejectionReason) {
      return <p className="text-xs text-amber-500">{t('computers.console.lease.inputRejected')}</p>
    }
    if (holdingControl && !windowFocused) {
      return <p className="text-xs text-muted-foreground">{t('computers.console.lease.inputPaused')}</p>
    }
    return null
  }

  const holder = lease.status === 'controlled' ? lease.holder : undefined
  const holderLabel = holder ? (holder.name || holder.id) : null
  const leaseTitle = holdingControl
    ? t('computers.console.lease.youControl')
    : holder
      ? t('computers.console.lease.holderControl', { holder: holderLabel || t('computers.console.lease.anotherViewer') })
      : t('computers.console.lease.free')
  const nextLeaseAction = holdingControl ? 'release' : lease.status === 'controlled' ? 'takeover' : 'acquire'
  const leaseActionPending = pendingControlAction !== null
  const phaseConnected = phase === 'connected'
  const statusTone = phaseConnected ? 'success' : phase === 'error' || phase === 'closed' ? 'danger' : 'warning'
  const sessionCodec = stats.codec ?? sessionState?.codec
  const viewerCount = sessionState?.viewers?.length ?? 0
  const displayResolution = stats.width && stats.height ? `${stats.width} × ${stats.height}` : '—'
  const focusActive = windowFocused
  const showMobileControls = isTouchDevice || isNarrowViewport
  const hostDisplays = sessionState?.hostCapabilities?.screen?.displays?.length
    ? sessionState.hostCapabilities.screen.displays
    : computer?.capabilities.host?.screen?.displays ?? []
  const primaryDisplay = hostDisplays.find((display) => display.primary) ?? hostDisplays[0]
  const activeDisplay = hostDisplays.find((display) => display.id === activeDisplayId) ?? primaryDisplay
  const activeDisplayScale = activeDisplay?.scale && activeDisplay.scale > 0 ? activeDisplay.scale : 1
  const overlayLogicalWidth = activeDisplay ? Math.max(1, Math.round(activeDisplay.width / activeDisplayScale)) : 1920
  const overlayLogicalHeight = activeDisplay ? Math.max(1, Math.round(activeDisplay.height / activeDisplayScale)) : 1080
  // Push deep link `/computers/<id>?approvalId=<id>` prefers the requested pending approval.
  const requestedApprovalId = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('approvalId')
    : null
  const pendingApproval = (requestedApprovalId
    ? pendingApprovals.find((approval) => approval.approvalId === requestedApprovalId)
    : undefined) ?? pendingApprovals[0] ?? null
  const overlayActorName = computerEvents.overlay.cursor?.actor.name
    ?? computerEvents.overlay.activeActor?.name
    ?? (lease.status === 'controlled' ? lease.holder?.name ?? lease.holder?.id : undefined)

  if (loadState === 'loading' && !computer) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background text-sm text-muted-foreground">
        <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
        {t('computers.page.loading')}
      </div>
    )
  }

  if (!computer) {
    const notFound = loadStatus === 404 || loadStatus === 403
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-background px-6 text-foreground">
        <div className="w-full max-w-md space-y-3 text-center">
          <Monitor className="mx-auto h-6 w-6 text-muted-foreground" />
          <h1 className="text-lg font-semibold">
            {notFound ? t('computers.console.ownerOnlyTitle') : t('computers.console.loadFailedTitle')}
          </h1>
          <p className="text-sm leading-6 text-muted-foreground">
            {notFound ? t('computers.console.ownerOnlyDescription') : (loadError || t('computers.console.loadFailedDescription'))}
          </p>
          <div className="flex items-center justify-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void loadComputer()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('computers.console.actions.retry')}
            </Button>
            <Button asChild variant="ghost" size="sm">
              <Link to={'/computers' as never}>{t('computers.console.actions.backToList')}</Link>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const computeBlockedReason = () => {
    if (computer.approvalStatus === 'pending_approval') return t('computers.console.blocked.pending')
    if (computer.approvalStatus === 'rejected') return t('computers.console.blocked.rejected')
    if (computer.approvalStatus === 'revoked') return t('computers.console.blocked.revoked')
    if (!computer.accessPolicy.allowRemoteDesktop) return t('computers.console.blocked.policyDisabled')
    if (!computer.online) return t('computers.console.blocked.offline')
    return null
  }
  const blockedReason = canConnect ? null : computeBlockedReason()

  return (
    <div className="fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-background px-3">
        <Button
          asChild
          variant="ghost"
          size="icon-sm"
          className="shrink-0 rounded-md text-muted-foreground hover:text-foreground"
        >
          <Link to={'/computers' as never} onClick={handleBack} aria-label={t('computers.console.actions.backToList')}>
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="flex min-w-0 items-center gap-2">
          <Monitor className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
          <h1 className="truncate text-sm font-semibold">{computer.name}</h1>
          <span className="hidden truncate text-xs text-muted-foreground sm:block">
            {computer.platform}
            {computer.osVersion ? ` · ${computer.osVersion}` : ''}
            {computer.arch ? ` · ${computer.arch}` : ''}
          </span>
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          {canConnect ? (
            <span className="hidden items-center gap-2 md:flex">
              <span className="inline-flex items-center gap-1.5">
                <span className={cn(
                  'inline-flex h-1.5 w-1.5 rounded-full',
                  statusTone === 'success' ? 'bg-emerald-500' : statusTone === 'danger' ? 'bg-rose-500' : 'bg-amber-500',
                )} />
                {t(`computers.console.status.${phase === 'connected' ? 'connected' : phase === 'reconnecting' ? 'reconnecting' : phase === 'error' ? 'error' : phase === 'closed' ? 'closed' : phase === 'joining' ? 'joining' : phase === 'connecting' ? 'connecting' : 'idle'}`)}
              </span>
              {sessionCodec ? <span className="uppercase">{sessionCodec}</span> : null}
              {stats.width && stats.height ? <span>{displayResolution}</span> : null}
              {stats.frames > 0 ? <span>{t('computers.console.status.fps', { fps: stats.fps })}</span> : null}
              {stats.kbps > 0 ? <span>{t('computers.console.status.kbps', { kbps: stats.kbps })}</span> : null}
              {latencyMs !== null ? <span>{t('computers.console.status.latency', { ms: latencyMs })}</span> : null}
              {viewerCount > 1 ? <span>{t('computers.console.status.viewers', { count: viewerCount })}</span> : null}
            </span>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setBindingsOpen((open) => !open)}
            aria-pressed={bindingsOpen}
          >
            <Bot className="h-3.5 w-3.5" />
            {t('computers.console.actions.bindings')}
          </Button>
          <span className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]',
            computer.online
              ? 'border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
              : 'border-border text-muted-foreground',
          )}>
            {computer.online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {computer.online ? t('computers.status.online') : t('computers.status.offline')}
          </span>
        </div>
      </header>

      {bindingsOpen ? (
        <aside className="absolute right-3 top-14 z-20 max-h-[calc(100dvh-80px)] w-[380px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-lg border border-border bg-background/95 p-4 shadow-xl backdrop-blur">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">{t('computers.console.bindingsTitle')}</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => setBindingsOpen(false)}>
              {t('computers.console.actions.close')}
            </Button>
          </div>
          <ComputerBotBindingsPanel
            computer={computer}
            onBindingsChanged={() => {
              void loadComputer()
            }}
          />
        </aside>
      ) : null}

      {blockedReason ? (
        <main className="flex flex-1 items-center justify-center px-6">
          <div className="w-full max-w-md space-y-3 text-center">
            <Monitor className="mx-auto h-6 w-6 text-muted-foreground" />
            <p className="text-sm font-medium">{t('computers.console.blocked.title')}</p>
            <p className="text-sm leading-6 text-muted-foreground">{blockedReason}</p>
            <div className="flex items-center justify-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void loadComputer()}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t('computers.console.actions.refresh')}
              </Button>
              <Button asChild variant="ghost" size="sm">
                <Link to={'/computers' as never}>{t('computers.console.actions.backToList')}</Link>
              </Button>
            </div>
          </div>
        </main>
      ) : (
        <>
          <ComputerLeaseBanner
            lease={lease}
            holdingControl={holdingControl}
            overlayState={computerEvents.overlay.state}
            overlayActorName={overlayActorName}
            pendingApproval={pendingApproval}
            approvalBusy={approvalBusyId !== null}
            onTakeover={() => {
              takeoverControl()
            }}
            onRespondApproval={(decision) => {
              if (pendingApproval) {
                void respondApproval(pendingApproval.approvalId, decision)
              }
            }}
            canTakeover={phaseConnected && !leaseActionPending}
          />
          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-background px-3 py-2 sm:px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <MousePointer2 className={cn('h-4 w-4 shrink-0', holdingControl ? 'text-emerald-500' : 'text-muted-foreground')} />
              <span className="truncate text-sm font-medium">{leaseTitle}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {holdingControl ? (
                <Button type="button" size="sm" variant="outline" disabled={leaseActionPending} onClick={handleReleaseControl}>
                  {t('computers.console.actions.releaseControl')}
                </Button>
              ) : lease.status === 'controlled' ? (
                <Button type="button" size="sm" disabled={!phaseConnected || leaseActionPending} onClick={takeoverControl}>
                  {leaseActionPending && pendingControlAction === 'takeover'
                    ? t('computers.console.actions.takingOver')
                    : t('computers.console.actions.takeover')}
                </Button>
              ) : (
                <Button type="button" size="sm" disabled={!phaseConnected || leaseActionPending} onClick={acquireControl}>
                  {leaseActionPending && pendingControlAction === 'acquire'
                    ? t('computers.console.actions.requesting')
                    : t('computers.console.actions.requestControl')}
                </Button>
              )}
              {hostDisplays.length > 1 ? (
                <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="sr-only sm:not-sr-only">{t('computers.console.display.label')}</span>
                  <select
                    aria-label={t('computers.console.display.label')}
                    className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground disabled:opacity-50"
                    disabled={!phaseConnected || !holdingControl}
                    value={activeDisplayId ?? activeDisplay?.id ?? hostDisplays[0]?.id ?? ''}
                    onChange={(event) => {
                      if (event.target.value) {
                        selectDisplay(event.target.value)
                      }
                    }}
                  >
                    {hostDisplays.map((display, index) => (
                      <option key={display.id} value={display.id}>
                        {t('computers.console.display.option', {
                          index: index + 1,
                          width: Math.round(display.width),
                          height: Math.round(display.height),
                        })}
                        {display.primary ? ` · ${t('computers.console.display.primary')}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
            <div className="min-w-0 flex-1">
              {renderLeaseNotice()}
              {displayError ? (
                <p className="text-xs text-amber-500">
                  {displayError === 'invalid_display'
                    ? t('computers.console.display.invalid')
                    : displayError === 'not_controller'
                      ? t('computers.console.display.notController')
                      : t('computers.console.display.hostUnavailable')}
                </p>
              ) : null}
            </div>
            <div className="hidden items-center gap-2 md:flex">
              <Input
                value={desktopTextDraft}
                onChange={(event) => setDesktopTextDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    submitDesktopText()
                  }
                }}
                disabled={!holdingControl}
                placeholder={t('computers.console.textPlaceholder')}
                aria-label={t('computers.console.textLabel')}
                className="h-8 w-56 rounded-md text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!holdingControl || !desktopTextDraft}
                onClick={submitDesktopText}
              >
                {t('computers.console.actions.sendText')}
              </Button>
            </div>
          </div>

          {error && phase !== 'error' && phase !== 'closed' ? (
            <div className="shrink-0 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
              {error}
            </div>
          ) : null}

          <main className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black">
            <div className="relative inline-flex max-h-full max-w-full">
              <canvas
                ref={canvasRef}
                tabIndex={0}
                aria-label={t('computers.console.stageLabel', { name: computer.name })}
                className={cn(
                  'block max-h-full max-w-full touch-none select-none outline-none',
                  captureActive ? 'cursor-crosshair' : 'cursor-default',
                )}
                onPointerMove={handleCanvasPointerMove}
                onPointerDown={handleCanvasPointerDown}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                onContextMenu={(event) => {
                  if (captureActive) {
                    event.preventDefault()
                  }
                }}
              />
              <ComputerActionOverlay
                overlay={computerEvents.overlay}
                logicalWidth={overlayLogicalWidth}
                logicalHeight={overlayLogicalHeight}
              />
            </div>
            {renderStageOverlay()}
            {rendererStats && rendererStats.decodeErrors > 0 ? (
              <div className="pointer-events-none absolute bottom-2 left-2 rounded-md border border-rose-500/30 bg-black/70 px-2 py-1 text-[11px] text-rose-200">
                {t('computers.console.status.decodeErrors', { count: rendererStats.decodeErrors })}
              </div>
            ) : null}
            {!focusActive && holdingControl ? (
              <div className="pointer-events-none absolute right-2 top-2 rounded-md border border-border bg-background/85 px-2 py-1 text-[11px] text-muted-foreground">
                {t('computers.console.lease.inputPaused')}
              </div>
            ) : null}
          </main>

          {showMobileControls ? (
            <ComputerConsoleMobileControls
              holdingControl={captureActive}
              onMove={handleMobileMove}
              onClick={handleMobileClick}
              onPointerButton={handleMobilePointerButton}
              onWheel={handleMobileWheel}
              onKey={handleMobileKey}
              onText={handleMobileText}
            />
          ) : null}
          <div className="sr-only" aria-live="polite">
            {phase} {errorCode ?? ''} {inputRejectionReason ?? ''}
          </div>
        </>
      )}
    </div>
  )
}


