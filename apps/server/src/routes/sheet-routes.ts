// [INPUT]: Authenticated HTTP requests scoped to a collaboration workspace or personal Drive.
// [OUTPUT]: /api/collab/workspaces/:workspaceId/drive/sheets/* and /api/my/drive/sheets/* plus /api/sheet-confirmations/:id/decide.
// [POS]: HTTP adapter for the T-87 sheet MVP; thin layer over services/sheet-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { BaseServiceError } from '../services/base-service'
import {
  createSheet,
  decideSheetConfirmation,
  deleteSheet,
  exportSheet,
  exportSheetVersion,
  importSheetForActor,
  isSheetConfirmationResult,
  listPendingSheetConfirmations,
  listSheetAuditEvents,
  listSheetConfirmations,
  listSheetVersions,
  listSheets,
  moveSheet,
  readSheet,
  renameSheet,
  restoreSheetVersion,
  saveSheetForActor,
} from '../services/sheet-service'
import { isWorkspaceMember } from '../repositories/workspace'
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
    console.error('[sheets] unexpected error', error)
    return c.json({ ok: false, code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

const requireUserId = async (c: Context): Promise<string | null> => {
  const fromContext = getUserIdFromHeader(c)
  if (fromContext) return fromContext
  return getUserIdFromHeaderAsync(c)
}

const cellSchema = z.union([z.string().max(8000), z.number(), z.boolean(), z.null()])
const modelsSchema = z.array(z.object({
  name: z.string().min(1).max(100),
  rows: z.array(z.array(cellSchema).max(50)).max(5000),
})).max(20)

const createBodySchema = z.object({
  title: z.string().min(1).max(200),
  parentId: z.string().min(1).nullable().optional(),
  models: modelsSchema.optional(),
})

const snapshotBodySchema = z.object({
  snapshot: z.custom<Record<string, unknown>>((value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)),
  expectedVersion: z.number().int().positive().optional(),
  confirmationId: z.string().min(1).optional(),
})

const importBodySchema = z.object({
  format: z.enum(['csv', 'xlsx']),
  contentBase64: z.string().min(1).max(4_000_000),
  expectedVersion: z.number().int().positive().optional(),
  confirmationId: z.string().min(1).optional(),
})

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
    return c.json({ ok: true, sheets: await listSheets({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }) })
  }))

  app.get(`${basePath}/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmations = await listPendingSheetConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId })
    return c.json({ ok: true, confirmations })
  }))

  app.post(basePath, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = createBodySchema.parse(await parseJson(c))
    const created = await createSheet(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      { title: body.title, parentId: body.parentId ?? null, models: body.models },
    )
    return c.json({ ok: true, ...created }, 201)
  }))

  app.get(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const sheet = await readSheet({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, ...sheet })
  }))

  app.put(`${basePath}/:fileId/snapshot`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = snapshotBodySchema.parse(await parseJson(c))
    const result = await saveSheetForActor(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      body.snapshot,
      { expectedVersion: body.expectedVersion, confirmationId: body.confirmationId },
    )
    if (isSheetConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, snapshot: result })
  }))

  app.post(`${basePath}/:fileId/import`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = importBodySchema.parse(await parseJson(c))
    const result = await importSheetForActor(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      body,
    )
    if (isSheetConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, snapshot: result })
  }))

  app.get(`${basePath}/:fileId/export`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const format = c.req.query('format') === 'xlsx' ? 'xlsx' : 'csv'
    const versionRaw = c.req.query('version')
    let exported: Awaited<ReturnType<typeof exportSheet>>
    if (versionRaw !== undefined && versionRaw !== '') {
      const version = Number(versionRaw)
      if (!Number.isInteger(version) || version <= 0) {
        throw new BaseServiceError('INVALID_VERSION', 'version must be a positive integer', 400)
      }
      exported = await exportSheetVersion({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), version, format)
    } else {
      exported = await exportSheet({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), format)
    }
    const type = format === 'xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv; charset=utf-8'
    const body = new ArrayBuffer(exported.bytes.byteLength)
    new Uint8Array(body).set(exported.bytes)
    return new Response(new Blob([body]), {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
      },
    })
  }))

  app.put(`${basePath}/:fileId/rename`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ name: z.string().min(1).max(200) }).parse(await parseJson(c))
    const file = await renameSheet({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), body.name)
    return c.json({ ok: true, file })
  }))

  app.put(`${basePath}/:fileId/move`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ parentId: z.string().min(1).nullable() }).parse(await parseJson(c))
    const file = await moveSheet({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), body.parentId)
    return c.json({ ok: true, file })
  }))

  app.get(`${basePath}/:fileId/versions`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const versions = await listSheetVersions({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, versions })
  }))

  app.post(`${basePath}/:fileId/versions/:version/restore`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const version = Number(c.req.param('version'))
    if (!Number.isInteger(version) || version < 1) return jsonError(c, '无效的版本号。', 400)
    const body = z.object({ confirmationId: z.string().min(1).optional() }).parse(await parseJson(c))
    const result = await restoreSheetVersion(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      version,
      { confirmationId: body.confirmationId },
    )
    if (isSheetConfirmationResult(result)) return c.json({ ok: true, ...result })
    return c.json({ ok: true, snapshot: result, restoredFrom: version })
  }))

  app.get(`${basePath}/:fileId/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmations = await listSheetConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, confirmations })
  }))

  app.get(`${basePath}/:fileId/audit`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const limit = Number(c.req.query('limit') || 100)
    const events = await listSheetAuditEvents(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      Number.isFinite(limit) ? limit : 100,
    )
    return c.json({ ok: true, events })
  }))

  app.delete(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmationId = c.req.query('confirmationId') || undefined
    const result = await deleteSheet(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      { confirmationId },
    )
    if (result.status !== 'deleted') return c.json({ ok: true, ...result })
    return c.json({ ok: true, ...result })
  }))
}

export const registerSheetRoutes = (app: Hono, requireAuth: MiddlewareHandler) => {
  registerScopeRoutes(
    app,
    requireAuth,
    '/api/collab/workspaces/:workspaceId/drive/sheets',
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
    '/api/my/drive/sheets',
    async () => ({ workspaceId: null }),
  )

  app.post('/api/sheet-confirmations/:confirmationId/decide', requireAuth, handle(async (c) => {
    const userId = await requireUserId(c)
    if (!userId) return jsonError(c, '未登录', 401)
    const body = z.object({ decision: z.enum(['approve', 'reject']) }).parse(await parseJson(c))
    const confirmation = await decideSheetConfirmation(
      { userId, scopeWorkspaceId: null },
      String(c.req.param('confirmationId') ?? ''),
      body.decision,
    )
    return c.json({ ok: true, confirmation })
  }))
}
