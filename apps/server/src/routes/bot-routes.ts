// [INPUT]: Authenticated owner HTTP requests for Bots and placement policy, plus optional agent/placement adapters.
// [OUTPUT]: /api/bots CRUD aliases (BotDto), placement-policy GET/PUT, and A3 work-items/approvals/audit projections.
// [POS]: HTTP protocol layer for the A1/A3 BOT contract, keeping /api/agents behavior untouched.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'

import { randomBuiltInAgentAvatarUrl } from '@shared/agent-avatars'
import { isCustomAgentVisibleInWorkspace, readCustomAgentConfig, resolvePrimaryAgentId, writeCustomAgentConfig } from '@shared/custom-agent'
import { botTargetFromParts, normalizeBotTarget, type BotPlacementPolicyUpdateRequest, type BotTarget } from '@shared/bot-placement'
import type { AgentRecord } from '@shared/types'
import { agentService } from '../integrations/agent/service'
import { ensureAgentMindFiles, settleMindInitialization } from '../services/agent-mind-files'
import { ensureAgentWorkdir } from '../services/agent-workdir-service'
import { botPlacementService, type BotPlacementService, type BotPlacementServiceResult } from '../services/bot-placement-service'
import { botAttributionService, isValidBotProjectionCursor, MAX_BOT_PROJECTION_LIMIT, type BotAttributionQuery, type BotAttributionService } from '../services/bot-attribution-service'
import { isBotInterruptionReason, isBotRuntimeEventKind } from '@shared/bot-runtime-diagnostics'
import { listBotRuntimeEvents } from '../storage/postgres/bot-runtime-event-store'
import { loadState } from '../storage/app-state-store'
import { removeMainChatSessionsForDeletedAgent } from './project-main-chat'
import { agentSchema, agentUpdateSchema, getUserIdFromHeader, withState } from './shared'
import { normalizeAgentMutationPayload, syncAgentChannelBindings } from './system-routes/helpers'

export interface BotCrudAdapter {
  getUserAgents(userId: string): AgentRecord[]
  getAllAgents(): AgentRecord[]
  getAgent(agentId: string): AgentRecord | null
  registerAgent(
    name: string,
    type: string,
    endpoint: string | null,
    config: Record<string, unknown>,
    ownerUserId?: string,
  ): AgentRecord
  updateAgent(
    id: string,
    payload: {
      name: string
      type: string
      endpoint: string | null
      config: Record<string, unknown>
      ownerUserId?: string
    },
  ): AgentRecord | null
  deleteAgent(agentId: string): boolean
  clearOtherPrimaryAgents(userId: string, exceptAgentId: string): void
}

export interface BotRouteSideEffects {
  ensureAgentWorkdir: (agentId: string) => unknown
  ensureAgentMindFiles: (params: {
    agentId: string
    agentName: string
    userId: string
    config?: Record<string, unknown>
  }) => Promise<unknown>
  syncAgentChannelBindings: typeof syncAgentChannelBindings
  onBotDeleted: (agentId: string, userId: string) => Promise<void>
}

export interface BotRouteOptions {
  agents?: BotCrudAdapter
  placementService?: BotPlacementService
  attributionService?: BotAttributionService
  sideEffects?: Partial<BotRouteSideEffects>
}

const defaultSideEffects: BotRouteSideEffects = {
  ensureAgentWorkdir,
  ensureAgentMindFiles,
  syncAgentChannelBindings,
  onBotDeleted: async (agentId, userId) => {
    const nextState = removeMainChatSessionsForDeletedAgent(loadState(), agentId, userId)
    await withState(nextState, undefined, userId, { includeResources: false })
  },
}

const botTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cloud-headless') }),
  z.object({ kind: z.literal('computer'), computerId: z.string().trim().min(1).max(128) }),
  z.object({ kind: z.literal('executor'), executorId: z.string().trim().min(1).max(128) }),
])

const placementPolicyPutSchema = z.object({
  defaultTarget: botTargetSchema.optional(),
  defaultTargetKind: z.enum(['cloud-headless', 'computer', 'executor']).optional(),
  defaultTargetId: z.string().trim().max(128).nullable().optional(),
  allowAgentChoice: z.boolean().optional(),
  allowedTargets: z.array(botTargetSchema).max(64).optional(),
})

const parsePlacementPolicyPayload = (raw: unknown): BotPlacementPolicyUpdateRequest | null => {
  const parsed = placementPolicyPutSchema.safeParse(raw)
  if (!parsed.success) {
    return null
  }
  const data = parsed.data
  let defaultTarget: BotTarget | null = data.defaultTarget ?? null
  const hasFlatFields = data.defaultTargetKind !== undefined || data.defaultTargetId !== undefined
  if (defaultTarget && hasFlatFields) {
    return null
  }
  if (!defaultTarget) {
    if (!data.defaultTargetKind) {
      return null
    }
    defaultTarget = botTargetFromParts(data.defaultTargetKind, data.defaultTargetId)
    if (!defaultTarget) {
      return null
    }
  }
  return {
    defaultTarget: normalizeBotTarget(defaultTarget),
    ...(data.allowAgentChoice !== undefined ? { allowAgentChoice: data.allowAgentChoice } : {}),
    ...(data.allowedTargets !== undefined
      ? { allowedTargets: data.allowedTargets.map((target) => normalizeBotTarget(target)) }
      : {}),
  }
}

const findConflictingBotName = (
  crud: BotCrudAdapter,
  name: string,
  userId: string,
  currentId?: string,
) => {
  const normalized = name.trim().toLowerCase()
  if (!normalized) {
    return null
  }
  return crud.getAllAgents().find((agent) => {
    if (agent.ownerUserId !== userId) {
      return false
    }
    if (currentId && agent.id === currentId) {
      return false
    }
    return agent.name.trim().toLowerCase() === normalized
  }) ?? null
}

export const registerBotRoutes = (
  app: Hono,
  requireAuth: MiddlewareHandler,
  options: BotRouteOptions = {},
) => {
  const crud: BotCrudAdapter = options.agents ?? agentService
  const placementService = options.placementService ?? botPlacementService
  const attributionService = options.attributionService ?? botAttributionService
  const sideEffects: BotRouteSideEffects = {
    ...defaultSideEffects,
    ...options.sideEffects,
  }

  const getOwnedAgent = (userId: string, botId: string) => {
    const agent = crud.getAgent(botId)
    return agent && agent.ownerUserId === userId ? agent : null
  }

  const botNotFound = (c: Parameters<MiddlewareHandler>[0]) => (
    c.json({ code: 'bot_not_found', message: 'BOT 不存在或不属于当前账号。' }, 404)
  )

  const respondWithPlacementResult = <T,>(c: Parameters<MiddlewareHandler>[0], result: BotPlacementServiceResult<T>) => {
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status as 400)
    }
    return c.json(result.value)
  }

  const parseProjectionQuery = (c: Parameters<MiddlewareHandler>[0]): BotAttributionQuery | null => {
    const limitRaw = c.req.query('limit')?.trim()
    if (limitRaw) {
      const limit = Number.parseInt(limitRaw, 10)
      if (!Number.isFinite(limit) || String(limit) !== limitRaw || limit < 1 || limit > MAX_BOT_PROJECTION_LIMIT) {
        return null
      }
    }
    const cursor = c.req.query('cursor')?.trim() || null
    if (!isValidBotProjectionCursor(cursor)) {
      return null
    }
    return {
      ...(limitRaw ? { limit: Number.parseInt(limitRaw, 10) } : {}),
      ...(cursor ? { cursor } : {}),
      ...(c.req.query('entry')?.trim() ? { entry: c.req.query('entry')!.trim() } : {}),
      ...(c.req.query('source')?.trim() ? { source: c.req.query('source')!.trim() } : {}),
      ...(c.req.query('status')?.trim() ? { status: c.req.query('status')!.trim() } : {}),
      ...(c.req.query('kind')?.trim() ? { kind: c.req.query('kind')!.trim() } : {}),
      ...(c.req.query('type')?.trim() ? { type: c.req.query('type')!.trim() } : {}),
      ...(c.req.query('eventType')?.trim() ? { eventType: c.req.query('eventType')!.trim() } : {}),
    }
  }

  const requireOwnedBotForProjection = (
    c: Parameters<MiddlewareHandler>[0],
  ): { ok: true; userId: string; botId: string } | { ok: false; response: Response } => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return { ok: false, response: c.json({ message: '未登录' }, 401) }
    const botId = c.req.param('botId')?.trim() || ''
    if (!botId) {
      return { ok: false, response: c.json({ code: 'invalid_request', message: '缺少 BOT ID。' }, 400) }
    }
    if (!getOwnedAgent(userId, botId)) {
      return { ok: false, response: botNotFound(c) }
    }
    return { ok: true, userId, botId }
  }

  // Task #68: owner-scoped diagnostic feed for bot interruptions and worker-node offline events.
  app.get('/api/bot-runtime-events', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const kindRaw = c.req.query('kind')?.trim() || undefined
    if (kindRaw && !isBotRuntimeEventKind(kindRaw)) {
      return c.json({ code: 'invalid_request', message: 'kind 参数无效。' }, 400)
    }
    const reasonRaw = c.req.query('reason')?.trim() || undefined
    if (reasonRaw && !isBotInterruptionReason(reasonRaw)) {
      return c.json({ code: 'invalid_request', message: 'reason 参数无效。' }, 400)
    }
    const limitRaw = c.req.query('limit')?.trim()
    let limit = 50
    if (limitRaw) {
      const parsed = Number.parseInt(limitRaw, 10)
      if (!Number.isFinite(parsed) || String(parsed) !== limitRaw || parsed < 1 || parsed > 200) {
        return c.json({ code: 'invalid_request', message: 'limit 参数无效。' }, 400)
      }
      limit = parsed
    }
    const cursorOccurredAt = c.req.query('cursorOccurredAt')?.trim() || ''
    const cursorId = c.req.query('cursorId')?.trim() || ''
    const page = await listBotRuntimeEvents({
      ownerUserId: userId,
      botId: c.req.query('botId')?.trim() || undefined,
      sessionId: c.req.query('sessionId')?.trim() || undefined,
      nodeId: c.req.query('nodeId')?.trim() || undefined,
      kind: kindRaw && isBotRuntimeEventKind(kindRaw) ? kindRaw : undefined,
      reason: reasonRaw && isBotInterruptionReason(reasonRaw) ? reasonRaw : undefined,
      limit,
      cursor: cursorOccurredAt && cursorId ? { occurredAt: cursorOccurredAt, id: cursorId } : null,
    })
    return c.json(page)
  })

  app.get('/api/bots/:botId/work-items', requireAuth, async (c) => {
    const owned = requireOwnedBotForProjection(c)
    if (!owned.ok) return owned.response
    const query = parseProjectionQuery(c)
    if (!query) {
      return c.json({ code: 'invalid_request', message: '分页参数无效。' }, 400)
    }
    const page = await attributionService.listWorkItems(owned.userId, owned.botId, query)
    return c.json({ botId: owned.botId, ...page })
  })

  app.get('/api/bots/:botId/approvals', requireAuth, async (c) => {
    const owned = requireOwnedBotForProjection(c)
    if (!owned.ok) return owned.response
    const query = parseProjectionQuery(c)
    if (!query) {
      return c.json({ code: 'invalid_request', message: '分页参数无效。' }, 400)
    }
    const page = await attributionService.listApprovals(owned.userId, owned.botId, query)
    return c.json({ botId: owned.botId, ...page })
  })

  app.get('/api/bots/:botId/audit', requireAuth, async (c) => {
    const owned = requireOwnedBotForProjection(c)
    if (!owned.ok) return owned.response
    const query = parseProjectionQuery(c)
    if (!query) {
      return c.json({ code: 'invalid_request', message: '分页参数无效。' }, 400)
    }
    const page = await attributionService.listAudit(owned.userId, owned.botId, query)
    return c.json({ botId: owned.botId, ...page })
  })

  app.get('/api/bots/:botId/placement-policy', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || ''
    if (!botId) return c.json({ code: 'invalid_request', message: '缺少 BOT ID。' }, 400)
    const result = await placementService.getPlacementPolicy(userId, botId)
    return respondWithPlacementResult(c, result)
  })

  app.put('/api/bots/:botId/placement-policy', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || ''
    if (!botId) return c.json({ code: 'invalid_request', message: '缺少 BOT ID。' }, 400)
    const raw = await c.req.json().catch(() => null)
    const payload = parsePlacementPolicyPayload(raw)
    if (!payload) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const result = await placementService.putPlacementPolicy(userId, botId, payload)
    return respondWithPlacementResult(c, result)
  })

  app.get('/api/bots', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)!
    const workspaceId = c.req.query('workspaceId')?.trim() || ''
    const agents = crud.getUserAgents(userId)
    const primaryBotId = resolvePrimaryAgentId(agents)
    const visibleAgents = workspaceId
      ? agents.filter((agent) => isCustomAgentVisibleInWorkspace(
        readCustomAgentConfig(agent.config),
        { userId, ownerUserId: agent.ownerUserId, workspaceId },
      ))
      : agents
    const bots = await placementService.buildBotDtos(userId, visibleAgents)
    return c.json({ bots, primaryBotId })
  })

  app.post('/api/bots', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const rawPayload = await c.req.json().catch(() => ({}))
    const parsedPayload = agentSchema.safeParse(rawPayload)
    if (!parsedPayload.success) {
      return c.json({ message: parsedPayload.error.issues[0]?.message || '请求参数无效。' }, 400)
    }
    const payload = parsedPayload.data
    const workspaceId = typeof rawPayload.workspaceId === 'string' ? rawPayload.workspaceId.trim() : ''
    const normalized = normalizeAgentMutationPayload(payload)
    const normalizedAvatarConfig = readCustomAgentConfig(normalized.config)
    if (!normalizedAvatarConfig.avatarUrl.trim()) {
      normalized.config = writeCustomAgentConfig(normalized.config, {
        ...normalizedAvatarConfig,
        avatarUrl: randomBuiltInAgentAvatarUrl(),
      })
    }
    if (workspaceId) {
      const config = readCustomAgentConfig(normalized.config)
      if (!config.workspaceIds.includes(workspaceId)) {
        normalized.config = writeCustomAgentConfig(normalized.config, {
          ...config,
          workspaceIds: [...config.workspaceIds, workspaceId],
        })
      }
    }
    if (findConflictingBotName(crud, normalized.name, userId)) {
      return c.json({ message: 'Bot 名称已存在，请换一个。' }, 409)
    }

    const agent = crud.registerAgent(normalized.name, normalized.type, normalized.endpoint, normalized.config, userId)
    if (readCustomAgentConfig(agent.config).isPrimary) {
      crud.clearOtherPrimaryAgents(userId, agent.id)
    }
    sideEffects.ensureAgentWorkdir(agent.id)
    const syncStatusPromise = agent.type.trim().toLowerCase() === 'custom'
      ? sideEffects.syncAgentChannelBindings({
          requestUrl: c.req.url,
          agentId: agent.id,
          workspaceId: workspaceId || undefined,
          profile: readCustomAgentConfig(agent.config),
        })
      : Promise.resolve(null)
    const mindInitPromise = settleMindInitialization(sideEffects.ensureAgentMindFiles({
      agentId: agent.id,
      agentName: agent.name,
      userId,
      config: agent.config,
    }))
    const [bot, syncStatus, mindInit] = await Promise.all([
      placementService.buildBotDto(userId, agent),
      syncStatusPromise,
      mindInitPromise,
    ])
    if (syncStatus) {
      return c.json({
        bot,
        syncStatus,
        ...(mindInit.ok ? {} : { mindInitError: mindInit.message }),
      })
    }
    return c.json({
      bot,
      ...(mindInit.ok ? {} : { mindInitError: mindInit.message }),
    })
  })

  app.get('/api/bots/:botId', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || ''
    const agent = getOwnedAgent(userId, botId)
    if (!agent) return botNotFound(c)
    const bot = await placementService.buildBotDto(userId, agent)
    return c.json({ bot })
  })

  const updateBotHandler = async (c: Parameters<MiddlewareHandler>[0]) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || ''
    const parsedPayload = agentUpdateSchema.safeParse(await c.req.json().catch(() => ({})))
    if (!parsedPayload.success) {
      return c.json({ message: parsedPayload.error.issues[0]?.message || '请求参数无效。' }, 400)
    }
    const payload = parsedPayload.data
    const currentAgent = getOwnedAgent(userId, botId)
    if (!currentAgent) return botNotFound(c)

    const normalized = normalizeAgentMutationPayload(payload)
    if (findConflictingBotName(crud, normalized.name, userId, botId)) {
      return c.json({ message: 'Bot 名称已存在，请换一个。' }, 409)
    }
    const agent = crud.updateAgent(botId, {
      name: normalized.name,
      type: normalized.type,
      endpoint: normalized.endpoint,
      config: normalized.config,
      ownerUserId: currentAgent.ownerUserId || userId,
    })
    if (!agent) return botNotFound(c)
    if (readCustomAgentConfig(agent.config).isPrimary) {
      crud.clearOtherPrimaryAgents(currentAgent.ownerUserId || userId, agent.id)
    }
    const bot = await placementService.buildBotDto(userId, agent)
    if (agent.type.trim().toLowerCase() === 'custom') {
      const profile = readCustomAgentConfig(agent.config)
      const syncStatus = await sideEffects.syncAgentChannelBindings({
        requestUrl: c.req.url,
        agentId: agent.id,
        workspaceId: readCustomAgentConfig(agent.config).workspaceIds[0],
        profile,
        previousProfile: readCustomAgentConfig(currentAgent.config),
      })
      return c.json({ bot, syncStatus })
    }
    return c.json({ bot })
  }

  app.put('/api/bots/:botId', requireAuth, updateBotHandler)
  app.patch('/api/bots/:botId', requireAuth, updateBotHandler)

  app.delete('/api/bots/:botId', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || ''
    const agent = getOwnedAgent(userId, botId)
    if (!agent) return botNotFound(c)
    const deleted = crud.deleteAgent(botId)
    if (!deleted) return botNotFound(c)
    await placementService.deletePolicyForBot(botId)
    await sideEffects.onBotDeleted(botId, userId)
    return c.json({ ok: true })
  })
}
