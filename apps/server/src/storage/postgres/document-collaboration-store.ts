// [INPUT]: Drive 文件评论与文档人工审批记录（DocumentCommentRecord / DocumentApprovalRecord）
// [OUTPUT]: document_comments / document_approvals 表的 CRUD 查询
// [POS]: Postgres 文档协作存储层；权限校验在 document-collaboration-service / 路由层完成
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { and, desc, eq, or } from 'drizzle-orm'
import type { DocumentApprovalRecord, DocumentApprovalStatus, DocumentCommentRecord } from '@shared/types'
import { getDrizzleDb } from './drizzle-db'
import { documentApprovals, documentComments } from './schema-core'

type DocumentCommentRow = typeof documentComments.$inferSelect
type DocumentApprovalRow = typeof documentApprovals.$inferSelect

const mapCommentRow = (row: DocumentCommentRow): DocumentCommentRecord => ({
  id: row.id,
  fileId: row.fileId,
  workspaceId: row.workspaceId ?? null,
  authorId: row.authorId,
  authorName: row.authorName,
  authorAvatarUrl: row.authorAvatarUrl ?? undefined,
  content: row.content,
  createdAt: row.createdAt,
})

const mapApprovalRow = (row: DocumentApprovalRow): DocumentApprovalRecord => ({
  id: row.id,
  fileId: row.fileId,
  workspaceId: row.workspaceId ?? null,
  fileName: row.fileName,
  requestedBy: row.requestedBy,
  requestedByName: row.requestedByName,
  approverId: row.approverId,
  approverName: row.approverName ?? undefined,
  title: row.title,
  note: row.note ?? undefined,
  status: row.status,
  decisionComment: row.decisionComment ?? undefined,
  decidedBy: row.decidedBy ?? undefined,
  decidedByName: row.decidedByName ?? undefined,
  decidedAt: row.decidedAt ?? undefined,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export const createDocumentComment = async (record: DocumentCommentRecord): Promise<DocumentCommentRecord> => {
  await getDrizzleDb().insert(documentComments).values({
    id: record.id,
    fileId: record.fileId,
    workspaceId: record.workspaceId,
    authorId: record.authorId,
    authorName: record.authorName,
    authorAvatarUrl: record.authorAvatarUrl ?? null,
    content: record.content,
    createdAt: record.createdAt,
  })
  return record
}

export const listDocumentComments = async (fileId: string): Promise<DocumentCommentRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(documentComments)
    .where(eq(documentComments.fileId, fileId))
    .orderBy(documentComments.createdAt)
  return rows.map(mapCommentRow)
}

export const createDocumentApproval = async (record: DocumentApprovalRecord): Promise<DocumentApprovalRecord> => {
  await getDrizzleDb().insert(documentApprovals).values({
    id: record.id,
    fileId: record.fileId,
    workspaceId: record.workspaceId,
    fileName: record.fileName,
    requestedBy: record.requestedBy,
    requestedByName: record.requestedByName,
    approverId: record.approverId,
    approverName: record.approverName ?? null,
    title: record.title,
    note: record.note ?? null,
    status: record.status,
    decisionComment: record.decisionComment ?? null,
    decidedBy: record.decidedBy ?? null,
    decidedByName: record.decidedByName ?? null,
    decidedAt: record.decidedAt ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  })
  return record
}

export const getDocumentApprovalById = async (approvalId: string): Promise<DocumentApprovalRecord | null> => {
  const rows = await getDrizzleDb()
    .select()
    .from(documentApprovals)
    .where(eq(documentApprovals.id, approvalId))
    .limit(1)
  return rows[0] ? mapApprovalRow(rows[0]) : null
}

export const listDocumentApprovalsByFile = async (fileId: string): Promise<DocumentApprovalRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(documentApprovals)
    .where(eq(documentApprovals.fileId, fileId))
    .orderBy(desc(documentApprovals.createdAt))
  return rows.map(mapApprovalRow)
}

export const listDocumentApprovalsForUser = async (userId: string, limit = 100): Promise<DocumentApprovalRecord[]> => {
  const rows = await getDrizzleDb()
    .select()
    .from(documentApprovals)
    .where(or(eq(documentApprovals.requestedBy, userId), eq(documentApprovals.approverId, userId)))
    .orderBy(desc(documentApprovals.createdAt))
    .limit(limit)
  return rows.map(mapApprovalRow)
}

export const updateDocumentApprovalDecision = async (params: {
  approvalId: string
  status: Extract<DocumentApprovalStatus, 'approved' | 'rejected'>
  decisionComment?: string
  decidedBy: string
  decidedByName?: string
  decidedAt: string
}): Promise<DocumentApprovalRecord | null> => {
  await getDrizzleDb()
    .update(documentApprovals)
    .set({
      status: params.status,
      decisionComment: params.decisionComment ?? null,
      decidedBy: params.decidedBy,
      decidedByName: params.decidedByName ?? null,
      decidedAt: params.decidedAt,
      updatedAt: params.decidedAt,
    })
    .where(and(
      eq(documentApprovals.id, params.approvalId),
      eq(documentApprovals.status, 'pending'),
    ))
  return getDocumentApprovalById(params.approvalId)
}
