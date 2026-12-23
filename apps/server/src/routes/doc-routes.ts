// [INPUT]: Authenticated HTTP requests (Bearer token) scoped to a collaboration workspace or personal Drive.
// [OUTPUT]: /api/collab/workspaces/:workspaceId/drive/docs/* and /api/my/drive/docs/* (create/list/read/export/versions/restore/audit/confirmations/delete) + /api/doc-confirmations/:id/decide.
// [POS]: HTTP adapter for T-87 Phase 1 docs MVP; thin layer over services/doc-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { BaseServiceError } from '../services/base-service'
import {
  createDoc,
  decideDocConfirmation,
  deleteDoc,
  exportDoc,
  listDocAuditEvents,
  listDocConfirmations,
  listDocVersions,
  listDocs,
  listPendingDocConfirmations,
  moveDoc,
  readDoc,
  renameDoc,
  restoreDocVersion,
  saveDocVersion,
} from '../services/doc-service'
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
    console.error('[docs] unexpected error', error)
    return c.json({ ok: false, code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}

const requireUserId = async (c: Context): Promise<string | null> => {
  const fromContext = getUserIdFromHeader(c)
  if (fromContext) return fromContext
  return getUserIdFromHeaderAsync(c)
}

const docBlockSchema = z.object({
  type: z.string(),
  text: z.string(),
  checked: z.boolean().optional(),
  url: z.string().max(2000).optional(),
  language: z.string().max(32).optional(),
  rows: z.array(z.array(z.string().max(2000)).max(12)).max(30).optional(),
})

const blocksBodySchema = z.object({
  title: z.string().min(1).max(200),
  blocks: z.array(docBlockSchema).optional(),
  parentId: z.string().min(1).nullable().optional(),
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
    return c.json({ ok: true, docs: await listDocs({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }) })
  }))

  app.get(`${basePath}/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmations = await listPendingDocConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId })
    return c.json({ ok: true, confirmations })
  }))

  app.post(basePath, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = blocksBodySchema.parse(await parseJson(c))
    const created = await createDoc(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      { title: body.title, blocks: body.blocks, parentId: body.parentId ?? null },
    )
    return c.json({ ok: true, ...created }, 201)
  }))

  app.get(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const doc = await readDoc({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, ...doc })
  }))

  app.put(`${basePath}/:fileId/rename`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ name: z.string().min(1).max(200) }).parse(await parseJson(c))
    const file = await renameDoc({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), body.name)
    return c.json({ ok: true, file })
  }))

  app.put(`${basePath}/:fileId/move`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const body = z.object({ parentId: z.string().min(1).nullable() }).parse(await parseJson(c))
    const file = await moveDoc({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), body.parentId)
    return c.json({ ok: true, file })
  }))

  app.delete(`${basePath}/:fileId`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const result = await deleteDoc({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    if (result.status !== 'deleted') {
      return c.json({ ok: false, code: 'CONFIRMATION_REQUIRED', message: '需要确认后才能删除。' }, 409)
    }
    return c.json({ ok: true, ...result })
  }))

  app.get(`${basePath}/:fileId/export`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const format = c.req.query('format') === 'txt' ? 'txt' : 'md'
    const versionRaw = c.req.query('version')
    const version = versionRaw !== undefined && versionRaw !== '' ? Number(versionRaw) : undefined
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
      return jsonError(c, '无效的版本号。', 400)
    }
    const exported = await exportDoc({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), format, version)
    return new Response(exported.content, {
      status: 200,
      headers: {
        'Content-Type': format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
      },
    })
  }))

  app.get(`${basePath}/:fileId/versions`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const versions = await listDocVersions({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, versions })
  }))

  app.post(`${basePath}/:fileId/versions`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const version = await saveDocVersion({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, version }, 201)
  }))

  app.post(`${basePath}/:fileId/versions/:version/restore`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const version = Number(c.req.param('version'))
    if (!Number.isInteger(version) || version < 1) return jsonError(c, '无效的版本号。', 400)
    const result = await restoreDocVersion({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c), version)
    return c.json({ ok: true, ...result })
  }))

  app.get(`${basePath}/:fileId/confirmations`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const confirmations = await listDocConfirmations({ userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId }, fileIdOf(c))
    return c.json({ ok: true, confirmations })
  }))

  app.get(`${basePath}/:fileId/audit`, requireAuth, handle(async (c) => {
    const resolved = await withActor(c)
    if ('error' in resolved) return resolved.error!
    const limit = Number(c.req.query('limit') || 100)
    const events = await listDocAuditEvents(
      { userId: resolved.userId, scopeWorkspaceId: resolved.scopeWorkspaceId },
      fileIdOf(c),
      Number.isFinite(limit) ? limit : 100,
    )
    return c.json({ ok: true, events })
  }))
}

export const registerDocRoutes = (app: Hono, requireAuth: MiddlewareHandler) => {
  registerScopeRoutes(
    app,
    requireAuth,
    '/api/collab/workspaces/:workspaceId/drive/docs',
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
    '/api/my/drive/docs',
    async (_c, _userId) => ({ workspaceId: null }),
  )

  app.post('/api/doc-confirmations/:confirmationId/decide', requireAuth, handle(async (c) => {
    const userId = await requireUserId(c)
    if (!userId) return jsonError(c, '未登录', 401)
    const body = z.object({ decision: z.enum(['approve', 'reject']) }).parse(await parseJson(c))
    const confirmation = await decideDocConfirmation(
      { userId, scopeWorkspaceId: null },
      String(c.req.param('confirmationId') ?? ''),
      body.decision,
    )
    return c.json({ ok: true, confirmation })
  }))
}
