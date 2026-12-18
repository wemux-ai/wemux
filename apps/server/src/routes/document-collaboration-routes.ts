// [INPUT]: 已鉴权 HTTP 请求：文档评论（列表/新增）、文档审批（列表/提交/响应）
// [OUTPUT]: /api/documents/:fileId/comments、/api/documents/:fileId/approvals、/api/document-approvals/*
// [POS]: server 控制面文档协作 HTTP 协议层；业务规则在 document-collaboration-service
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import {
  addDocumentComment,
  createDocumentApproval,
  listDocumentApprovalsForFile,
  listDocumentComments,
  listMyDocumentApprovals,
  respondDocumentApproval,
} from '../services/document-collaboration-service'
import { getUserIdFromHeader, jsonError } from './shared'

const commentSchema = z.object({
  content: z.string().trim().min(1).max(4000),
})

const approvalSchema = z.object({
  title: z.string().trim().max(200).optional(),
  note: z.string().trim().max(2000).optional(),
  approverId: z.string().trim().min(1),
})

const respondSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  comment: z.string().trim().max(2000).optional(),
})

const parseJson = async (request: Request) => {
  return await request.json().catch(() => ({}))
}

export const registerDocumentCollaborationRoutes = (app: Hono, requireAuth: MiddlewareHandler) => {
  app.get('/api/documents/:fileId/comments', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    const result = await listDocumentComments(c.req.param('fileId'), userId)
    if (!result.ok) return jsonError(c, result.message, result.status)
    return c.json({ comments: result.comments })
  })

  app.post('/api/documents/:fileId/comments', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    const parsed = commentSchema.safeParse(await parseJson(c.req.raw))
    if (!parsed.success) return jsonError(c, '评论内容不能为空或过长。', 400)
    const result = await addDocumentComment({
      fileId: c.req.param('fileId'),
      userId,
      content: parsed.data.content,
    })
    if (!result.ok) return jsonError(c, result.message, result.status)
    return c.json({ comment: result.comment }, 201)
  })

  app.get('/api/documents/:fileId/approvals', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    const result = await listDocumentApprovalsForFile(c.req.param('fileId'), userId)
    if (!result.ok) return jsonError(c, result.message, result.status)
    return c.json({ approvals: result.approvals })
  })

  app.post('/api/documents/:fileId/approvals', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    const parsed = approvalSchema.safeParse(await parseJson(c.req.raw))
    if (!parsed.success) return jsonError(c, '请选择审批人。', 400)
    const result = await createDocumentApproval({
      fileId: c.req.param('fileId'),
      userId,
      approverId: parsed.data.approverId,
      title: parsed.data.title,
      note: parsed.data.note,
    })
    if (!result.ok) return jsonError(c, result.message, result.status)
    return c.json({ approval: result.approval }, 201)
  })

  app.get('/api/document-approvals/mine', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    return c.json(await listMyDocumentApprovals(userId))
  })

  app.post('/api/document-approvals/:id/respond', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) return jsonError(c, '请先登录。', 401)
    const parsed = respondSchema.safeParse(await parseJson(c.req.raw))
    if (!parsed.success) return jsonError(c, '审批决定无效。', 400)
    const result = await respondDocumentApproval({
      approvalId: c.req.param('id'),
      userId,
      decision: parsed.data.decision,
      comment: parsed.data.comment,
    })
    if (!result.ok) return jsonError(c, result.message, result.status)
    return c.json({
      ok: true,
      approval: result.approval,
      message: parsed.data.decision === 'approve' ? '已同意该文档。' : '已拒绝该文档。',
    })
  })
}
