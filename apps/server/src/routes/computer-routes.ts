// [INPUT]: Authenticated owner HTTP requests for Computers and an optional registry service for tests.
// [OUTPUT]: /api/computers/* owner APIs: enrollment, list/detail, approve/reject/revoke, policy, audit, and gated desktop entry.
// [POS]: HTTP protocol layer for the Computer registry and approval loop (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { computerRegistryService, type ComputerRegistryService, type ComputerServiceResult } from '../services/computer-registry-service'
import { computerDesktopSessionService, type ComputerDesktopSessionService } from '../services/computer-desktop-session-service'
import { computerBindingService, type ComputerBindingService } from '../services/computer-binding-service'
import { computerApprovalService, type ComputerApprovalService } from '../services/computer-approval-service'
import { computerControlLeaseService, type ComputerControlLeaseService } from '../services/computer-control-lease-service'
import { computerEventService, type ComputerEventService } from '../services/computer-event-service'
import { toPreviewTunnelWsUrl } from '../services/preview-hostname'
import { getUserIdFromHeader } from './shared'

const enrollmentSchema = z.object({
  platform: z.string().trim().max(64).optional(),
  preferredName: z.string().trim().max(120).optional(),
})

const approveSchema = z.object({
  approvalCode: z.string().trim().max(64).optional(),
  allowRemoteDesktop: z.boolean().optional(),
})

const rejectSchema = z.object({
  reason: z.string().trim().max(300).optional(),
})

const accessPolicyPatchSchema = z.object({
  allowRemoteDesktop: z.boolean().optional(),
  allowAgentControl: z.boolean().optional(),
})

const updateComputerSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  accessPolicy: accessPolicyPatchSchema.optional(),
})

const revokeSchema = z.object({
  reason: z.string().trim().max(300).optional(),
})

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
})

const desktopSessionRequestSchema = z.object({
  clientDeviceId: z.string().trim().max(128).optional(),
  clientLabel: z.string().trim().max(120).optional(),
  clientKind: z.enum(['web', 'desktop', 'mobile']).optional(),
  preferredCodec: z.enum(['h264', 'jpeg']).optional(),
})

const botComputerPermissionsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  screenshot: z.boolean().optional(),
  windowInfo: z.boolean().optional(),
  input: z.boolean().optional(),
  launchApps: z.enum(['deny', 'ask', 'allow']).optional(),
  sensitiveActions: z.enum(['deny', 'ask']).optional(),
  allowedApps: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  deniedApps: z.array(z.string().trim().min(1).max(128)).max(64).optional(),
  allowedDisplays: z.array(z.number().int().min(0)).max(16).optional(),
  maxInputActionsPerMinute: z.number().int().min(1).max(600).optional(),
})

const createBindingSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  permissions: botComputerPermissionsPatchSchema.optional(),
})

const updateBindingSchema = z.object({
  permissions: botComputerPermissionsPatchSchema.optional(),
  status: z.enum(['active', 'suspended']).optional(),
})

const approvalRespondSchema = z.object({
  decision: z.enum(['approve', 'reject']),
})

const controlTakeoverSchema = z.object({
  sessionId: z.string().trim().max(128).optional(),
})

export interface ComputerRouteOptions {
  bindingService?: ComputerBindingService
  approvalService?: ComputerApprovalService
  leaseService?: ComputerControlLeaseService
  eventService?: ComputerEventService
}

const getClientContext = (c: Parameters<MiddlewareHandler>[0]) => {
  const forwardedFor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  return {
    ip: forwardedFor || c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-real-ip')?.trim() || undefined,
    userAgent: c.req.header('user-agent')?.trim() || undefined,
  }
}

const respondWithResult = <T,>(c: Parameters<MiddlewareHandler>[0], result: ComputerServiceResult<T>) => {
  if (!result.ok) {
    return c.json({ code: result.code, message: result.message }, result.status as 400)
  }
  return c.json(result.value)
}

const parseJson = async <T,>(c: Parameters<MiddlewareHandler>[0], schema: z.ZodType<T>) => {
  const raw = await c.req.json().catch(() => ({}))
  return schema.safeParse(raw)
}

const toDesktopWsBaseUrl = (c: Parameters<MiddlewareHandler>[0], path: string) => {
  const previewWsUrl = new URL(toPreviewTunnelWsUrl({
    requestUrl: c.req.url,
    headers: c.req.raw.headers,
  }))
  previewWsUrl.pathname = path
  previewWsUrl.search = ''
  previewWsUrl.hash = ''
  return previewWsUrl.toString()
}

export const registerComputerRoutes = (
  app: Hono,
  requireAuth: MiddlewareHandler,
  service: ComputerRegistryService = computerRegistryService,
  desktopSessionService: ComputerDesktopSessionService = computerDesktopSessionService,
  options: ComputerRouteOptions = {},
) => {
  const bindingService = options.bindingService ?? computerBindingService
  const approvalService = options.approvalService ?? computerApprovalService
  const leaseService = options.leaseService ?? computerControlLeaseService
  const eventService = options.eventService ?? computerEventService
  app.post('/api/computers/enrollments', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, enrollmentSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const result = await service.createEnrollment(userId, parsed.data, getClientContext(c))
    return respondWithResult(c, result)
  })

  app.get('/api/computers', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const result = await service.listComputers(userId)
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json({ computers: result.value })
  })

  app.get('/api/computers/:id', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.getComputer(userId, computerId)
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })

  app.post('/api/computers/:id/approve', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, approveSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '批准码不能为空。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.approveComputer(userId, computerId, parsed.data, getClientContext(c))
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })

  app.post('/api/computers/:id/reject', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, rejectSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.rejectComputer(userId, computerId, parsed.data, getClientContext(c))
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })

  app.patch('/api/computers/:id', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, updateComputerSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.updateComputer(userId, computerId, parsed.data, getClientContext(c))
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })

  app.post('/api/computers/:id/revoke', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, revokeSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.revokeComputer(userId, computerId, parsed.data, getClientContext(c))
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })

  app.post('/api/computers/:id/desktop-sessions', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = await parseJson(c, desktopSessionRequestSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await desktopSessionService.createOrJoinSession({
      userId,
      computerId,
      input: parsed.data,
      context: getClientContext(c),
      viewerWsBaseUrl: toDesktopWsBaseUrl(c, '/api/computer-desktop/viewers/ws'),
      tunnelUrl: toDesktopWsBaseUrl(c, '/api/computer-desktop/tunnels/ws'),
    })
    return respondWithResult(c, result)
  })

  app.post('/api/computers/:id/desktop-sessions/:sessionId/viewers/:viewerId/token', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const sessionId = c.req.param('sessionId')?.trim() || ''
    const viewerId = c.req.param('viewerId')?.trim() || ''
    const result = await desktopSessionService.renewViewerToken({
      userId,
      computerId,
      sessionId,
      viewerId,
      context: getClientContext(c),
      viewerWsBaseUrl: toDesktopWsBaseUrl(c, '/api/computer-desktop/viewers/ws'),
    })
    return respondWithResult(c, result)
  })

  app.delete('/api/computers/:id/desktop-sessions/:sessionId/viewers/:viewerId', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const sessionId = c.req.param('sessionId')?.trim() || ''
    const viewerId = c.req.param('viewerId')?.trim() || ''
    const result = await desktopSessionService.leaveViewer({
      userId,
      computerId,
      sessionId,
      viewerId,
      context: getClientContext(c),
    })
    return respondWithResult(c, result)
  })

  app.delete('/api/computers/:id/desktop-sessions/:sessionId', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const sessionId = c.req.param('sessionId')?.trim() || ''
    const result = await desktopSessionService.closeSession({
      userId,
      computerId,
      sessionId,
      reason: 'owner_closed',
      context: getClientContext(c),
    })
    return respondWithResult(c, result)
  })

  const requireOwnedComputer = async (c: Parameters<MiddlewareHandler>[0], userId: string, computerId: string) => {
    const result = await service.getComputer(userId, computerId)
    if (!result.ok) {
      return { ok: false as const, response: respondWithResult(c, result) }
    }
    return { ok: true as const, computer: result.value }
  }

  app.get('/api/computers/:id/bindings', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const computerId = c.req.param('id')?.trim() || ''
    const includeRevoked = c.req.query('includeRevoked') === '1'
    const result = await bindingService.listBindings(userId, computerId, { includeRevoked })
    if (!result.ok) return respondWithResult(c, result)
    return c.json({ bindings: result.value })
  })

  app.post('/api/computers/:id/bindings', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const parsed = await parseJson(c, createBindingSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await bindingService.createBinding(userId, computerId, parsed.data, getClientContext(c))
    return respondWithResult(c, result)
  })

  const handleUpdateBinding = async (c: Parameters<MiddlewareHandler>[0]) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const parsed = await parseJson(c, updateBindingSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const bindingId = c.req.param('bindingId')?.trim() || ''
    const result = await bindingService.updateBinding(userId, computerId, bindingId, parsed.data, getClientContext(c))
    return respondWithResult(c, result)
  }

  const handleDeleteBinding = async (c: Parameters<MiddlewareHandler>[0]) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const parsed = await parseJson(c, revokeSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const bindingId = c.req.param('bindingId')?.trim() || ''
    const result = await bindingService.revokeBinding(userId, computerId, bindingId, parsed.data, getClientContext(c))
    return respondWithResult(c, result)
  }

  app.patch('/api/computers/:id/bot-bindings/:bindingId', requireAuth, handleUpdateBinding)
  app.patch('/api/computers/:id/bindings/:bindingId', requireAuth, handleUpdateBinding)
  app.delete('/api/computers/:id/bot-bindings/:bindingId', requireAuth, handleDeleteBinding)
  app.delete('/api/computers/:id/bindings/:bindingId', requireAuth, handleDeleteBinding)

  const handleBotComputer = async (c: Parameters<MiddlewareHandler>[0]) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const botId = c.req.param('botId')?.trim() || c.req.param('agentId')?.trim() || ''
    if (!botId) return c.json({ code: 'invalid_request', message: '缺少 BOT ID。' }, 400)
    const result = await bindingService.getBotComputer(userId, botId)
    if (!result.ok) return respondWithResult(c, result)
    return c.json(result.value)
  }
  app.get('/api/bots/:botId/computer', requireAuth, handleBotComputer)
  app.get('/api/agents/:agentId/computer', requireAuth, handleBotComputer)

  app.get('/api/computers/:id/approvals', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const computerId = c.req.param('id')?.trim() || ''
    const owned = await requireOwnedComputer(c, userId, computerId)
    if (!owned.ok) return owned.response
    return c.json(await approvalService.listPendingForComputer(computerId))
  })

  app.post('/api/computers/:id/approvals/:approvalId/respond', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const parsed = await parseJson(c, approvalRespondSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const approvalId = c.req.param('approvalId')?.trim() || ''
    const owned = await requireOwnedComputer(c, userId, computerId)
    if (!owned.ok) return owned.response
    const resolved = await approvalService.resolveApproval({
      approvalId,
      decision: parsed.data.decision,
      userId,
    })
    if (!resolved.ok) {
      if (resolved.reason === 'already_resolved' || resolved.reason === 'expired') {
        return c.json({
          code: resolved.reason === 'expired' ? 'approval_expired' : 'approval_already_resolved',
          message: resolved.reason === 'expired' ? '审批已过期。' : '审批已结束。',
          ...(resolved.existingDecision ? { existingDecision: resolved.existingDecision } : {}),
        }, 409)
      }
      return c.json(
        { code: resolved.reason === 'forbidden' ? 'forbidden' : 'approval_not_found', message: '审批不存在或已结束。' },
        resolved.reason === 'forbidden' ? 403 : 404,
      )
    }
    return c.json({
      ok: true,
      approvalId: resolved.record.approvalId,
      decision: resolved.decision,
      ...(resolved.idempotent ? { idempotent: true } : {}),
    })
  })

  app.post('/api/computers/:id/control/takeover', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const parsed = await parseJson(c, controlTakeoverSchema)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '请求参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const owned = await requireOwnedComputer(c, userId, computerId)
    if (!owned.ok) return owned.response
    if (owned.computer.approvalStatus !== 'approved') {
      return c.json({ code: 'computer_not_approved', message: '电脑尚未通过批准。' }, 403)
    }
    const result = await leaseService.takeover({
      computerId,
      sessionId: parsed.data.sessionId,
      requester: {
        kind: 'human',
        userId,
        connectionId: `owner:${userId}`,
        label: 'Owner',
      },
      context: getClientContext(c),
    })
    if (!result.ok) {
      const status = result.reason === 'computer_not_found' ? 404 : 409
      return c.json({
        code: result.reason,
        message: result.reason === 'control_busy' ? '当前无法接管电脑控制权。' : '接管失败。',
        ...(result.holder ? { holder: result.holder } : {}),
      }, status)
    }
    return c.json({
      ok: true,
      lease: result.state,
      holder: result.state.holder,
    })
  })

  app.post('/api/computers/:id/control/release', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const computerId = c.req.param('id')?.trim() || ''
    const owned = await requireOwnedComputer(c, userId, computerId)
    if (!owned.ok) return owned.response
    const result = await leaseService.release({
      computerId,
      holderKind: 'human',
      holderUserId: userId,
      reason: 'released',
      actorType: 'user',
      actorId: userId,
      context: getClientContext(c),
    })
    return c.json({ ok: result.ok, released: result.ok })
  })

  app.get('/api/computers/:id/events/recent', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return c.json({ message: '未登录' }, 401)
    const computerId = c.req.param('id')?.trim() || ''
    const owned = await requireOwnedComputer(c, userId, computerId)
    if (!owned.ok) return owned.response
    const limit = Math.max(1, Math.min(120, Number(c.req.query('limit') || 40) || 40))
    return c.json({
      events: eventService.getRecentEvents(computerId, limit),
      lease: await leaseService.getLeaseState({ computerId }),
    })
  })

  app.get('/api/computers/:id/audit', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const parsed = auditQuerySchema.safeParse({
      limit: c.req.query('limit') || undefined,
      cursor: c.req.query('cursor') || undefined,
    })
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '分页参数无效。' }, 400)
    }
    const computerId = c.req.param('id')?.trim() || ''
    const result = await service.listAudit(userId, computerId, parsed.data)
    if (!result.ok) {
      return respondWithResult(c, result)
    }
    return c.json(result.value)
  })
}
