// [INPUT]: Authenticated HTTP requests scoped to a collaboration workspace or personal Drive.
// [OUTPUT]: /api/collab/workspaces/:workspaceId/drive/bases/* and /api/my/drive/bases/* plus /api/base-confirmations/:id/decide.
// [POS]: Human-only HTTP adapter for the T-87 base MVP. Phase-0 proto routes stay in base-routes.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { BASE_FIELD_TYPES } from '@shared/types'
import { isWorkspaceMember } from '../repositories/workspace'
import {
  addBaseField,
  BaseServiceError,
  createBase,
  createBaseRecord,
  createBaseView,
  deleteBase,
  deleteBaseField,
  deleteBaseRecord,
  decideBaseConfirmation,
  exportBaseCsv,
  importBaseCsvBase64,
  isBaseConfirmationResult,
  listBaseAuditEvents,
  listBaseConfirmations,
  listBases,
  listPendingBaseConfirmations,
  moveBase,
  queryBaseRecords,
  readBaseByDriveFile,
  renameBase,
  replaceBaseRecord,
  requireBaseByDriveFile,
  updateBaseField,
  updateBaseRecord,
} from '../services/base-service'
import { getUserIdFromHeader, getUserIdFromHeaderAsync, jsonError } from './shared'

const handle = (fn: (c: Context) => Promise<Response>) => async (c: Context) => {
  try {
    return await fn(c)
  } catch (error) {
    if (error instanceof BaseServiceError) {
      return c.json({ ok: false, code: error.code, message: error.message }, error.status as 400)
    }
    if (error instanceof z.ZodError) {
      return c.json({ ok: false, code: 'INVALID_REQUEST', message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') }, 400)
    }
    console.error('[bases] unexpected error', error)
    return c.json({ ok: false, code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

const requireUserId = async (c: Context): Promise<string | null> => {
  const fromContext = getUserIdFromHeader(c)
  if (fromContext) return fromContext
  return getUserIdFromHeaderAsync(c)
}

const fieldSchema = z.object({
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  type: z.enum(BASE_FIELD_TYPES as [string, ...string[]]),
  options: z.array(z.object({
    label: z.string(),
    value: z.string(),
    color: z.string().optional(),
  })).optional(),
  required: z.boolean().optional(),
})

const filterSchema = z.object({
  conjunction: z.enum(['and', 'or']).default('and'),
  conditions: z.array(z.object({
    fieldKey: z.string().min(1),
    operator: z.enum(['eq', 'neq', 'contains', 'gt', 'lt', 'is_empty', 'is_not_empty']),
    value: z.unknown().optional(),
  })),
})

const sortSchema = z.array(z.object({
  fieldKey: z.string().min(1),
  direction: z.enum(['asc', 'desc']),
}))

const valuesSchema = z.record(z.string(), z.unknown())
const parseJson = async (c: Context) => c.req.json().catch(() => ({}))
const fileIdOf = (c: Context): string => String(c.req.param('fileId') ?? '')

const registerScopeRoutes = (
  app: Hono,
  requireAuth: MiddlewareHandler,
  basePath: string,
  resolveScope: (c: Context, userId: string) => Promise<{ workspaceId: string | null } | Response>,
) => {
  const withActor = async (c: Context) => {
    const userId = await requireUserId(c)
    if (!userId) return { error: jsonError(c, '未登录', 401) }
    const scope = await resolveScope(c, userId)
    if (scope instanceof Response) return { error: scope }
    return { userId, scopeWorkspaceId: scope.workspaceId }
  }

  app.get(basePath, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const bases = await listBases({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId })
    return c.json({ ok: true, bases })
  }))

  app.get(`${basePath}/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmations = await listPendingBaseConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId })
    return c.json({ ok: true, confirmations })
  }))

  app.post(basePath, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      title: z.string().min(1).max(200),
      parentId: z.string().min(1).nullable().optional(),
      fields: z.array(fieldSchema).max(50).optional(),
    }).parse(await parseJson(c))
    const created = await createBase(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      { title: body.title, parentId: body.parentId ?? null, fields: body.fields as Parameters<typeof createBase>[1]['fields'] },
    )
    return c.json({ ok: true, ...created }, 201)
  }))

  app.get(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const detail = await readBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, ...detail })
  }))

  app.post(`${basePath}/:fileId/fields`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = fieldSchema.parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'field.create')
    const field = await addBaseField({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body as Parameters<typeof addBaseField>[2])
    return c.json({ ok: true, field }, 201)
  }))

  app.patch(`${basePath}/:fileId/fields/:fieldKey`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      name: z.string().min(1).max(200).optional(),
      required: z.boolean().optional(),
    }).refine((value) => value.name !== undefined || value.required !== undefined, {
      message: 'name or required is required',
    }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'field.update')
    const field = await updateBaseField(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      String(c.req.param('fieldKey') ?? ''),
      body,
    )
    return c.json({ ok: true, field })
  }))

  app.delete(`${basePath}/:fileId/fields/:fieldKey`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'field.delete')
    const deleted = await deleteBaseField(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      String(c.req.param('fieldKey') ?? ''),
    )
    return c.json({ ok: true, ...deleted })
  }))

  app.post(`${basePath}/:fileId/views`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      name: z.string().min(1).max(200),
      config: z.object({
        filter: filterSchema.optional(),
        sort: sortSchema.optional(),
        hiddenFieldKeys: z.array(z.string()).optional(),
      }).optional(),
    }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'view.create')
    const view = await createBaseView({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body)
    return c.json({ ok: true, view }, 201)
  }))

  app.post(`${basePath}/:fileId/records/query`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(100).optional(),
      viewId: z.string().min(1).optional(),
      filter: filterSchema.optional(),
      sort: sortSchema.optional(),
    }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'read', 'record.query')
    const result = await queryBaseRecords({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body)
    return c.json({ ok: true, ...result })
  }))

  app.post(`${basePath}/:fileId/records`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ values: valuesSchema }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'record.create')
    const record = await createBaseRecord({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body.values)
    return c.json({ ok: true, record }, 201)
  }))

  app.patch(`${basePath}/:fileId/records/:recordId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      patch: valuesSchema,
      expectedVersion: z.number().int().min(1).optional(),
    }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'record.update')
    const record = await updateBaseRecord(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      String(c.req.param('recordId') ?? ''),
      body.patch,
      { expectedVersion: body.expectedVersion },
    )
    return c.json({ ok: true, record })
  }))

  app.put(`${basePath}/:fileId/records/:recordId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({
      values: valuesSchema,
      expectedVersion: z.number().int().min(1).optional(),
      confirmationId: z.string().min(1).optional(),
    }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'record.replace')
    const result = await replaceBaseRecord(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      String(c.req.param('recordId') ?? ''),
      body.values,
      { expectedVersion: body.expectedVersion, confirmationId: body.confirmationId },
    )
    if (isBaseConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, record: result })
  }))

  app.post(`${basePath}/:fileId/records/:recordId/delete`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ confirmationId: z.string().min(1).optional() }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'record.delete')
    const result = await deleteBaseRecord(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      String(c.req.param('recordId') ?? ''),
      { confirmationId: body.confirmationId },
    )
    if (isBaseConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, ...result })
  }))

  app.post(`${basePath}/:fileId/import`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ contentBase64: z.string().min(1).max(2_000_000) }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'base.import')
    const imported = await importBaseCsvBase64({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body.contentBase64)
    return c.json({ ok: true, created: imported.created })
  }))

  app.get(`${basePath}/:fileId/export`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'read', 'base.export')
    const exported = await exportBaseCsv({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id)
    return new Response(exported.csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
      },
    })
  }))

  app.put(`${basePath}/:fileId/rename`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ name: z.string().min(1).max(200) }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'base.rename')
    const file = await renameBase({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body.name)
    return c.json({ ok: true, file })
  }))

  app.put(`${basePath}/:fileId/move`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ parentId: z.string().min(1).nullable() }).parse(await parseJson(c))
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'base.move')
    const file = await moveBase({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id, body.parentId)
    return c.json({ ok: true, file })
  }))

  app.get(`${basePath}/:fileId/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'base.confirmations_list')
    const confirmations = await listBaseConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, base.id)
    return c.json({ ok: true, confirmations })
  }))

  app.get(`${basePath}/:fileId/audit`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const limit = Number(c.req.query('limit') || 100)
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'audit.list')
    const events = await listBaseAuditEvents(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      Number.isFinite(limit) ? limit : 100,
    )
    return c.json({ ok: true, events })
  }))

  app.delete(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmationId = c.req.query('confirmationId') || undefined
    const base = await requireBaseByDriveFile({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), 'edit', 'base.delete')
    const result = await deleteBase(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      base.id,
      { confirmationId },
    )
    if (isBaseConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, ...result })
  }))
}

export const registerBaseMvpRoutes = (app: Hono, requireAuth: MiddlewareHandler) => {
  registerScopeRoutes(
    app,
    requireAuth,
    '/api/collab/workspaces/:workspaceId/drive/bases',
    async (c, userId) => {
      const workspaceId = c.req.param('workspaceId')
      if (!workspaceId || !(await isWorkspaceMember(workspaceId, userId))) {
        return jsonError(c, '无权访问该工作空间。', 403)
      }
      return { workspaceId }
    },
  )

  registerScopeRoutes(
    app,
    requireAuth,
    '/api/my/drive/bases',
    async () => ({ workspaceId: null }),
  )

  app.post('/api/base-confirmations/:confirmationId/decide', requireAuth, handle(async (c) => {
    const userId = await requireUserId(c)
    if (!userId) return jsonError(c, '未登录', 401)
    const body = z.object({ decision: z.enum(['approve', 'reject']) }).parse(await parseJson(c))
    const confirmation = await decideBaseConfirmation(
      { userId, scopeWorkspaceId: null },
      String(c.req.param('confirmationId') ?? ''),
      body.decision,
    )
    return c.json({ ok: true, confirmation })
  }))
}
