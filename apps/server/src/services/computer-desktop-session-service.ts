// [INPUT]: Owner desktop session requests, viewer/host tokens, executor control-plane adapter, and ComputerGate.
// [OUTPUT]: Persistent Computer desktop session/viewer lifecycle, token rotation/validation, host reconnect/idle timing, and session events.
// [POS]: Control-plane session/token authority for Computer remote desktop (P1.2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomBytes, randomUUID } from 'node:crypto'

import type {
  ComputerAuditActorType,
  ComputerDesktopClientKind,
  ComputerDesktopCodecState,
  ComputerDesktopSessionJoinResponse,
  ComputerDesktopSessionSnapshot,
  ComputerDesktopSessionStatus,
  ComputerDesktopSessionTokenResponse,
  ComputerDesktopViewerDto,
  ComputerDesktopViewerStatus,
  ComputerHostCapabilities,
  DesktopCodec,
  DesktopSessionConfig,
  DesktopViewerCapabilities,
  ExecutorDescriptor,
} from '@shared/types'
import {
  postgresComputerStore,
  type ComputerAuditDraft,
  type ComputerDesktopSessionRecord,
  type ComputerDesktopViewerRecord,
  type ComputerRecord,
  type ComputerStore,
} from '../storage/postgres/computer-store'
import {
  approvalFailure,
  defaultExecutorAdapter,
  hashComputerSecret,
  notFound,
  safeHashEquals,
  type ComputerActorContext,
  type ComputerExecutorAdapter,
  type ComputerServiceResult,
} from './computer-registry-support'
import { clusterConfig } from '../cluster/config'
import { getComputerGate, type ComputerGate } from './gate/computer-gate'

export const DEFAULT_DESKTOP_VIEWER_TOKEN_TTL_MS = 10 * 60_000
export const DEFAULT_DESKTOP_IDLE_GRACE_MS = 30_000
export const DEFAULT_DESKTOP_HOST_RECONNECT_GRACE_MS = 30_000
export const DEFAULT_DESKTOP_MAX_VIEWERS = 3
export const DEFAULT_DESKTOP_SESSION_CONFIG: DesktopSessionConfig = {
  codec: 'h264',
  maxFps: 30,
  maxBitrateKbps: 3_000,
  maxWidth: 1_920,
  maxHeight: 1_080,
}
export const DEFAULT_DESKTOP_VIEWER_WS_BASE_URL = 'ws://127.0.0.1:8989/api/computer-desktop/viewers/ws'
export const DEFAULT_DESKTOP_TUNNEL_URL = 'ws://127.0.0.1:8989/api/computer-desktop/tunnels/ws'
export const DEFAULT_DESKTOP_VIEWER_HEARTBEAT_PERSIST_INTERVAL_MS = 5_000

export type ComputerDesktopSessionServiceDependencies = {
  store?: ComputerStore
  executors?: ComputerExecutorAdapter
  gate?: ComputerGate
  getGate?: () => ComputerGate
  now?: () => string
  generateId?: () => string
  generateToken?: () => string
  viewerTokenTtlMs?: number
  idleGraceMs?: number
  hostReconnectGraceMs?: number
  maxViewers?: number
  nodeId?: string
  defaultViewerWsBaseUrl?: string
  defaultTunnelUrl?: string
  viewerHeartbeatPersistIntervalMs?: number
}

export type ComputerDesktopSessionEvent =
  | {
      type: 'session_closed'
      session: ComputerDesktopSessionRecord
      computerId: string
      reason: string
      at: string
      actorType: ComputerAuditActorType
      actorId?: string
    }
  | {
      type: 'viewer_removed'
      session: ComputerDesktopSessionRecord
      viewer: ComputerDesktopViewerRecord
      mode: 'leave' | 'revoke'
      reason: string
      at: string
    }

export type ComputerDesktopSessionListener = (event: ComputerDesktopSessionEvent) => void | Promise<void>

export type CreateOrJoinDesktopSessionParams = {
  userId: string
  computerId: string
  input?: {
    clientDeviceId?: string
    clientLabel?: string
    clientKind?: ComputerDesktopClientKind
    preferredCodec?: DesktopCodec
  }
  context?: ComputerActorContext
  viewerWsBaseUrl?: string
  tunnelUrl?: string
}

export type ViewerConnectionAuthFailureReason =
  | 'session_not_found'
  | 'session_closed'
  | 'viewer_not_found'
  | 'viewer_revoked'
  | 'invalid_token'
  | 'token_expired'

export type ViewerConnectionAuthResult =
  | {
      ok: true
      session: ComputerDesktopSessionRecord
      viewer: ComputerDesktopViewerRecord
    }
  | {
      ok: false
      reason: ViewerConnectionAuthFailureReason
      message: string
    }

export type HostTunnelAuthFailureReason =
  | 'session_not_found'
  | 'session_closed'
  | 'invalid_token'
  | 'executor_mismatch'

export type HostTunnelAuthResult =
  | {
      ok: true
      session: ComputerDesktopSessionRecord
    }
  | {
      ok: false
      reason: HostTunnelAuthFailureReason
      message: string
    }

export type DesktopSessionDetails = {
  session: ComputerDesktopSessionRecord
  computer: ComputerRecord | null
  viewers: ComputerDesktopViewerRecord[]
}

const isActiveViewerStatus = (status: ComputerDesktopViewerStatus) => (
  status === 'connecting' || status === 'connected' || status === 'disconnected'
)

const isConnectedViewerStatus = (status: ComputerDesktopViewerStatus) => (
  status === 'connecting' || status === 'connected'
)

const toIsoMs = (value: string) => {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : Date.now()
}

export const buildComputerDesktopSessionSnapshot = (
  record: ComputerDesktopSessionRecord,
): ComputerDesktopSessionSnapshot => ({
  id: record.id,
  computerId: record.computerId,
  ownerUserId: record.ownerUserId,
  status: record.status,
  transport: record.transport,
  codec: record.codec,
  config: record.config,
  hostConnectedAt: record.hostConnectedAt,
  hostDisconnectedAt: record.hostDisconnectedAt,
  closeReason: record.closeReason,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  closedAt: record.closedAt,
})

export const buildComputerDesktopViewerDto = (
  record: ComputerDesktopViewerRecord,
): ComputerDesktopViewerDto => ({
  viewerId: record.id,
  sessionId: record.sessionId,
  clientDeviceId: record.clientDeviceId,
  clientLabel: record.clientLabel,
  clientKind: record.clientKind,
  status: record.status,
  joinedAt: record.joinedAt,
  lastHeartbeatAt: record.lastHeartbeatAt,
  leftAt: record.leftAt,
})

export const buildComputerDesktopWsUrl = (
  baseUrl: string,
  params: Record<string, string | undefined>,
) => {
  const url = new URL(baseUrl)
  url.search = ''
  url.hash = ''
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      url.searchParams.set(key, value)
    }
  }
  return url.toString()
}

export const createComputerDesktopSessionService = (
  deps: ComputerDesktopSessionServiceDependencies = {},
) => {
  const store = deps.store ?? postgresComputerStore
  const executors = deps.executors ?? defaultExecutorAdapter
  const now = deps.now ?? (() => new Date().toISOString())
  const generateId = deps.generateId ?? (() => randomUUID())
  const generateToken = deps.generateToken ?? (() => randomBytes(32).toString('base64url'))
  const viewerTokenTtlMs = deps.viewerTokenTtlMs ?? DEFAULT_DESKTOP_VIEWER_TOKEN_TTL_MS
  const idleGraceMs = deps.idleGraceMs ?? DEFAULT_DESKTOP_IDLE_GRACE_MS
  const hostReconnectGraceMs = deps.hostReconnectGraceMs ?? DEFAULT_DESKTOP_HOST_RECONNECT_GRACE_MS
  const maxViewers = deps.maxViewers ?? DEFAULT_DESKTOP_MAX_VIEWERS
  const nodeId = deps.nodeId ?? clusterConfig.nodeId
  const defaultViewerWsBaseUrl = deps.defaultViewerWsBaseUrl ?? DEFAULT_DESKTOP_VIEWER_WS_BASE_URL
  const defaultTunnelUrl = deps.defaultTunnelUrl ?? DEFAULT_DESKTOP_TUNNEL_URL
  const viewerHeartbeatPersistIntervalMs = deps.viewerHeartbeatPersistIntervalMs
    ?? DEFAULT_DESKTOP_VIEWER_HEARTBEAT_PERSIST_INTERVAL_MS

  const listeners = new Set<ComputerDesktopSessionListener>()
  const preferredCodecBySession = new Map<string, DesktopCodec>()
  const tunnelUrlBySession = new Map<string, string>()
  const idleSinceBySession = new Map<string, number>()
  const idleTimersBySession = new Map<string, ReturnType<typeof setTimeout>>()
  const hostGraceDeadlineBySession = new Map<string, number>()
  const hostGraceTimersBySession = new Map<string, ReturnType<typeof setTimeout>>()
  const lastViewerHeartbeatPersistAt = new Map<string, number>()

  const resolveGate = (): ComputerGate => deps.gate ?? deps.getGate?.() ?? getComputerGate()
  const nowMs = (at?: string) => toIsoMs(at ?? now())

  const auditDraft = (input: {
    computerId: string
    sessionId?: string
    viewerId?: string
    leaseId?: string
    actorType: ComputerAuditActorType
    actorId?: string
    eventType: string
    metadata?: Record<string, unknown>
    context?: ComputerActorContext
    createdAt?: string
  }): ComputerAuditDraft => ({
    id: generateId(),
    computerId: input.computerId,
    sessionId: input.sessionId,
    viewerId: input.viewerId,
    leaseId: input.leaseId,
    actorType: input.actorType,
    actorId: input.actorId,
    eventType: input.eventType,
    metadata: input.metadata,
    ip: input.context?.ip,
    userAgent: input.context?.userAgent,
    createdAt: input.createdAt ?? now(),
  })

  const publishEvent = async (event: ComputerDesktopSessionEvent) => {
    for (const listener of listeners) {
      try {
        await listener(event)
      } catch (error) {
        console.error('[computer-desktop-session] listener failed', {
          type: event.type,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const sendExecutorMessage = (executorId: string, message: Parameters<ComputerExecutorAdapter['sendMessage']>[1]) => {
    try {
      return executors.sendMessage(executorId, message)
    } catch (error) {
      console.error('[computer-desktop-session] failed to send executor message', {
        executorId,
        type: message.type,
        error: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  const clearIdleTimer = (sessionId: string) => {
    const timer = idleTimersBySession.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      idleTimersBySession.delete(sessionId)
    }
  }

  const clearIdleState = (sessionId: string) => {
    clearIdleTimer(sessionId)
    idleSinceBySession.delete(sessionId)
  }

  const clearHostGraceState = (sessionId: string) => {
    const timer = hostGraceTimersBySession.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      hostGraceTimersBySession.delete(sessionId)
    }
    hostGraceDeadlineBySession.delete(sessionId)
  }

  const scheduleIdleTimer = (sessionId: string, atMs: number) => {
    clearIdleTimer(sessionId)
    const existingSince = idleSinceBySession.get(sessionId)
    const idleSince = existingSince ?? atMs
    idleSinceBySession.set(sessionId, idleSince)
    const delay = Math.max(0, idleGraceMs - (atMs - idleSince))
    const timer = setTimeout(() => {
      void service.sweepIdleSessions().catch((error) => {
        console.error('[computer-desktop-session] idle close timer failed', error instanceof Error ? error.message : String(error))
      })
    }, delay)
    timer.unref?.()
    idleTimersBySession.set(sessionId, timer)
  }

  const scheduleHostGraceTimer = (sessionId: string, atMs: number) => {
    clearHostGraceState(sessionId)
    const deadline = atMs + hostReconnectGraceMs
    hostGraceDeadlineBySession.set(sessionId, deadline)
    const timer = setTimeout(() => {
      void service.sweepHostGraceSessions().catch((error) => {
        console.error('[computer-desktop-session] host grace timer failed', error instanceof Error ? error.message : String(error))
      })
    }, Math.max(0, hostReconnectGraceMs))
    timer.unref?.()
    hostGraceTimersBySession.set(sessionId, timer)
  }

  const scheduleIdleCloseIfNeeded = async (sessionId: string, at?: string) => {
    const session = await store.getDesktopSession(sessionId)
    if (!session || session.closedAt) {
      clearIdleState(sessionId)
      return
    }
    const viewers = await store.listViewersForSession(sessionId)
    const hasConnectedViewer = viewers.some((viewer) => isConnectedViewerStatus(viewer.status))
    if (hasConnectedViewer) {
      clearIdleState(sessionId)
      return
    }
    if (idleSinceBySession.has(sessionId)) {
      return
    }
    scheduleIdleTimer(sessionId, nowMs(at))
  }

  const authorizeDesktopAccess = async (
    userId: string,
    computerId: string,
  ): Promise<
    | { ok: true; computer: ComputerRecord; executor: ExecutorDescriptor; gate: ComputerGate }
    | { ok: false; status: number; code: string; message: string }
  > => {
    const computer = await store.getComputer(computerId)
    if (!computer || computer.ownerUserId !== userId) {
      return notFound()
    }
    if (computer.approvalStatus !== 'approved') {
      return approvalFailure(403, 'computer_not_approved', '电脑尚未通过所有者批准，不能开启远程桌面或敏感入口。')
    }
    if (!computer.accessPolicy.allowRemoteDesktop) {
      return approvalFailure(403, 'remote_desktop_disabled', '这台电脑的远程桌面访问已被关闭。')
    }
    const executor = executors.getExecutor(computerId)
    if (!executor || executor.ownerUserId !== computer.ownerUserId) {
      return approvalFailure(409, 'computer_executor_missing', '电脑执行器不存在或归属不匹配。')
    }
    const gate = resolveGate()
    const gateAccess = await gate.ensureDesktopAccess({
      userId,
      computerId,
      approvalStatus: computer.approvalStatus,
    })
    if (!gateAccess.allowed) {
      return approvalFailure(403, 'computer_gate_denied', gateAccess.message)
    }
    if (executor.status !== 'online') {
      return approvalFailure(409, 'computer_offline', '电脑当前不在线。')
    }
    return { ok: true, computer, executor, gate }
  }

  const buildInitialConfig = (
    computer: ComputerRecord,
    preferredCodec?: DesktopCodec,
  ): DesktopSessionConfig => {
    const hostEncoders = computer.hostCapabilities?.screen.encoders
    const supported = (codec: DesktopCodec) => !hostEncoders || hostEncoders.length === 0 || hostEncoders.includes(codec)
    let codec: DesktopCodec
    if (preferredCodec && supported(preferredCodec)) {
      codec = preferredCodec
    } else if (supported('h264')) {
      codec = 'h264'
    } else if (supported('jpeg')) {
      codec = 'jpeg'
    } else {
      codec = 'jpeg'
    }
    return {
      ...DEFAULT_DESKTOP_SESSION_CONFIG,
      codec,
    }
  }

  const getOwnedSession = async (params: {
    userId: string
    computerId: string
    sessionId: string
  }): Promise<
    | { ok: true; session: ComputerDesktopSessionRecord }
    | { ok: false; status: number; code: string; message: string }
  > => {
    const session = await store.getDesktopSession(params.sessionId)
    if (!session || session.computerId !== params.computerId || session.ownerUserId !== params.userId) {
      return approvalFailure(404, 'session_not_found', '远程桌面会话不存在或无权访问。')
    }
    return { ok: true, session }
  }

  const closeSessionInternal = async (params: {
    sessionId: string
    reason: string
    executorReason?: 'viewer_left' | 'owner_closed' | 'computer_revoked' | 'superseded' | 'error'
    actorType: ComputerAuditActorType
    actorId?: string
    context?: ComputerActorContext
    at?: string
  }) => {
    const session = await store.getDesktopSession(params.sessionId)
    if (!session || session.closedAt) {
      return null
    }
    const at = params.at ?? now()
    const executorReason = params.executorReason ?? (
      params.reason === 'viewer_left'
        ? 'viewer_left'
        : params.reason === 'owner_closed'
          ? 'owner_closed'
          : params.reason === 'computer_revoked' || params.reason === 'computer_rejected'
            ? 'computer_revoked'
            : params.reason === 'superseded'
              ? 'superseded'
              : 'error'
    )
    const closed = await store.closeDesktopSession({
      sessionId: params.sessionId,
      closedAt: at,
      reason: params.reason,
      audit: auditDraft({
        computerId: session.computerId,
        sessionId: session.id,
        actorType: params.actorType,
        actorId: params.actorId,
        eventType: 'desktop.session.closed',
        metadata: { reason: params.reason },
        context: params.context,
        createdAt: at,
      }),
    })
    if (!closed) {
      return null
    }
    clearIdleState(session.id)
    clearHostGraceState(session.id)
    preferredCodecBySession.delete(session.id)
    sendExecutorMessage(session.computerId, {
      type: 'computer.desktop.session.close',
      sessionId: session.id,
      reason: executorReason,
      at,
    })
    await publishEvent({
      type: 'session_closed',
      session: closed,
      computerId: session.computerId,
      reason: params.reason,
      at,
      actorType: params.actorType,
      actorId: params.actorId,
    })
    return closed
  }

  const removeViewer = async (
    params: {
      userId: string
      computerId: string
      sessionId: string
      viewerId: string
      reason?: string
      context?: ComputerActorContext
    },
    mode: 'leave' | 'revoke',
  ): Promise<ComputerServiceResult<{ ok: true }>> => {
    const owned = await getOwnedSession(params)
    if (!owned.ok) {
      return owned
    }
    const session = owned.session
    if (session.closedAt) {
      return approvalFailure(409, 'session_closed', '远程桌面会话已关闭。')
    }
    const viewer = await store.getViewer(params.viewerId)
    if (!viewer || viewer.sessionId !== session.id || viewer.ownerUserId !== params.userId) {
      return approvalFailure(404, 'viewer_not_found', '观看端不存在或无权访问。')
    }
    const at = now()
    const reason = params.reason?.trim() || (mode === 'revoke' ? 'viewer_revoked' : 'viewer_left')
    let updated: ComputerDesktopViewerRecord | null
    if (mode === 'revoke') {
      updated = await store.revokeViewer({
        viewerId: viewer.id,
        leftAt: at,
        audit: auditDraft({
          computerId: session.computerId,
          sessionId: session.id,
          viewerId: viewer.id,
          actorType: 'user',
          actorId: params.userId,
          eventType: 'desktop.viewer.revoked',
          metadata: { reason },
          context: params.context,
          createdAt: at,
        }),
      })
    } else {
      updated = await store.updateViewer(viewer.id, {
        status: 'left',
        leftAt: at,
      })
      if (updated) {
        await store.appendAuditLog(auditDraft({
          computerId: session.computerId,
          sessionId: session.id,
          viewerId: viewer.id,
          actorType: 'user',
          actorId: params.userId,
          eventType: 'desktop.viewer.left',
          metadata: { reason },
          context: params.context,
          createdAt: at,
        }))
      }
    }
    if (!updated) {
      return approvalFailure(404, 'viewer_not_found', '观看端不存在或无权访问。')
    }
    await publishEvent({
      type: 'viewer_removed',
      session,
      viewer: updated,
      mode,
      reason,
      at,
    })
    await scheduleIdleCloseIfNeeded(session.id, at)
    return { ok: true, value: { ok: true } }
  }

  const service = {
    subscribe(listener: ComputerDesktopSessionListener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async getSessionDetails(sessionId: string): Promise<DesktopSessionDetails | null> {
      const session = await store.getDesktopSession(sessionId)
      if (!session) {
        return null
      }
      const [computer, viewers] = await Promise.all([
        store.getComputer(session.computerId),
        store.listViewersForSession(sessionId),
      ])
      return { session, computer, viewers }
    },

    async listActiveViewers(sessionId: string) {
      const viewers = await store.listViewersForSession(sessionId)
      return viewers.filter((viewer) => isActiveViewerStatus(viewer.status))
    },

    getSessionPreferredCodec(sessionId: string): DesktopCodec | undefined {
      return preferredCodecBySession.get(sessionId)
    },

    getTunnelUrl(sessionId: string): string | undefined {
      return tunnelUrlBySession.get(sessionId)
    },

    async createOrJoinSession(
      params: CreateOrJoinDesktopSessionParams,
    ): Promise<ComputerServiceResult<ComputerDesktopSessionJoinResponse>> {
      const authorized = await authorizeDesktopAccess(params.userId, params.computerId)
      if (!authorized.ok) {
        return authorized
      }
      const { computer, gate, executor } = authorized
      const input = params.input ?? {}
      const at = now()
      const atMs = nowMs(at)
      const viewerWsBaseUrl = params.viewerWsBaseUrl ?? defaultViewerWsBaseUrl
      const tunnelUrl = params.tunnelUrl ?? defaultTunnelUrl
      const preferredCodec = input.preferredCodec

      let session = await store.getActiveDesktopSession(params.computerId)
      let createdSession = false
      let initialHostTunnelToken: string | undefined

      if (session) {
        if (session.ownerUserId !== params.userId) {
          return notFound()
        }
      } else {
        const initialConfig = buildInitialConfig(computer, preferredCodec)
        const hostTunnelToken = generateToken()
        const newSession: ComputerDesktopSessionRecord = {
          id: generateId(),
          computerId: params.computerId,
          ownerUserId: params.userId,
          createdByUserId: params.userId,
          status: 'opening',
          transport: 'ws-relay',
          codec: 'negotiating',
          hostTunnelTokenHash: hashComputerSecret(hostTunnelToken),
          nodeId,
          config: initialConfig,
          createdAt: at,
          updatedAt: at,
        }
        const created = await store.createDesktopSession(newSession)
        if (created) {
          session = created
          createdSession = true
          initialHostTunnelToken = hostTunnelToken
        } else {
          const concurrent = await store.getActiveDesktopSession(params.computerId)
          if (!concurrent) {
            return approvalFailure(409, 'session_conflict', '远程桌面会话创建冲突，请重试。')
          }
          session = concurrent
        }
      }

      if (!session) {
        return approvalFailure(409, 'session_conflict', '远程桌面会话创建失败，请重试。')
      }

      const existingViewers = await store.listViewersForSession(session.id)
      const activeViewerCount = existingViewers.filter((viewer) => isActiveViewerStatus(viewer.status)).length
      if (activeViewerCount >= maxViewers) {
        return approvalFailure(409, 'too_many_viewers', '观看人数已达上限。')
      }

      if (createdSession) {
        preferredCodecBySession.set(session.id, preferredCodec ?? 'h264')
        tunnelUrlBySession.set(session.id, tunnelUrl)
        const openToken = initialHostTunnelToken ?? generateToken()
        if (!initialHostTunnelToken) {
          await store.updateDesktopSession(session.id, {
            hostTunnelTokenHash: hashComputerSecret(openToken),
            updatedAt: at,
          })
        }
        sendExecutorMessage(executor.executorId, {
          type: 'computer.desktop.session.open',
          sessionId: session.id,
          computerId: params.computerId,
          tunnelUrl,
          tunnelToken: openToken,
          resume: false,
          config: session.config,
          at,
        })
        await store.appendAuditLog(auditDraft({
          computerId: params.computerId,
          sessionId: session.id,
          actorType: 'user',
          actorId: params.userId,
          eventType: 'desktop.session.opened',
          metadata: {
            codec: session.config.codec,
            transport: session.transport,
          },
          context: params.context,
          createdAt: at,
        }))
        try {
          gate.recordUsageEvent({
            type: 'computer.desktop.session',
            userId: params.userId,
            computerId: params.computerId,
            at,
            metadata: { sessionId: session.id },
          })
        } catch (error) {
          console.error('[computer-desktop-session] gate usage record failed', error instanceof Error ? error.message : String(error))
        }
      }

      const token = generateToken()
      const expiresAt = new Date(atMs + viewerTokenTtlMs).toISOString()
      const viewerId = generateId()
      const viewer = await store.createViewer({
        id: viewerId,
        sessionId: session.id,
        ownerUserId: params.userId,
        clientDeviceId: input.clientDeviceId?.trim() || undefined,
        clientLabel: input.clientLabel?.trim() || undefined,
        clientKind: input.clientKind,
        status: 'connecting',
        viewerTokenHash: hashComputerSecret(token),
        viewerTokenExpiresAt: expiresAt,
        joinedAt: at,
      })

      clearIdleState(session.id)

      await store.appendAuditLog(auditDraft({
        computerId: params.computerId,
        sessionId: session.id,
        viewerId: viewer.id,
        actorType: 'user',
        actorId: params.userId,
        eventType: 'desktop.viewer.joined',
        metadata: {
          clientKind: viewer.clientKind,
          clientLabel: viewer.clientLabel,
          clientDeviceId: viewer.clientDeviceId,
        },
        context: params.context,
        createdAt: at,
      }))

      const wsUrl = buildComputerDesktopWsUrl(viewerWsBaseUrl, {
        session_id: session.id,
        viewer_id: viewer.id,
        token,
      })

      return {
        ok: true,
        value: {
          session: buildComputerDesktopSessionSnapshot(session),
          viewerId: viewer.id,
          token,
          wsUrl,
          expiresAt,
        },
      }
    },

    async renewViewerToken(params: {
      userId: string
      computerId: string
      sessionId: string
      viewerId: string
      context?: ComputerActorContext
      viewerWsBaseUrl?: string
    }): Promise<ComputerServiceResult<ComputerDesktopSessionTokenResponse>> {
      const owned = await getOwnedSession(params)
      if (!owned.ok) {
        return owned
      }
      const session = owned.session
      if (session.closedAt) {
        return approvalFailure(409, 'session_closed', '远程桌面会话已关闭。')
      }
      const viewer = await store.getViewer(params.viewerId)
      if (!viewer || viewer.sessionId !== session.id || viewer.ownerUserId !== params.userId) {
        return approvalFailure(404, 'viewer_not_found', '观看端不存在或无权访问。')
      }
      if (viewer.status === 'revoked' || viewer.status === 'left') {
        return approvalFailure(403, 'viewer_revoked', '观看端已失效，请重新加入。')
      }
      const at = now()
      const atMs = nowMs(at)
      const token = generateToken()
      const expiresAt = new Date(atMs + viewerTokenTtlMs).toISOString()
      const updated = await store.updateViewer(viewer.id, {
        status: viewer.status === 'disconnected' ? 'connecting' : viewer.status,
        viewerTokenHash: hashComputerSecret(token),
        viewerTokenExpiresAt: expiresAt,
      })
      if (!updated) {
        return approvalFailure(404, 'viewer_not_found', '观看端不存在或无权访问。')
      }
      clearIdleState(session.id)
      await store.appendAuditLog(auditDraft({
        computerId: session.computerId,
        sessionId: session.id,
        viewerId: viewer.id,
        actorType: 'user',
        actorId: params.userId,
        eventType: 'desktop.viewer.token_rotated',
        context: params.context,
        createdAt: at,
      }))
      const wsUrl = buildComputerDesktopWsUrl(
        params.viewerWsBaseUrl ?? defaultViewerWsBaseUrl,
        {
          session_id: session.id,
          viewer_id: viewer.id,
          token,
        },
      )
      return {
        ok: true,
        value: { token, wsUrl, expiresAt },
      }
    },

    async validateViewerConnection(params: {
      sessionId: string
      viewerId: string
      token: string
      at?: string
    }): Promise<ViewerConnectionAuthResult> {
      const session = await store.getDesktopSession(params.sessionId)
      if (!session) {
        return { ok: false, reason: 'session_not_found', message: '远程桌面会话不存在。' }
      }
      if (session.closedAt) {
        return { ok: false, reason: 'session_closed', message: '远程桌面会话已关闭。' }
      }
      const viewer = await store.getViewer(params.viewerId)
      if (!viewer || viewer.sessionId !== session.id) {
        return { ok: false, reason: 'viewer_not_found', message: '观看端不存在。' }
      }
      if (viewer.status === 'revoked' || viewer.status === 'left') {
        return { ok: false, reason: 'viewer_revoked', message: '观看端已失效。' }
      }
      if (!params.token || !safeHashEquals(hashComputerSecret(params.token), viewer.viewerTokenHash)) {
        return { ok: false, reason: 'invalid_token', message: '观看端 token 无效。' }
      }
      if (viewer.viewerTokenExpiresAt && Date.parse(viewer.viewerTokenExpiresAt) <= nowMs(params.at)) {
        return { ok: false, reason: 'token_expired', message: '观看端 token 已过期。' }
      }
      return { ok: true, session, viewer }
    },

    async validateHostTunnelToken(params: {
      sessionId: string
      token: string
      executorId?: string
      at?: string
    }): Promise<HostTunnelAuthResult> {
      const session = await store.getDesktopSession(params.sessionId)
      if (!session) {
        return { ok: false, reason: 'session_not_found', message: '远程桌面会话不存在。' }
      }
      if (session.closedAt) {
        return { ok: false, reason: 'session_closed', message: '远程桌面会话已关闭。' }
      }
      if (!params.token || !safeHashEquals(hashComputerSecret(params.token), session.hostTunnelTokenHash)) {
        return { ok: false, reason: 'invalid_token', message: '宿主隧道 token 无效。' }
      }
      if (params.executorId && params.executorId !== session.computerId) {
        return { ok: false, reason: 'executor_mismatch', message: '宿主执行器与会话不匹配。' }
      }
      return { ok: true, session }
    },

    async markViewerConnected(params: {
      sessionId: string
      viewerId: string
      connectionId?: string
      capabilities?: DesktopViewerCapabilities
      at?: string
    }) {
      const viewer = await store.getViewer(params.viewerId)
      if (!viewer || viewer.sessionId !== params.sessionId) {
        return null
      }
      if (viewer.status === 'revoked' || viewer.status === 'left') {
        return viewer
      }
      const at = params.at ?? now()
      clearIdleState(params.sessionId)
      return store.updateViewer(viewer.id, {
        status: 'connected',
        ...(params.connectionId ? { connectionId: params.connectionId } : {}),
        ...(params.capabilities ? { capabilities: { ...params.capabilities } } : {}),
        lastHeartbeatAt: at,
      })
    },

    async markViewerDisconnected(params: {
      sessionId: string
      viewerId: string
      connectionId?: string
      at?: string
    }) {
      const viewer = await store.getViewer(params.viewerId)
      if (!viewer || viewer.sessionId !== params.sessionId) {
        return null
      }
      if (viewer.status === 'revoked' || viewer.status === 'left') {
        return viewer
      }
      if (
        params.connectionId
        && viewer.connectionId
        && viewer.connectionId !== params.connectionId
      ) {
        return viewer
      }
      const at = params.at ?? now()
      const updated = await store.updateViewer(viewer.id, {
        status: 'disconnected',
        lastHeartbeatAt: at,
      })
      await scheduleIdleCloseIfNeeded(params.sessionId, at)
      return updated ?? viewer
    },

    async markViewerHeartbeat(params: {
      sessionId: string
      viewerId: string
      at?: string
    }) {
      const viewer = await store.getViewer(params.viewerId)
      if (!viewer || viewer.sessionId !== params.sessionId || viewer.status !== 'connected') {
        return null
      }
      const at = params.at ?? now()
      const atMs = nowMs(at)
      const key = `${params.sessionId}:${viewer.id}`
      const lastPersistAtMs = lastViewerHeartbeatPersistAt.get(key) ?? 0
      if (atMs - lastPersistAtMs < viewerHeartbeatPersistIntervalMs) {
        return viewer
      }
      lastViewerHeartbeatPersistAt.set(key, atMs)
      return store.updateViewer(viewer.id, { lastHeartbeatAt: at })
    },

    async markHostConnected(params: {
      sessionId: string
      connectionId: string
      executorId?: string
      hostCapabilities?: ComputerHostCapabilities
      at?: string
    }) {
      const session = await store.getDesktopSession(params.sessionId)
      if (!session || session.closedAt) {
        return null
      }
      if (params.executorId && params.executorId !== session.computerId) {
        return null
      }
      const at = params.at ?? now()
      clearHostGraceState(session.id)
      const updated = await store.updateDesktopSession(session.id, {
        status: 'active',
        hostTunnelConnectionId: params.connectionId,
        hostConnectedAt: at,
        updatedAt: at,
      })
      if (!updated) {
        return null
      }
      await store.appendAuditLog(auditDraft({
        computerId: session.computerId,
        sessionId: session.id,
        actorType: 'system',
        actorId: params.executorId ?? session.computerId,
        eventType: 'desktop.session.host_connected',
        metadata: { connectionId: params.connectionId },
        createdAt: at,
      }))
      if (params.hostCapabilities) {
        const computer = await store.getComputer(session.computerId)
        const changed = JSON.stringify(computer?.hostCapabilities ?? null) !== JSON.stringify(params.hostCapabilities)
        if (changed) {
          await store.updateComputerFields(session.computerId, {
            hostCapabilities: params.hostCapabilities,
            updatedAt: at,
          })
        }
      }
      return updated
    },

    async markHostDisconnected(params: {
      sessionId: string
      connectionId?: string
      reason?: string
      at?: string
    }) {
      const session = await store.getDesktopSession(params.sessionId)
      if (!session || session.closedAt) {
        return null
      }
      if (
        params.connectionId
        && session.hostTunnelConnectionId
        && session.hostTunnelConnectionId !== params.connectionId
      ) {
        return null
      }
      const at = params.at ?? now()
      const atMs = nowMs(at)
      const tunnelToken = generateToken()
      const updated = await store.updateDesktopSession(session.id, {
        status: 'waiting_host',
        hostTunnelTokenHash: hashComputerSecret(tunnelToken),
        hostDisconnectedAt: at,
        updatedAt: at,
      })
      if (!updated) {
        return null
      }
      const tunnelUrl = tunnelUrlBySession.get(session.id) ?? defaultTunnelUrl
      sendExecutorMessage(session.computerId, {
        type: 'computer.desktop.session.open',
        sessionId: session.id,
        computerId: session.computerId,
        tunnelUrl,
        tunnelToken,
        resume: true,
        config: updated.config,
        at,
      })
      scheduleHostGraceTimer(session.id, atMs)
      await store.appendAuditLog(auditDraft({
        computerId: session.computerId,
        sessionId: session.id,
        actorType: 'system',
        actorId: params.connectionId ?? session.computerId,
        eventType: 'desktop.session.host_disconnected',
        metadata: {
          connectionId: params.connectionId,
          reason: params.reason,
        },
        createdAt: at,
      }))
      return updated
    },

    async updateSessionConfig(params: {
      sessionId: string
      codec?: ComputerDesktopCodecState
      config?: DesktopSessionConfig
      at?: string
    }) {
      const session = await store.getDesktopSession(params.sessionId)
      if (!session || session.closedAt) {
        return null
      }
      const nextCodec = params.codec ?? session.codec
      const nextConfig = params.config
        ? { ...session.config, ...params.config, ...(params.config.codec ? { codec: params.config.codec } : {}) }
        : {
            ...session.config,
            ...(params.codec && params.codec !== 'negotiating' ? { codec: params.codec } : {}),
          }
      return store.updateDesktopSession(session.id, {
        codec: nextCodec,
        config: nextConfig,
        updatedAt: params.at ?? now(),
      })
    },

    async leaveViewer(params: {
      userId: string
      computerId: string
      sessionId: string
      viewerId: string
      context?: ComputerActorContext
    }): Promise<ComputerServiceResult<{ ok: true }>> {
      return removeViewer(params, 'leave')
    },

    async revokeViewer(params: {
      userId: string
      computerId: string
      sessionId: string
      viewerId: string
      reason?: string
      context?: ComputerActorContext
    }): Promise<ComputerServiceResult<{ ok: true }>> {
      return removeViewer(params, 'revoke')
    },

    async closeSession(params: {
      userId: string
      computerId: string
      sessionId: string
      reason?: string
      context?: ComputerActorContext
    }): Promise<ComputerServiceResult<{ ok: true }>> {
      const owned = await getOwnedSession(params)
      if (!owned.ok) {
        return owned
      }
      if (owned.session.closedAt) {
        return { ok: true, value: { ok: true } }
      }
      const reason = params.reason?.trim() || 'owner_closed'
      await closeSessionInternal({
        sessionId: owned.session.id,
        reason,
        executorReason: 'owner_closed',
        actorType: 'user',
        actorId: params.userId,
        context: params.context,
      })
      return { ok: true, value: { ok: true } }
    },

    async sweepIdleSessions(at?: string) {
      const currentAt = at ?? now()
      const currentMs = nowMs(currentAt)
      const sessionIds = [...idleSinceBySession.entries()]
        .filter(([, idleSince]) => currentMs - idleSince >= idleGraceMs)
        .map(([sessionId]) => sessionId)
      const closedSessions: ComputerDesktopSessionRecord[] = []
      for (const sessionId of sessionIds) {
        const viewers = await store.listViewersForSession(sessionId)
        if (viewers.some((viewer) => isConnectedViewerStatus(viewer.status))) {
          clearIdleState(sessionId)
          continue
        }
        clearIdleState(sessionId)
        const closed = await closeSessionInternal({
          sessionId,
          reason: 'viewer_left',
          executorReason: 'viewer_left',
          actorType: 'system',
          at: currentAt,
        })
        if (closed) {
          closedSessions.push(closed)
        }
      }
      return closedSessions
    },

    async sweepHostGraceSessions(at?: string) {
      const currentAt = at ?? now()
      const currentMs = nowMs(currentAt)
      const sessionIds = [...hostGraceDeadlineBySession.entries()]
        .filter(([, deadline]) => currentMs >= deadline)
        .map(([sessionId]) => sessionId)
      const closedSessions: ComputerDesktopSessionRecord[] = []
      for (const sessionId of sessionIds) {
        clearHostGraceState(sessionId)
        const closed = await closeSessionInternal({
          sessionId,
          reason: 'host_timeout',
          executorReason: 'error',
          actorType: 'system',
          at: currentAt,
        })
        if (closed) {
          closedSessions.push(closed)
        }
      }
      return closedSessions
    },

    async closeActiveSessionsOnStartup(options: { at?: string } = {}) {
      const at = options.at ?? now()
      const closed = await store.closeAllActiveDesktopSessions({
        closedAt: at,
        reason: 'server_restart',
      })
      for (const timer of idleTimersBySession.values()) {
        clearTimeout(timer)
      }
      for (const timer of hostGraceTimersBySession.values()) {
        clearTimeout(timer)
      }
      idleTimersBySession.clear()
      idleSinceBySession.clear()
      hostGraceTimersBySession.clear()
      hostGraceDeadlineBySession.clear()
      preferredCodecBySession.clear()
      tunnelUrlBySession.clear()
      lastViewerHeartbeatPersistAt.clear()
      for (const session of closed) {
        await store.appendAuditLog(auditDraft({
          computerId: session.computerId,
          sessionId: session.id,
          actorType: 'system',
          eventType: 'desktop.session.closed',
          metadata: { reason: 'server_restart' },
          createdAt: at,
        }))
        await publishEvent({
          type: 'session_closed',
          session,
          computerId: session.computerId,
          reason: 'server_restart',
          at,
          actorType: 'system',
        })
      }
      return closed
    },

    dispose() {
      for (const timer of idleTimersBySession.values()) {
        clearTimeout(timer)
      }
      for (const timer of hostGraceTimersBySession.values()) {
        clearTimeout(timer)
      }
      idleTimersBySession.clear()
      hostGraceTimersBySession.clear()
      listeners.clear()
    },
  }

  return service
}

export type ComputerDesktopSessionService = ReturnType<typeof createComputerDesktopSessionService>

export const computerDesktopSessionService = createComputerDesktopSessionService()
