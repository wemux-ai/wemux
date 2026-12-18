// [INPUT]: Authenticated owner HTTP requests for Computers and an optional registry service for tests.
// [OUTPUT]: /api/computers/* owner APIs: enrollment, list/detail, approve/reject/revoke, policy, audit, and gated desktop entry.
// [POS]: HTTP protocol layer for the Computer registry and approval loop (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { computerRegistryService, type ComputerRegistryService, type ComputerServiceResult } from '../services/computer-registry-service'
import { computerDesktopSessionService, type ComputerDesktopSessionService } from '../services/computer-desktop-session-service'
import { toPreviewTunnelWsUrl } from '../services/preview-hostname'
import { getUserIdFromHeader } from './shared'

const enrollmentSchema = z.object({
  platform: z.string().trim().max(64).optional(),
  preferredName: z.string().trim().max(120).optional(),
})

const approveSchema = z.object({
  approvalCode: z.string().trim().min(1).max(64),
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
) => {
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
