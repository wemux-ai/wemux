// [INPUT]: Authenticated HTTP requests (Bearer token, optional x-wemux-runtime-agent header) + JSON bodies.
// [OUTPUT]: Prototype HTTP API for bases (/api/bases/*) and sheet snapshots (/api/sheets/:fileId/snapshot).
// [POS]: Thin HTTP adapter for T-87 phase 0 verification; mounts in spikes/t87-phase0/proto-server.ts (and can be wired into http.ts).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Hono } from 'hono'
import { z } from 'zod'
import { BaseServiceError, addBaseField, createBase, createBaseRecord, createBaseView, decideBaseConfirmation, deleteBaseRecord, describeBase, listBaseAuditEvents, listBases, queryBaseRecords, replaceBaseRecord, updateBaseRecord, type BaseActorContext } from '../services/base-service'
import { loadSheetSnapshot, saveSheetSnapshot } from '../services/sheet-service'
import { parseTokenUserIdAsync } from '../repositories/auth'

const workspaceScopeSchema = z.object({
  workspaceId: z.string().min(1).nullable().optional(),
})
const scopeInput = (value: unknown): { workspaceId: string | null } => {
  const parsed = workspaceScopeSchema.parse(value ?? {})
  return { workspaceId: parsed.workspaceId ?? null }
}

const jsonHandler = (fn: (c: any) => Promise<Response>) => async (c: any) => {
  try {
    return await fn(c)
  } catch (error) {
    if (error instanceof BaseServiceError) {
      return c.json({ ok: false, code: error.code, message: error.message }, error.status)
    }
    if (error instanceof z.ZodError) {
      return c.json({ ok: false, code: 'INVALID_REQUEST', message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') }, 400)
    }
    const status = typeof (error as { status?: unknown })?.status === 'number' ? (error as { status: number }).status : 500
    return c.json({ ok: false, code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) }, status as 500)
  }
}

const actorFromRequest = async (c: any, scope: { workspaceId: string | null }): Promise<BaseActorContext> => {
  const token = c.req.header('Authorization')?.replace(/^Bearer\s+/, '')?.trim() || c.req.query('access_token') || ''
  const userId = token ? await parseTokenUserIdAsync(token) : null
  if (!userId) throw new BaseServiceError('UNAUTHORIZED', 'Login required', 401)
  const agentId = c.req.header('x-wemux-runtime-agent')?.trim() || undefined
  return { userId, agentId, scopeWorkspaceId: scope.workspaceId }
}

export const registerBaseRoutes = (app: Hono) => {
  app.get('/api/bases', jsonHandler(async (c) => {
    const scope = scopeInput({ workspaceId: c.req.query('workspaceId') || null })
    const actor = await actorFromRequest(c, scope)
    return c.json({ ok: true, bases: await listBases(actor) })
  }))

  app.post('/api/bases', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      title: z.string().min(1),
      fields: z.array(z.object({
        key: z.string().min(1),
        name: z.string().min(1),
        type: z.enum(['text', 'number', 'select', 'multi_select', 'date', 'user', 'duration', 'checkbox', 'url']),
        options: z.array(z.object({ label: z.string(), value: z.string(), color: z.string().optional() })).optional(),
        required: z.boolean().optional(),
      })).optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, ...(await createBase(actor, { title: body.title, fields: body.fields })) })
  }))

  app.get('/api/bases/:baseId', jsonHandler(async (c) => {
    const scope = scopeInput({ workspaceId: c.req.query('workspaceId') || null })
    const actor = await actorFromRequest(c, scope)
    return c.json({ ok: true, ...(await describeBase(actor, c.req.param('baseId'))) })
  }))

  app.post('/api/bases/:baseId/fields', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      key: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(['text', 'number', 'select', 'multi_select', 'date', 'user', 'duration', 'checkbox', 'url']),
      options: z.array(z.object({ label: z.string(), value: z.string(), color: z.string().optional() })).optional(),
      required: z.boolean().optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    const { scope: _scope, ...field } = body
    return c.json({ ok: true, field: await addBaseField(actor, c.req.param('baseId'), field) })
  }))

  app.post('/api/bases/:baseId/views', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      name: z.string().min(1),
      config: z.record(z.string(), z.unknown()).optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, view: await createBaseView(actor, c.req.param('baseId'), { name: body.name, config: body.config as any }) })
  }))

  app.post('/api/bases/:baseId/records/query', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      viewId: z.string().optional(),
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(100).optional(),
      filter: z.record(z.string(), z.unknown()).optional(),
      sort: z.array(z.record(z.string(), z.unknown())).optional(),
    }).parse(await c.req.json().catch(() => ({})))
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, ...(await queryBaseRecords(actor, c.req.param('baseId'), {
      viewId: body.viewId,
      page: body.page,
      pageSize: body.pageSize,
      filter: body.filter as any,
      sort: body.sort as any,
    })) })
  }))

  app.post('/api/bases/:baseId/records', jsonHandler(async (c) => {
    const body = z.object({ scope: workspaceScopeSchema.optional(), values: z.record(z.string(), z.unknown()) }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, record: await createBaseRecord(actor, c.req.param('baseId'), body.values) })
  }))

  app.patch('/api/bases/:baseId/records/:recordId', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      patch: z.record(z.string(), z.unknown()),
      expectedVersion: z.number().int().min(1).optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, record: await updateBaseRecord(actor, c.req.param('baseId'), c.req.param('recordId'), body.patch, { expectedVersion: body.expectedVersion }) })
  }))

  app.put('/api/bases/:baseId/records/:recordId', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      values: z.record(z.string(), z.unknown()),
      expectedVersion: z.number().int().min(1).optional(),
      confirmationId: z.string().optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, result: await replaceBaseRecord(actor, c.req.param('baseId'), c.req.param('recordId'), body.values, { expectedVersion: body.expectedVersion, confirmationId: body.confirmationId }) })
  }))

  app.post('/api/bases/:baseId/records/:recordId/delete', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      confirmationId: z.string().optional(),
    }).parse(await c.req.json().catch(() => ({})))
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, result: await deleteBaseRecord(actor, c.req.param('baseId'), c.req.param('recordId'), { confirmationId: body.confirmationId }) })
  }))

  app.post('/api/bases/:baseId/confirmations/:confirmationId/decide', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      decision: z.enum(['approve', 'reject']),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, confirmation: await decideBaseConfirmation(actor, c.req.param('confirmationId'), body.decision) })
  }))

  app.get('/api/bases/:baseId/audit', jsonHandler(async (c) => {
    const scope = scopeInput({ workspaceId: c.req.query('workspaceId') || null })
    const actor = await actorFromRequest(c, scope)
    const limit = Number(c.req.query('limit') || 100)
    return c.json({ ok: true, events: await listBaseAuditEvents(actor, c.req.param('baseId'), Number.isFinite(limit) ? limit : 100) })
  }))

  app.get('/api/sheets/:fileId/snapshot', jsonHandler(async (c) => {
    const scope = scopeInput({ workspaceId: c.req.query('workspaceId') || null })
    const actor = await actorFromRequest(c, scope)
    return c.json({ ok: true, snapshot: await loadSheetSnapshot(actor, c.req.param('fileId')) })
  }))

  app.put('/api/sheets/:fileId/snapshot', jsonHandler(async (c) => {
    const body = z.object({
      scope: workspaceScopeSchema.optional(),
      snapshot: z.record(z.string(), z.unknown()),
      expectedVersion: z.number().int().min(1).optional(),
    }).parse(await c.req.json())
    const actor = await actorFromRequest(c, scopeInput(body.scope))
    return c.json({ ok: true, snapshot: await saveSheetSnapshot(actor, c.req.param('fileId'), body.snapshot, { expectedVersion: body.expectedVersion }) })
  }))
}
