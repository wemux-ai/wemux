// [INPUT]: Authenticated actor context (user, optional agent, current workspace scope) + doc ids/inputs.
// [OUTPUT]: Collaborative document lifecycle: create/list/read/append/replace blocks/rename/move/delete (agent confirmation)/versions/restore/export/audit/pending confirmations.
// [POS]: Business layer for T-87 Phase 1 docs MVP; shared by HTTP routes (routes/doc-routes.ts) and MCP doc.* tools.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHash } from 'node:crypto'
import type { DocBlockInput, DocConfirmationRecord, DocContent, DocPendingConfirmation, DocVersionRecord, DriveFileRecord, DrivePermissionRole } from '@shared/types'
import { BaseServiceError, type BaseActorContext, type BaseRequiredRole } from './base-service'
import {
  COLLAB_DOC_MIME_TYPE,
  appendCollabDocUpdate,
  applyDocBlocksMutation,
  createCollabDocFile,
  extractDocContentFromUpdate,
  getCollabDocVersionUpdate,
  listCollabDocVersions,
  loadCollabDocUpdate,
  restoreCollabDocVersion,
  saveCollabDocVersion,
  validateDocBlockInputs,
} from './collab-doc-service'
import {
  appendDocAudit,
  consumeDocConfirmation,
  decideDocConfirmationRow,
  getDocConfirmationById,
  insertDocConfirmation,
  listDocAudit,
  listPendingDocConfirmationsByScope,
  listPendingDocConfirmationsForFile,
} from '../repositories/doc-store'
import {
  getDriveFileById,
  hasRoleLevel,
  listAllDriveFiles,
  resolveEffectiveRole,
  softDeleteDriveFile,
  updateDriveFile,
} from '../repositories/drive-store'
import { isWorkspaceMember } from '../repositories/workspace'
import { notifyMobilePushEvent } from './mobile-push-dispatcher'

const CONFIRMATION_TTL_MS = 15 * 60 * 1000

const actorOf = (ctx: BaseActorContext) => ctx.agentId
  ? { type: 'agent' as const, id: ctx.agentId }
  : { type: 'user' as const, id: ctx.userId }

const hashPayload = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const recordAudit = async (
  ctx: BaseActorContext,
  fileId: string,
  workspaceId: string | null,
  action: Parameters<typeof appendDocAudit>[0]['action'],
  summary: Record<string, unknown> = {},
) => {
  const actor = actorOf(ctx)
  await appendDocAudit({
    workspaceId,
    fileId,
    actorType: actor.type,
    actorId: actor.id,
    action,
    summary,
  })
}

const requireDocAccess = async (
  ctx: BaseActorContext,
  fileId: string,
  required: BaseRequiredRole,
  action: string,
  options: { auditDenial?: boolean } = {},
): Promise<{ file: DriveFileRecord; role: DrivePermissionRole }> => {
  const file = await getDriveFileById(fileId)
  if (!file || file.deletedAt || file.fileType !== 'file' || file.mimeType !== COLLAB_DOC_MIME_TYPE) {
    throw new BaseServiceError('DOC_NOT_FOUND', 'Document not found', 404)
  }
  const actor = actorOf(ctx)
  const denied = async (reason: string) => {
    if (options.auditDenial === false) return
    await appendDocAudit({
      workspaceId: file.workspaceId,
      fileId: file.id,
      actorType: actor.type,
      actorId: actor.id,
      action: 'access.denied',
      summary: { action, required, reason },
    })
  }
  if (file.workspaceId !== ctx.scopeWorkspaceId) {
    await denied('scope_mismatch')
    throw new BaseServiceError('DOC_NOT_FOUND', 'Document not found in current workspace scope', 404)
  }
  if (file.workspaceId && !(await isWorkspaceMember(file.workspaceId, ctx.userId))) {
    await denied('not_workspace_member')
    throw new BaseServiceError('DOC_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role, target } = await resolveEffectiveRole(fileId, ctx.userId, ctx.agentId)
  if (!target || !hasRoleLevel(role, required)) {
    await denied('insufficient_drive_role')
    throw new BaseServiceError('DOC_FORBIDDEN', `Missing Drive '${required}' permission on this document`, 403)
  }
  return { file, role: role! }
}

const normalizeTitle = (title: unknown): string => {
  const value = typeof title === 'string' ? title.trim() : ''
  if (!value) throw new BaseServiceError('INVALID_TITLE', 'Document title is required', 400)
  if (value.length > 200) throw new BaseServiceError('INVALID_TITLE', 'Document title is too long', 400)
  return value
}

const parseBlocks = (raw: unknown): DocBlockInput[] => {
  try {
    return validateDocBlockInputs(raw)
  } catch (error) {
    throw new BaseServiceError('INVALID_BLOCKS', error instanceof Error ? error.message : String(error), 400)
  }
}

const assertFolderTarget = async (ctx: BaseActorContext, parentId: string | null) => {
  if (!parentId) return
  const folder = await getDriveFileById(parentId)
  if (!folder || folder.deletedAt || folder.fileType !== 'folder' || folder.workspaceId !== ctx.scopeWorkspaceId) {
    throw new BaseServiceError('INVALID_PARENT', 'Target folder not found in current workspace scope', 400)
  }
  if (folder.workspaceId && !(await isWorkspaceMember(folder.workspaceId, ctx.userId))) {
    throw new BaseServiceError('DOC_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role } = await resolveEffectiveRole(folder.id, ctx.userId, ctx.agentId)
  if (!hasRoleLevel(role, 'edit')) {
    throw new BaseServiceError('DOC_FORBIDDEN', "Missing Drive 'edit' permission on target folder", 403)
  }
}

export interface DocWithContent {
  file: DriveFileRecord
  content: DocContent
}

export const createDoc = async (
  ctx: BaseActorContext,
  input: { title: string; blocks?: unknown; parentId?: string | null },
): Promise<DocWithContent & { role: 'owner' }> => {
  const title = normalizeTitle(input.title)
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('DOC_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  await assertFolderTarget(ctx, input.parentId ?? null)
  const blocks = input.blocks === undefined ? [] : parseBlocks(input.blocks)
  const file = await createCollabDocFile({
    userId: ctx.userId,
    workspaceId: ctx.scopeWorkspaceId,
    name: title,
    parentId: input.parentId ?? null,
  })
  let content: DocContent = { markdown: '', plainText: '', blocks: [] }
  if (blocks.length > 0) {
    const actor = actorOf(ctx)
    content = await applyDocBlocksMutation({
      fileId: file.id,
      actorType: actor.type,
      actorId: actor.id,
      mode: 'replace',
      blocks,
    })
  }
  await recordAudit(ctx, file.id, file.workspaceId, 'doc.created', { title, parentId: file.parentId, blockCount: blocks.length })
  return { file: { ...file, searchText: content.plainText.slice(0, 8000) || title }, content, role: 'owner' }
}

export const listDocs = async (ctx: BaseActorContext): Promise<Array<Pick<DriveFileRecord, 'id' | 'name' | 'workspaceId' | 'parentId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'version'>>> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('DOC_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const files = await listAllDriveFiles({ workspaceId: ctx.scopeWorkspaceId, userId: ctx.userId })
  const docs = files.filter((file) => file.fileType === 'file' && file.mimeType === COLLAB_DOC_MIME_TYPE && !file.deletedAt)
  const result: Array<Pick<DriveFileRecord, 'id' | 'name' | 'workspaceId' | 'parentId' | 'createdBy' | 'createdAt' | 'updatedAt' | 'version'>> = []
  for (const file of docs) {
    const { role } = await resolveEffectiveRole(file.id, ctx.userId, ctx.agentId)
    if (hasRoleLevel(role, 'read')) {
      result.push({
        id: file.id,
        name: file.name,
        workspaceId: file.workspaceId,
        parentId: file.parentId,
        createdBy: file.createdBy,
        createdAt: file.createdAt,
        updatedAt: file.updatedAt,
        version: file.version,
      })
    }
  }
  return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export const readDoc = async (ctx: BaseActorContext, fileId: string): Promise<{ file: DriveFileRecord; role: DrivePermissionRole; content: DocContent }> => {
  const { file, role } = await requireDocAccess(ctx, fileId, 'read', 'doc.read')
  const content = extractDocContentFromUpdate(await loadCollabDocUpdate(fileId))
  return { file, role, content }
}

export const appendDocBlocks = async (ctx: BaseActorContext, fileId: string, rawBlocks: unknown): Promise<DocContent> => {
  const blocks = parseBlocks(rawBlocks)
  if (blocks.length === 0) throw new BaseServiceError('INVALID_BLOCKS', 'blocks must not be empty', 400)
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.append_blocks')
  const actor = actorOf(ctx)
  const content = await applyDocBlocksMutation({ fileId, actorType: actor.type, actorId: actor.id, mode: 'append', blocks })
  await recordAudit(ctx, fileId, file.workspaceId, 'doc.blocks_appended', {
    blockCount: blocks.length,
    types: blocks.map((block) => block.type),
    preview: blocks.map((block) => block.text).join('\n').slice(0, 200),
  })
  return content
}

export const replaceDocBlocks = async (ctx: BaseActorContext, fileId: string, rawBlocks: unknown): Promise<DocContent> => {
  const blocks = parseBlocks(rawBlocks)
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.replace_blocks')
  const before = extractDocContentFromUpdate(await loadCollabDocUpdate(fileId))
  const actor = actorOf(ctx)
  const content = await applyDocBlocksMutation({ fileId, actorType: actor.type, actorId: actor.id, mode: 'replace', blocks })
  await recordAudit(ctx, fileId, file.workspaceId, 'doc.blocks_replaced', {
    beforeBlockCount: before.blocks.length,
    beforePreview: before.plainText.slice(0, 200),
    afterBlockCount: content.blocks.length,
    afterPreview: content.plainText.slice(0, 200),
  })
  return content
}

export const renameDoc = async (ctx: BaseActorContext, fileId: string, name: unknown): Promise<DriveFileRecord> => {
  const nextName = normalizeTitle(name)
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.rename')
  if (file.name !== nextName) {
    const updated = await updateDriveFile(file, { name: nextName })
    await recordAudit(ctx, fileId, file.workspaceId, 'doc.renamed', { from: file.name, to: nextName })
    return updated
  }
  return file
}

export const moveDoc = async (ctx: BaseActorContext, fileId: string, parentId: string | null): Promise<DriveFileRecord> => {
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.move')
  await assertFolderTarget(ctx, parentId)
  if (file.parentId !== parentId) {
    const updated = await updateDriveFile(file, { parentId })
    await recordAudit(ctx, fileId, file.workspaceId, 'doc.moved', { fromParentId: file.parentId, toParentId: parentId })
    return updated
  }
  return file
}

export type DocConfirmationRequiredResult = {
  status: 'confirmation_required'
  confirmationId: string
  action: 'delete_doc'
  fileId: string
  expiresAt: string
  message: string
}

export const deleteDoc = async (
  ctx: BaseActorContext,
  fileId: string,
  options: { confirmationId?: string } = {},
): Promise<{ status: 'deleted'; fileId: string } | DocConfirmationRequiredResult> => {
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.delete')
  const payloadHash = hashPayload({ action: 'delete_doc', fileId })
  if (ctx.agentId) {
    if (!options.confirmationId) {
      const actor = actorOf(ctx)
      const confirmation = await insertDocConfirmation({
        fileId,
        workspaceId: file.workspaceId,
        action: 'delete_doc',
        payloadHash,
        requestedByType: actor.type,
        requestedById: ctx.userId,
        requestedByAgentId: ctx.agentId,
        expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString(),
      })
      // 手机端后台推送：待确认审批，点击直达 /drive?approvals=1（仅确认 id，不含文档名/内容）。
      notifyMobilePushEvent({
        eventType: 'approval.pending',
        target: 'drive',
        userId: ctx.userId,
        confirmationId: confirmation.id,
      })
      await recordAudit(ctx, fileId, file.workspaceId, 'doc.delete_requested', {
        confirmationId: confirmation.id,
        expiresAt: confirmation.expiresAt,
      })
      return {
        status: 'confirmation_required',
        confirmationId: confirmation.id,
        action: 'delete_doc',
        fileId,
        expiresAt: confirmation.expiresAt,
        message: 'Deleting a document as a Bot requires human confirmation.',
      }
    }
    const confirmation = await getDocConfirmationById(options.confirmationId)
    if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
    const sameRequest = confirmation.fileId === fileId &&
      confirmation.action === 'delete_doc' &&
      confirmation.requestedByType === 'agent' &&
      confirmation.requestedByAgentId === ctx.agentId &&
      confirmation.requestedById === ctx.userId
    if (!sameRequest) throw new BaseServiceError('CONFIRMATION_MISMATCH', 'Confirmation does not match this Bot or document', 403)
    if (confirmation.status !== 'approved') throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', `Confirmation status is ${confirmation.status}`, 409)
    if (Date.parse(confirmation.expiresAt) <= Date.now()) throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
    if (confirmation.payloadHash !== payloadHash) throw new BaseServiceError('CONFIRMATION_STALE', 'Confirmation payload does not match', 409)
    const consumed = await consumeDocConfirmation(options.confirmationId)
    if (!consumed) throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', 'Confirmation was already consumed', 409)
  }
  await softDeleteDriveFile(fileId)
  await recordAudit(ctx, fileId, file.workspaceId, 'doc.deleted', {
    name: file.name,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
  })
  return { status: 'deleted', fileId }
}

export const decideDocConfirmation = async (
  approver: BaseActorContext,
  confirmationId: string,
  decision: 'approve' | 'reject',
) => {
  if (approver.agentId) throw new BaseServiceError('DOC_FORBIDDEN', 'Only a human user can approve or reject confirmations', 403)
  const confirmation = await getDocConfirmationById(confirmationId)
  if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
  const scopedApprover: BaseActorContext = { ...approver, scopeWorkspaceId: confirmation.workspaceId }
  const { file } = await requireDocAccess(scopedApprover, confirmation.fileId, 'edit', 'confirmation.decide')
  if (confirmation.status !== 'pending') throw new BaseServiceError('CONFIRMATION_NOT_PENDING', `Confirmation status is ${confirmation.status}`, 409)
  if (Date.parse(confirmation.expiresAt) <= Date.now()) throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
  const updated = await decideDocConfirmationRow({
    confirmationId,
    status: decision === 'approve' ? 'approved' : 'rejected',
    decidedBy: approver.userId,
  })
  if (!updated) throw new BaseServiceError('CONFIRMATION_NOT_PENDING', 'Confirmation was decided concurrently', 409)
  await recordAudit(
    scopedApprover,
    file.id,
    file.workspaceId,
    decision === 'approve' ? 'confirmation.approved' : 'confirmation.rejected',
    { action: confirmation.action, requestedByAgentId: confirmation.requestedByAgentId },
  )
  return updated
}

export const listDocVersions = async (ctx: BaseActorContext, fileId: string): Promise<DocVersionRecord[]> => {
  await requireDocAccess(ctx, fileId, 'read', 'doc.versions_list')
  return listCollabDocVersions(fileId)
}

export const saveDocVersion = async (ctx: BaseActorContext, fileId: string): Promise<DocVersionRecord> => {
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.version_save')
  const actor = actorOf(ctx)
  const version = await saveCollabDocVersion({ fileId, actorType: actor.type, actorId: actor.id })
  await recordAudit(ctx, fileId, file.workspaceId, 'doc.version_saved', { version: version.version, lastSeq: version.lastSeq })
  return version
}

export const restoreDocVersion = async (ctx: BaseActorContext, fileId: string, version: number) => {
  const { file } = await requireDocAccess(ctx, fileId, 'edit', 'doc.version_restore')
  let result
  try {
    result = await restoreCollabDocVersion({ fileId, targetVersion: version })
  } catch (error) {
    if (error instanceof Error && error.message === 'DOC_VERSION_NOT_FOUND') {
      throw new BaseServiceError('DOC_VERSION_NOT_FOUND', 'Document version not found', 404)
    }
    throw error
  }
  await recordAudit(ctx, fileId, file.workspaceId, 'doc.version_restored', {
    restoredFrom: version,
    newVersion: result.version,
    lastSeq: result.lastSeq,
  })
  return result
}

export const exportDoc = async (
  ctx: BaseActorContext,
  fileId: string,
  format: 'md' | 'txt' = 'md',
  version?: number,
): Promise<{ format: 'md' | 'txt'; content: string; filename: string; version?: number }> => {
  const { file } = await requireDocAccess(ctx, fileId, 'read', 'doc.export')
  let update = await loadCollabDocUpdate(fileId)
  if (version !== undefined) {
    const versionUpdate = await getCollabDocVersionUpdate(fileId, version)
    if (!versionUpdate) throw new BaseServiceError('DOC_VERSION_NOT_FOUND', 'Document version not found', 404)
    update = versionUpdate
  }
  const content = extractDocContentFromUpdate(update)
  const baseName = file.name.replace(/[\\/:*?"<>|]+/g, '_')
  return {
    format,
    content: format === 'md' ? content.markdown : content.plainText,
    filename: `${baseName}.${format}`,
    ...(version !== undefined ? { version } : {}),
  }
}

export const listDocAuditEvents = async (ctx: BaseActorContext, fileId: string, limit = 100) => {
  await requireDocAccess(ctx, fileId, 'edit', 'doc.audit_list')
  return listDocAudit(fileId, limit)
}

export const listDocConfirmations = async (ctx: BaseActorContext, fileId: string): Promise<DocConfirmationRecord[]> => {
  await requireDocAccess(ctx, fileId, 'edit', 'doc.confirmations_list')
  return listPendingDocConfirmationsForFile(fileId)
}

export const listPendingDocConfirmations = async (ctx: BaseActorContext): Promise<DocPendingConfirmation[]> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('DOC_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const rows = await listPendingDocConfirmationsByScope(ctx.scopeWorkspaceId)
  const visible: DocPendingConfirmation[] = []
  for (const confirmation of rows) {
    try {
      const { file } = await requireDocAccess(ctx, confirmation.fileId, 'edit', 'doc.confirmations_list', { auditDenial: false })
      visible.push({ confirmation, fileName: file.name })
    } catch (error) {
      if (error instanceof BaseServiceError && (error.status === 403 || error.status === 404)) continue
      throw error
    }
  }
  return visible
}

