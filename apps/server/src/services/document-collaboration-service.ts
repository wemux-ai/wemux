// [INPUT]: 已鉴权用户、Drive 文件 id、评论正文、文档审批请求与审批决定
// [OUTPUT]: 文档评论/审批的鉴权、写入与视图装配；审计事件记录
// [POS]: 文档协作服务层；复用 Drive 权限模型（个人 owner/显式协作者、团队 workspace 成员）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type {
  DocumentApprovalRecord,
  DocumentApprovalStatus,
  DocumentApprovalView,
  DocumentCommentRecord,
  DriveFileRecord,
  DrivePermissionRole,
} from '@shared/types'
import { recordAuditEvent } from '../control-plane/governance-service'
import { getUserById } from '../repositories/auth'
import {
  getDriveFileById,
  hasRoleLevel,
  resolveEffectiveRole,
  setDrivePermission,
} from '../repositories/drive-store'
import { isWorkspaceMember } from '../repositories/workspace'
import {
  createDocumentApproval as insertDocumentApproval,
  createDocumentComment as insertDocumentComment,
  getDocumentApprovalById,
  listDocumentApprovalsByFile,
  listDocumentApprovalsForUser,
  listDocumentComments as queryDocumentComments,
  updateDocumentApprovalDecision,
} from '../storage/postgres/document-collaboration-store'

type ServiceFailure = {
  ok: false
  status: 400 | 403 | 404 | 409
  message: string
}

type DocumentAccess =
  | { ok: true; target: DriveFileRecord; role: DrivePermissionRole }
  | ServiceFailure

const resolveDocumentAccess = async (fileId: string, userId: string): Promise<DocumentAccess> => {
  const target = await getDriveFileById(fileId)
  if (!target || target.deletedAt) {
    return { ok: false, status: 404, message: '文件不存在。' }
  }
  if (target.fileType !== 'file') {
    return { ok: false, status: 400, message: '仅文件支持评论与审批。' }
  }
  if (target.workspaceId && !(await isWorkspaceMember(target.workspaceId, userId))) {
    return { ok: false, status: 403, message: '无权访问该文件。' }
  }
  const { role } = await resolveEffectiveRole(fileId, userId)
  if (!role || !hasRoleLevel(role, 'read')) {
    return { ok: false, status: 403, message: '无权访问该文件。' }
  }
  return { ok: true, target, role }
}

const buildApprovalView = async (record: DocumentApprovalRecord): Promise<DocumentApprovalView> => {
  const file = await getDriveFileById(record.fileId).catch(() => null)
  return {
    ...record,
    file: file && !file.deletedAt ? file : null,
  }
}

export const listDocumentComments = async (fileId: string, userId: string): Promise<
  { ok: true; comments: DocumentCommentRecord[] } | ServiceFailure
> => {
  const access = await resolveDocumentAccess(fileId, userId)
  if (!access.ok) return access
  const comments = await queryDocumentComments(fileId)
  return { ok: true, comments }
}

export const addDocumentComment = async (params: {
  fileId: string
  userId: string
  content: string
}): Promise<{ ok: true; comment: DocumentCommentRecord } | ServiceFailure> => {
  const content = params.content.trim()
  if (!content) {
    return { ok: false, status: 400, message: '评论内容不能为空。' }
  }
  const access = await resolveDocumentAccess(params.fileId, params.userId)
  if (!access.ok) return access
  const user = getUserById(params.userId)
  const comment: DocumentCommentRecord = {
    id: crypto.randomUUID(),
    fileId: access.target.id,
    workspaceId: access.target.workspaceId,
    authorId: params.userId,
    authorName: user?.name?.trim() || user?.username?.trim() || '用户',
    ...(user?.avatarUrl?.trim() ? { authorAvatarUrl: user.avatarUrl.trim() } : {}),
    content,
    createdAt: new Date().toISOString(),
  }
  await insertDocumentComment(comment)
  return { ok: true, comment }
}

export const listDocumentApprovalsForFile = async (fileId: string, userId: string): Promise<
  { ok: true; approvals: DocumentApprovalView[] } | ServiceFailure
> => {
  const access = await resolveDocumentAccess(fileId, userId)
  if (!access.ok) return access
  const records = await listDocumentApprovalsByFile(access.target.id)
  const approvals = await Promise.all(records.map(async (record) => ({
    ...record,
    file: access.target,
  })))
  return { ok: true, approvals }
}

export const listMyDocumentApprovals = async (userId: string): Promise<{ approvals: DocumentApprovalView[] }> => {
  const records = await listDocumentApprovalsForUser(userId)
  const approvals = await Promise.all(records.map(buildApprovalView))
  return { approvals }
}

export const createDocumentApproval = async (params: {
  fileId: string
  userId: string
  approverId: string
  title?: string
  note?: string
}): Promise<{ ok: true; approval: DocumentApprovalView } | ServiceFailure> => {
  const approverId = params.approverId.trim()
  if (!approverId) {
    return { ok: false, status: 400, message: '请选择审批人。' }
  }
  if (approverId === params.userId) {
    return { ok: false, status: 400, message: '不能选择自己作为审批人。' }
  }
  const approver = getUserById(approverId)
  if (!approver) {
    return { ok: false, status: 404, message: '审批人不存在。' }
  }
  const access = await resolveDocumentAccess(params.fileId, params.userId)
  if (!access.ok) return access
  const target = access.target
  const requiredRole: DrivePermissionRole = target.workspaceId ? 'edit' : 'manage'
  if (!hasRoleLevel(access.role, requiredRole)) {
    return { ok: false, status: 403, message: '当前没有提交审批的权限。' }
  }

  if (target.workspaceId) {
    if (!(await isWorkspaceMember(target.workspaceId, approverId))) {
      return { ok: false, status: 400, message: '审批人必须是该协作空间的成员。' }
    }
  } else {
    // 个人文档：为审批人授予只读权限，确保其能查看文档并参与评论/审批（不降级已有更高权限）。
    const approverAccess = await resolveEffectiveRole(target.id, approverId)
    if (!approverAccess.role || !hasRoleLevel(approverAccess.role, 'read')) {
      await setDrivePermission({
        fileId: target.id,
        principalType: 'user',
        principalId: approverId,
        role: 'read',
        createdBy: params.userId,
      })
    }
  }

  const requester = getUserById(params.userId)
  const requestedByName = requester?.name?.trim() || requester?.username?.trim() || '用户'
  const now = new Date().toISOString()
  const record: DocumentApprovalRecord = {
    id: crypto.randomUUID(),
    fileId: target.id,
    workspaceId: target.workspaceId,
    fileName: target.name,
    requestedBy: params.userId,
    requestedByName,
    approverId,
    approverName: approver.name?.trim() || approver.username?.trim() || undefined,
    title: params.title?.trim() || `审批文档《${target.name}》`,
    note: params.note?.trim() || undefined,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  }
  await insertDocumentApproval(record)
  recordAuditEvent({
    workspaceId: target.workspaceId ?? undefined,
    eventType: 'document.approval.requested',
    actorType: 'user',
    actorId: params.userId,
    payload: {
      approvalId: record.id,
      fileId: target.id,
      fileName: target.name,
      approverId,
      title: record.title,
    },
  })
  return { ok: true, approval: { ...record, file: target } }
}

export const respondDocumentApproval = async (params: {
  approvalId: string
  userId: string
  decision: 'approve' | 'reject'
  comment?: string
}): Promise<{ ok: true; approval: DocumentApprovalView } | ServiceFailure> => {
  const existing = await getDocumentApprovalById(params.approvalId)
  if (!existing) {
    return { ok: false, status: 404, message: '审批请求不存在。' }
  }
  if (existing.approverId !== params.userId) {
    return { ok: false, status: 403, message: '只有指定审批人可以处理该审批。' }
  }
  if (existing.status !== 'pending') {
    return { ok: false, status: 409, message: '该审批已处理。' }
  }
  const user = getUserById(params.userId)
  const decidedByName = user?.name?.trim() || user?.username?.trim() || undefined
  const status: Extract<DocumentApprovalStatus, 'approved' | 'rejected'> =
    params.decision === 'approve' ? 'approved' : 'rejected'
  const updated = await updateDocumentApprovalDecision({
    approvalId: existing.id,
    status,
    decisionComment: params.comment?.trim() || undefined,
    decidedBy: params.userId,
    decidedByName,
    decidedAt: new Date().toISOString(),
  })
  if (!updated) {
    return { ok: false, status: 409, message: '该审批已处理。' }
  }
  recordAuditEvent({
    workspaceId: updated.workspaceId ?? undefined,
    eventType: status === 'approved' ? 'document.approval.approved' : 'document.approval.rejected',
    actorType: 'user',
    actorId: params.userId,
    payload: {
      approvalId: updated.id,
      fileId: updated.fileId,
      fileName: updated.fileName,
      requestedBy: updated.requestedBy,
      decisionComment: updated.decisionComment,
    },
  })
  return { ok: true, approval: await buildApprovalView(updated) }
}
