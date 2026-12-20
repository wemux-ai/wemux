// [INPUT]: Computer id, owner auth token, and /api/computers/:id/events/ws snapshot/action/lease messages.
// [OUTPUT]: Low-bandwidth BOT overlay state (cursor, click ripples, typing, waiting-approval) plus approval/reconnect signals.
// [POS]: Web overlay event client for the Computer console (P2); no desktop execution logic.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ComputerActionActor,
  ComputerActionEvent,
  ComputerActionEventEnvelope,
  ComputerEventWsServerMessage,
  ComputerEventWsSnapshotMessage,
  ComputerLeaseEventEnvelope,
  LeaseStateDto,
} from '@shared/types'
import { resolveApiWebSocketUrl } from '../../lib/runtime-config'

export type ComputerOverlayRipple = {
  id: string
  x: number
  y: number
  displayId?: string
  actor: ComputerActionActor
  createdAt: number
}

export type ComputerOverlayState = {
  cursor: {
    x: number
    y: number
    displayId?: string
    actor: ComputerActionActor
  } | null
  ripples: ComputerOverlayRipple[]
  typing: {
    actor: ComputerActionActor
    chars: number
    updatedAt: number
  } | null
  state: 'idle' | 'acting' | 'waiting_approval'
  activeActor: ComputerActionActor | null
  lastApprovalEventId?: string
}

const INITIAL_OVERLAY: ComputerOverlayState = {
  cursor: null,
  ripples: [],
  typing: null,
  state: 'idle',
  activeActor: null,
}

const readNumber = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) ? value : undefined
)

const readString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

const readActor = (value: unknown): ComputerActionActor | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if ((record.actorType !== 'bot' && record.actorType !== 'human') || typeof record.id !== 'string') {
    return null
  }
  return {
    actorType: record.actorType,
    id: record.id,
    ...(typeof record.name === 'string' && record.name ? { name: record.name } : {}),
    ...(typeof record.avatarUrl === 'string' && record.avatarUrl ? { avatarUrl: record.avatarUrl } : {}),
  }
}

export const applyComputerActionEventToOverlay = (
  current: ComputerOverlayState,
  event: ComputerActionEvent,
): ComputerOverlayState => {
  const actor = readActor(event.actor) ?? current.activeActor
  if (!actor) {
    return current
  }
  const data = event.data ?? {}
  if (event.type === 'cursor') {
    const x = readNumber(data.x)
    const y = readNumber(data.y)
    if (x === undefined || y === undefined) return { ...current, activeActor: actor }
    return {
      ...current,
      activeActor: actor,
      cursor: { x, y, ...(event.displayId ? { displayId: event.displayId } : {}), actor },
    }
  }
  if (event.type === 'click') {
    const x = readNumber(data.x) ?? current.cursor?.x
    const y = readNumber(data.y) ?? current.cursor?.y
    if (x === undefined || y === undefined) return { ...current, activeActor: actor }
    return {
      ...current,
      activeActor: actor,
      cursor: { x, y, ...(event.displayId ? { displayId: event.displayId } : {}), actor },
      ripples: [
        ...current.ripples.slice(-8),
        { id: event.id, x, y, ...(event.displayId ? { displayId: event.displayId } : {}), actor, createdAt: Date.now() },
      ],
    }
  }
  if (event.type === 'type') {
    const chars = readNumber(data.chars) ?? 1
    return {
      ...current,
      activeActor: actor,
      state: current.state === 'waiting_approval' ? current.state : 'acting',
      typing: { actor, chars, updatedAt: Date.now() },
    }
  }
  if (event.type === 'state') {
    const state = data.state === 'acting' || data.state === 'waiting_approval' || data.state === 'idle'
      ? data.state
      : current.state
    return {
      ...current,
      activeActor: actor,
      state,
      ...(state === 'idle' ? { typing: null, ripples: [] } : {}),
    }
  }
  if (event.type === 'approval') {
    const state = data.state === 'waiting_approval' ? 'waiting_approval' : data.state === 'approved' ? 'acting' : current.state
    return {
      ...current,
      activeActor: actor,
      state,
      lastApprovalEventId: event.id,
    }
  }
  if (event.type === 'control_lost') {
    return {
      ...current,
      state: 'idle',
      typing: null,
      ripples: [],
    }
  }
  if (event.type === 'launch' || event.type === 'scroll' || event.type === 'key' || event.type === 'action_start') {
    return {
      ...current,
      activeActor: actor,
      state: current.state === 'waiting_approval' ? current.state : 'acting',
    }
  }
  if (event.type === 'action_end') {
    return { ...current, activeActor: actor, state: 'idle', typing: null }
  }
  return { ...current, activeActor: actor }
}

const readLease = (value: unknown): LeaseStateDto | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record.status !== 'free' && record.status !== 'controlled') return null
  const holder = record.holder && typeof record.holder === 'object'
    ? record.holder as { kind?: unknown; id?: unknown; name?: unknown }
    : null
  return {
    status: record.status,
    surface: 'pointer',
    ...(typeof record.leaseId === 'string' ? { leaseId: record.leaseId } : {}),
    ...(typeof record.epoch === 'number' ? { epoch: record.epoch } : {}),
    ...(holder && (holder.kind === 'human' || holder.kind === 'agent') && typeof holder.id === 'string'
      ? {
          holder: {
            kind: holder.kind,
            id: holder.id,
            ...(typeof holder.name === 'string' ? { name: holder.name } : {}),
          },
        }
      : {}),
    ...(typeof record.acquiredAt === 'string' ? { acquiredAt: record.acquiredAt } : {}),
    ...(typeof record.expiresAt === 'string' ? { expiresAt: record.expiresAt } : {}),
  }
}

const isSnapshot = (message: ComputerEventWsServerMessage): message is ComputerEventWsSnapshotMessage => (
  message.type === 'computer.snapshot'
)

const isActionEnvelope = (message: ComputerEventWsServerMessage): message is ComputerActionEventEnvelope => (
  message.type === 'computer.action.event'
)

const isLeaseEnvelope = (message: ComputerEventWsServerMessage): message is ComputerLeaseEventEnvelope => (
  message.type === 'computer.lease.event'
)

export const useComputerEvents = (params: {
  computerId: string
  enabled: boolean
  onApprovalSignal?: () => void
}) => {
  const { computerId, enabled, onApprovalSignal } = params
  const [overlay, setOverlay] = useState<ComputerOverlayState>(INITIAL_OVERLAY)
  const [lease, setLease] = useState<LeaseStateDto | null>(null)
  const [connected, setConnected] = useState(false)
  const [approvalSignal, setApprovalSignal] = useState(0)
  const approvalHandlerRef = useRef(onApprovalSignal)
  approvalHandlerRef.current = onApprovalSignal

  useEffect(() => {
    if (!enabled || !computerId || typeof window === 'undefined') {
      setConnected(false)
      setOverlay(INITIAL_OVERLAY)
      setLease(null)
      return
    }
    let disposed = false
    let socket: WebSocket | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let reconnectAttempt = 0
    let rippleTimer: ReturnType<typeof setTimeout> | null = null
    let typingTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleRippleCleanup = () => {
      if (rippleTimer) clearTimeout(rippleTimer)
      rippleTimer = setTimeout(() => {
        setOverlay((current) => ({
          ...current,
          ripples: current.ripples.filter((ripple) => Date.now() - ripple.createdAt < 600),
        }))
      }, 650)
    }

    const scheduleTypingCleanup = () => {
      if (typingTimer) clearTimeout(typingTimer)
      typingTimer = setTimeout(() => {
        setOverlay((current) => ({ ...current, typing: null }))
      }, 1400)
    }

    const handleMessage = (message: ComputerEventWsServerMessage) => {
      if (isSnapshot(message)) {
        setLease(readLease(message.lease))
        setOverlay((current) => {
          let next: ComputerOverlayState = { ...current, ripples: [] }
          for (const event of message.events ?? []) {
            next = applyComputerActionEventToOverlay(next, event)
          }
          return { ...next, ripples: [], typing: null }
        })
        return
      }
      if (isLeaseEnvelope(message)) {
        const nextLease = readLease(message.lease)
        if (nextLease) setLease(nextLease)
        return
      }
      if (isActionEnvelope(message)) {
        const event = message.event
        if (event.type === 'click') scheduleRippleCleanup()
        if (event.type === 'type') scheduleTypingCleanup()
        if (event.type === 'approval') {
          setApprovalSignal((value) => value + 1)
          approvalHandlerRef.current?.()
        }
        setOverlay((current) => applyComputerActionEventToOverlay(current, event))
      }
    }

    const connect = () => {
      if (disposed) return
      const token = window.localStorage.getItem('auth_token') || ''
      const base = resolveApiWebSocketUrl(`/api/computers/${encodeURIComponent(computerId)}/events/ws`)
      const url = `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
      try {
        socket = new WebSocket(url)
      } catch {
        scheduleReconnect()
        return
      }
      socket.onopen = () => {
        if (disposed) return
        reconnectAttempt = 0
        setConnected(true)
      }
      socket.onmessage = (event) => {
        if (disposed || typeof event.data !== 'string') return
        try {
          const parsed = JSON.parse(event.data) as ComputerEventWsServerMessage
          handleMessage(parsed)
        } catch {
          // Ignore malformed messages.
        }
      }
      socket.onclose = () => {
        if (disposed) return
        setConnected(false)
        scheduleReconnect()
      }
      socket.onerror = () => {
        try { socket?.close() } catch { /* ignore */ }
      }
    }

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return
      reconnectAttempt += 1
      const delay = Math.min(8_000, 500 * 2 ** Math.min(reconnectAttempt, 4))
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        connect()
      }, delay)
    }

    connect()
    return () => {
      disposed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (rippleTimer) clearTimeout(rippleTimer)
      if (typingTimer) clearTimeout(typingTimer)
      try { socket?.close() } catch { /* ignore */ }
    }
  }, [computerId, enabled])

  return useMemo(() => ({
    overlay,
    lease,
    connected,
    approvalSignal,
  }), [overlay, lease, connected, approvalSignal])
}
