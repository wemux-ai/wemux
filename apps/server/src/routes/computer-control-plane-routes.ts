// [INPUT]: Unauthenticated enrollment exchange plus executor-token device control-plane requests.
// [OUTPUT]: /api/control-plane/executors/enroll, /approval-code/rotate, and /host/unpair routes.
// [POS]: Worker/device control-plane HTTP protocol for Computer enrollment and approval code rotation (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { ExecutorDescriptor } from '@shared/types'
import { executorRegistry } from '../control-plane/executor-registry'
import { computerRegistryService, type ComputerRegistryService } from '../services/computer-registry-service'

const permissionStateSchema = z.enum(['granted', 'denied', 'unknown', 'not_applicable'])
const hostCapabilitiesSchema = z.object({
  protocolVersion: z.string().trim().min(1).max(64),
  os: z.object({
    family: z.string().trim().min(1).max(64),
    version: z.string().trim().max(128),
    arch: z.string().trim().max(64),
  }),
  screen: z.object({
    available: z.boolean(),
    permission: permissionStateSchema,
    displays: z.array(z.object({
      id: z.string().trim().min(1).max(128),
      width: z.number().int().positive().max(16384),
      height: z.number().int().positive().max(16384),
      scale: z.number().positive().max(16),
      primary: z.boolean(),
    })).max(16),
    encoders: z.array(z.enum(['h264', 'jpeg'])).max(4),
    maxFps: z.number().positive().max(240),
  }),
  input: z.object({
    available: z.boolean(),
    permission: permissionStateSchema,
    methods: z.array(z.enum(['pointer', 'keyboard', 'text'])).max(8),
    secureDesktopUnsupported: z.boolean().optional(),
  }),
  hostVersion: z.string().trim().min(1).max(128),
})

const enrollSchema = z.object({
  enrollmentCode: z.string().trim().min(1).max(256),
  machineId: z.string().trim().min(1).max(256),
  machineName: z.string().trim().min(1).max(256),
  name: z.string().trim().min(1).max(120),
  workspaceRoot: z.string().trim().min(1).max(2048),
  maxConcurrency: z.number().int().positive().max(64).optional(),
  capabilities: z.array(z.string().trim().min(1)).max(64).optional(),
  labels: z.array(z.string().trim().max(128)).max(64).optional(),
  platform: z.string().trim().max(64).optional(),
  version: z.string().trim().max(128).optional(),
  hostCapabilities: hostCapabilitiesSchema.optional(),
})

const getClientContext = (c: Parameters<MiddlewareHandler>[0]) => {
  const forwardedFor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
  const ip = forwardedFor || c.req.header('cf-connecting-ip')?.trim() || c.req.header('x-real-ip')?.trim() || 'unknown'
  return {
    ip,
    clientKey: ip,
    userAgent: c.req.header('user-agent')?.trim() || undefined,
  }
}

export interface ComputerControlPlaneRouteOptions {
  service?: ComputerRegistryService
  authenticateExecutor?: (token: string) => ExecutorDescriptor | null
}

export const registerComputerControlPlaneRoutes = (
  app: Hono,
  options: ComputerControlPlaneRouteOptions = {},
) => {
  const service = options.service ?? computerRegistryService
  const authenticateExecutor = options.authenticateExecutor
    ?? ((token: string) => executorRegistry.authenticateExecutorToken(token))

  const resolveExecutorToken = (c: Parameters<MiddlewareHandler>[0]) => {
    const header = c.req.header('Authorization')
    const bearer = header?.startsWith('Bearer ') ? header.slice(7).trim() : ''
    return bearer || c.req.header('x-executor-token')?.trim() || ''
  }

  app.post('/api/control-plane/executors/enroll', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsed = enrollSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ code: 'invalid_request', message: '注册请求参数无效。' }, 400)
    }
    const result = await service.exchangeEnrollmentCode(parsed.data, getClientContext(c))
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status as 400)
    }
    return c.json(result.value)
  })

  app.post('/api/control-plane/executors/approval-code/rotate', async (c) => {
    const token = resolveExecutorToken(c)
    if (!token) {
      return c.json({ code: 'unauthorized', message: '缺少 executor token。' }, 401)
    }
    const executor = authenticateExecutor(token)
    if (!executor) {
      return c.json({ code: 'unauthorized', message: 'executor token 无效。' }, 401)
    }
    const result = await service.rotateApprovalCode(executor.executorId)
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status as 400)
    }
    return c.json(result.value)
  })

  app.post('/api/control-plane/executors/host/unpair', async (c) => {
    const token = resolveExecutorToken(c)
    if (!token) {
      return c.json({ code: 'unauthorized', message: '缺少 executor token。' }, 401)
    }
    const executor = authenticateExecutor(token)
    if (!executor) {
      return c.json({ code: 'unauthorized', message: 'executor token 无效。' }, 401)
    }
    const result = await service.unpairByExecutorToken(executor.executorId, getClientContext(c))
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status as 400)
    }
    return c.json(result.value)
  })
}
