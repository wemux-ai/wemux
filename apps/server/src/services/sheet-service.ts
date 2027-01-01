// [INPUT]: Authenticated actor context + Drive-hosted sheet file id + Univer snapshot JSON or import bytes.
// [OUTPUT]: Drive ACL-checked sheet lifecycle: create/list/read/save/import/export/versions/restore/rename/move/delete, plus phase-0 snapshot primitives.
// [POS]: Server service for the T-87 sheet MVP. Univer OSS core stays in the browser. Agent overwrite/import/restore/delete require human confirmation; saveSheetSnapshot itself does not.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHash, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type {
  BaseSheetSnapshotRecord,
  DriveFileRecord,
  DrivePermissionRole,
  SheetAuditAction,
  SheetConfirmationAction,
  SheetConfirmationRecord,
  SheetConfirmationRequiredResult,
  SheetModel,
  SheetPendingConfirmation,
  SheetSummary,
  SheetVersionMeta,
} from '@shared/types'
import { SHEET_MIME_TYPE } from '@shared/types'
import { isWorkspaceMember } from '../repositories/workspace'
import { hasRoleLevel, resolveEffectiveRole, getDriveFileById, listAllDriveFiles, softDeleteDriveFile, updateDriveFile } from '../repositories/drive-store'
import {
  appendSheetAudit,
  consumeSheetConfirmation,
  decideSheetConfirmationRow,
  getSheetConfirmationById,
  getSheetVersionSnapshot,
  insertSheetConfirmation,
  insertSheetVersion,
  listPendingSheetConfirmationsByScope,
  listPendingSheetConfirmationsForFile,
  listSheetAudit,
  listSheetVersionMetas,
} from '../repositories/sheet-store'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { driveFiles, sheetSnapshots } from '../storage/postgres/schema-core'
import { BaseServiceError, type BaseActorContext, type BaseRequiredRole } from './base-service'
import { notifyMobilePushEvent } from './mobile-push-dispatcher'
import {
  SheetIoError,
  assertSnapshotObject,
  decodeBase64,
  emptyWorkbook,
  exportCsvText,
  exportXlsxBytes,
  importCsvText,
  importXlsxBytes,
  modelsFromSnapshot,
  parseSheetModels,
  searchTextFromSnapshot,
  snapshotFromModels,
  stableStringify,
} from './sheet-io'

export { SHEET_MIME_TYPE }

const CONFIRMATION_TTL_MS = 15 * 60 * 1000
const nowIso = () => new Date().toISOString()

const actorOf = (ctx: BaseActorContext) => ctx.agentId
  ? { type: 'agent' as const, id: ctx.agentId }
  : { type: 'user' as const, id: ctx.userId }

const hashPayload = (value: unknown) => createHash('sha256').update(stableStringify(value)).digest('hex')

const asIoError = (error: unknown, fallback: SheetIoError['code']): BaseServiceError => {
  if (error instanceof SheetIoError) return new BaseServiceError(error.code, error.message, 400)
  if (error instanceof BaseServiceError) return error
  return new BaseServiceError(fallback, error instanceof Error ? error.message : String(error), 400)
}

export const createSheetFile = async (input: { userId: string; workspaceId: string | null; name: string; parentId?: string | null }) => {
  const now = nowIso()
  const record = {
    id: randomUUID(),
    workspaceId: input.workspaceId,
    parentId: input.parentId ?? null,
    name: input.name,
    fileType: 'file' as const,
    mimeType: SHEET_MIME_TYPE,
    sizeBytes: 0,
    s3Key: null,
    thumbnailS3Key: null,
    contentType: 'document' as const,
    searchText: input.name,
    version: 1,
    visibility: 'team' as const,
    deletedAt: null,
    createdBy: input.userId,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(driveFiles).values(record)
  return record
}

const requireSheetAccess = async (
  ctx: BaseActorContext,
  fileId: string,
  required: BaseRequiredRole,
): Promise<{ workspaceId: string | null }> => {
  const { role, target } = await resolveEffectiveRole(fileId, ctx.userId, ctx.agentId)
  if (!target || target.deletedAt) throw new BaseServiceError('SHEET_NOT_FOUND', 'Sheet not found', 404)
  if (target.mimeType !== SHEET_MIME_TYPE) throw new BaseServiceError('SHEET_NOT_FOUND', 'Not a sheet file', 404)
  if (target.workspaceId !== ctx.scopeWorkspaceId) {
    throw new BaseServiceError('SHEET_NOT_FOUND', 'Sheet not found in current workspace scope', 404)
  }
  if (target.workspaceId && !(await isWorkspaceMember(target.workspaceId, ctx.userId))) {
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  if (!hasRoleLevel(role, required)) {
    throw new BaseServiceError('SHEET_FORBIDDEN', `Missing Drive '${required}' permission on this sheet`, 403)
  }
  return { workspaceId: target.workspaceId }
}

export const loadSheetSnapshot = async (
  ctx: BaseActorContext,
  fileId: string,
): Promise<BaseSheetSnapshotRecord | null> => {
  await requireSheetAccess(ctx, fileId, 'read')
  const rows = await getDrizzleDb().select().from(sheetSnapshots).where(eq(sheetSnapshots.driveFileId, fileId)).limit(1)
  const row = rows[0]
  if (!row) return null
  return {
    driveFileId: row.driveFileId,
    workspaceId: row.workspaceId,
    version: row.version,
    snapshotJson: row.snapshotJson,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  }
}

export const saveSheetSnapshot = async (
  ctx: BaseActorContext,
  fileId: string,
  snapshotJson: Record<string, unknown>,
  options: { expectedVersion?: number } = {},
): Promise<BaseSheetSnapshotRecord> => {
  const { workspaceId } = await requireSheetAccess(ctx, fileId, 'edit')
  if (!snapshotJson || typeof snapshotJson !== 'object' || Array.isArray(snapshotJson)) {
    throw new BaseServiceError('INVALID_SNAPSHOT', 'snapshot must be a JSON object', 400)
  }
  const existing = await loadSheetSnapshot(ctx, fileId)
  if (options.expectedVersion !== undefined && existing && existing.version !== options.expectedVersion) {
    throw new BaseServiceError('VERSION_CONFLICT', `Expected version ${options.expectedVersion}, current ${existing.version}`, 409)
  }
  const now = nowIso()
  const version = (existing?.version ?? 0) + 1
  const actorId = ctx.agentId ?? ctx.userId
  await getDrizzleDb()
    .insert(sheetSnapshots)
    .values({
      driveFileId: fileId,
      workspaceId,
      version,
      snapshotJson,
      updatedBy: actorId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: sheetSnapshots.driveFileId,
      set: { version, snapshotJson, updatedBy: actorId, updatedAt: now },
    })
  await getDrizzleDb().update(driveFiles).set({ updatedAt: now, version }).where(eq(driveFiles.id, fileId))
  return {
    driveFileId: fileId,
    workspaceId,
    version,
    snapshotJson,
    updatedBy: actorId,
    updatedAt: now,
  }
}

const recordAudit = async (
  ctx: BaseActorContext,
  fileId: string,
  workspaceId: string | null,
  action: SheetAuditAction,
  summary: Record<string, unknown> = {},
) => {
  const actor = actorOf(ctx)
  await appendSheetAudit({
    workspaceId,
    fileId,
    actorType: actor.type,
    actorId: actor.id,
    action,
    summary,
  })
}

const requireSheetFile = async (
  ctx: BaseActorContext,
  fileId: string,
  required: BaseRequiredRole,
  action: string,
  options: { auditDenial?: boolean } = {},
): Promise<{ file: DriveFileRecord; role: DrivePermissionRole }> => {
  const file = await getDriveFileById(fileId)
  if (!file || file.deletedAt || file.fileType !== 'file' || file.mimeType !== SHEET_MIME_TYPE) {
    throw new BaseServiceError('SHEET_NOT_FOUND', 'Sheet not found', 404)
  }
  const actor = actorOf(ctx)
  const denied = async (reason: string) => {
    if (options.auditDenial === false) return
    await appendSheetAudit({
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
    throw new BaseServiceError('SHEET_NOT_FOUND', 'Sheet not found in current workspace scope', 404)
  }
  if (file.workspaceId && !(await isWorkspaceMember(file.workspaceId, ctx.userId))) {
    await denied('not_workspace_member')
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role, target } = await resolveEffectiveRole(fileId, ctx.userId, ctx.agentId)
  if (!target || !hasRoleLevel(role, required)) {
    await denied('insufficient_drive_role')
    throw new BaseServiceError('SHEET_FORBIDDEN', `Missing Drive '${required}' permission on this sheet`, 403)
  }
  return { file, role: role! }
}

const normalizeTitle = (title: unknown): string => {
  const value = typeof title === 'string' ? title.trim() : ''
  if (!value) throw new BaseServiceError('INVALID_TITLE', 'Sheet title is required', 400)
  if (value.length > 200) throw new BaseServiceError('INVALID_TITLE', 'Sheet title is too long', 400)
  return value
}

const assertFolderTarget = async (ctx: BaseActorContext, parentId: string | null) => {
  if (!parentId) return
  const folder = await getDriveFileById(parentId)
  if (!folder || folder.deletedAt || folder.fileType !== 'folder' || folder.workspaceId !== ctx.scopeWorkspaceId) {
    throw new BaseServiceError('INVALID_PARENT', 'Target folder not found in current workspace scope', 400)
  }
  if (folder.workspaceId && !(await isWorkspaceMember(folder.workspaceId, ctx.userId))) {
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role } = await resolveEffectiveRole(folder.id, ctx.userId, ctx.agentId)
  if (!hasRoleLevel(role, 'edit')) {
    throw new BaseServiceError('SHEET_FORBIDDEN', "Missing Drive 'edit' permission on target folder", 403)
  }
}

const rememberSnapshot = async (file: DriveFileRecord, saved: BaseSheetSnapshotRecord) => {
  await insertSheetVersion({
    driveFileId: file.id,
    workspaceId: file.workspaceId,
    version: saved.version,
    snapshotJson: saved.snapshotJson,
    updatedBy: saved.updatedBy,
  })
  const searchText = searchTextFromSnapshot(saved.snapshotJson, file.name)
  await getDrizzleDb().update(driveFiles).set({
    searchText,
    sizeBytes: stableStringify(saved.snapshotJson).length,
    updatedAt: saved.updatedAt,
  }).where(eq(driveFiles.id, file.id))
}

const confirmationMessage = (action: SheetConfirmationAction) => {
  if (action === 'delete_sheet') return 'Deleting a sheet as a Bot requires human confirmation.'
  if (action === 'import_sheet') return 'Importing over a sheet as a Bot requires human confirmation.'
  if (action === 'restore_sheet') return 'Restoring a sheet version as a Bot requires human confirmation.'
  return 'Overwriting a sheet as a Bot requires human confirmation.'
}

const requestConfirmation = async (
  ctx: BaseActorContext,
  file: DriveFileRecord,
  action: SheetConfirmationAction,
  payloadHash: string,
): Promise<SheetConfirmationRequiredResult> => {
  const actor = actorOf(ctx)
  const confirmation = await insertSheetConfirmation({
    fileId: file.id,
    workspaceId: file.workspaceId,
    action,
    payloadHash,
    requestedByType: actor.type,
    requestedById: ctx.userId,
    requestedByAgentId: ctx.agentId ?? null,
    expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString(),
  })
  // 手机端后台推送：待确认审批，点击直达 /drive?approvals=1（仅确认 id，不含表格内容）。
  notifyMobilePushEvent({
    eventType: 'approval.pending',
    target: 'drive',
    userId: ctx.userId,
    confirmationId: confirmation.id,
  })
  const requested: SheetAuditAction = action === 'delete_sheet'
    ? 'sheet.delete_requested'
    : action === 'import_sheet'
      ? 'sheet.import_requested'
      : action === 'restore_sheet'
        ? 'sheet.restore_requested'
        : 'sheet.overwrite_requested'
  await recordAudit(ctx, file.id, file.workspaceId, requested, {
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt,
  })
  return {
    status: 'confirmation_required',
    confirmationId: confirmation.id,
    action,
    fileId: file.id,
    expiresAt: confirmation.expiresAt,
    message: confirmationMessage(action),
  }
}

const consumeMatchingConfirmation = async (
  ctx: BaseActorContext,
  fileId: string,
  action: SheetConfirmationAction,
  payloadHash: string,
  confirmationId: string,
) => {
  const confirmation = await getSheetConfirmationById(confirmationId)
  if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
  const sameRequest = confirmation.fileId === fileId &&
    confirmation.action === action &&
    confirmation.requestedByType === 'agent' &&
    confirmation.requestedByAgentId === ctx.agentId &&
    confirmation.requestedById === ctx.userId
  if (!sameRequest) throw new BaseServiceError('CONFIRMATION_MISMATCH', 'Confirmation does not match this Bot or sheet', 403)
  if (confirmation.status !== 'approved') throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', `Confirmation status is ${confirmation.status}`, 409)
  if (Date.parse(confirmation.expiresAt) <= Date.now()) throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
  if (confirmation.payloadHash !== payloadHash) throw new BaseServiceError('CONFIRMATION_STALE', 'Confirmation payload does not match', 409)
  const consumed = await consumeSheetConfirmation(confirmationId)
  if (!consumed) throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', 'Confirmation was already consumed', 409)
}

type SnapshotCommit = {
  kind: 'save' | 'import' | 'restore'
  expectedVersion?: number
  confirmationId?: string
  restoredFrom?: number
}

const actionForKind = (kind: SnapshotCommit['kind']): SheetConfirmationAction => (
  kind === 'import' ? 'import_sheet' : kind === 'restore' ? 'restore_sheet' : 'overwrite_sheet'
)

const commitSnapshot = async (
  ctx: BaseActorContext,
  file: DriveFileRecord,
  snapshot: Record<string, unknown>,
  options: SnapshotCommit,
): Promise<BaseSheetSnapshotRecord | SheetConfirmationRequiredResult> => {
  const existing = await loadSheetSnapshot(ctx, file.id)
  if (options.expectedVersion !== undefined && existing && existing.version !== options.expectedVersion) {
    throw new BaseServiceError('VERSION_CONFLICT', `Expected version ${options.expectedVersion}, current ${existing.version}`, 409)
  }
  const action = actionForKind(options.kind)
  const pinnedVersion = options.expectedVersion ?? existing?.version ?? null
  const payloadHash = hashPayload({
    action,
    fileId: file.id,
    expectedVersion: pinnedVersion,
    restoredFrom: options.restoredFrom ?? null,
    snapshot,
  })
  if (ctx.agentId && existing) {
    if (!options.confirmationId) return requestConfirmation(ctx, file, action, payloadHash)
    await consumeMatchingConfirmation(ctx, file.id, action, payloadHash, options.confirmationId)
  }
  const saved = await saveSheetSnapshot(ctx, file.id, snapshot, { expectedVersion: options.expectedVersion })
  await rememberSnapshot(file, saved)
  const auditAction: SheetAuditAction = options.kind === 'import'
    ? 'sheet.imported'
    : options.kind === 'restore'
      ? 'sheet.version_restored'
      : 'sheet.snapshot_saved'
  await recordAudit(ctx, file.id, file.workspaceId, auditAction, {
    version: saved.version,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
    ...(options.restoredFrom !== undefined ? { restoredFrom: options.restoredFrom } : {}),
  })
  return saved
}

const snapshotOrThrow = (value: unknown): Record<string, unknown> => {
  try {
    return assertSnapshotObject(value)
  } catch (error) {
    throw asIoError(error, 'INVALID_SNAPSHOT')
  }
}

export const createSheet = async (
  ctx: BaseActorContext,
  input: { title: string; parentId?: string | null; models?: unknown },
): Promise<{ file: DriveFileRecord; snapshot: BaseSheetSnapshotRecord; role: 'owner' }> => {
  const title = normalizeTitle(input.title)
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  await assertFolderTarget(ctx, input.parentId ?? null)
  let snapshot: Record<string, unknown>
  try {
    snapshot = input.models === undefined ? emptyWorkbook(title) : snapshotFromModels(parseSheetModels(input.models), title)
  } catch (error) {
    throw asIoError(error, 'INVALID_IMPORT')
  }
  const created = await createSheetFile({
    userId: ctx.userId,
    workspaceId: ctx.scopeWorkspaceId,
    name: title,
    parentId: input.parentId ?? null,
  })
  const saved = await saveSheetSnapshot(ctx, created.id, snapshot)
  const fileRecord = await getDriveFileById(created.id)
  const file = fileRecord ?? created
  await rememberSnapshot(file, saved)
  await recordAudit(ctx, file.id, file.workspaceId, 'sheet.created', {
    title,
    parentId: file.parentId,
    version: saved.version,
  })
  const refreshed = await getDriveFileById(file.id)
  return { file: refreshed ?? file, snapshot: saved, role: 'owner' }
}

export const listSheets = async (ctx: BaseActorContext): Promise<SheetSummary[]> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const files = await listAllDriveFiles({ workspaceId: ctx.scopeWorkspaceId, userId: ctx.userId })
  const sheets = files.filter((file) => file.fileType === 'file' && file.mimeType === SHEET_MIME_TYPE && !file.deletedAt)
  const result: SheetSummary[] = []
  for (const file of sheets) {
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

export const readSheet = async (
  ctx: BaseActorContext,
  fileId: string,
): Promise<{ file: DriveFileRecord; role: DrivePermissionRole; snapshot: BaseSheetSnapshotRecord | null }> => {
  const { file, role } = await requireSheetFile(ctx, fileId, 'read', 'sheet.read')
  const snapshot = await loadSheetSnapshot(ctx, fileId)
  return { file, role, snapshot }
}

export const renameSheet = async (ctx: BaseActorContext, fileId: string, name: unknown): Promise<DriveFileRecord> => {
  const nextName = normalizeTitle(name)
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.rename')
  if (file.name !== nextName) {
    const updated = await updateDriveFile(file, { name: nextName })
    await recordAudit(ctx, fileId, file.workspaceId, 'sheet.renamed', { from: file.name, to: nextName })
    return updated
  }
  return file
}

export const moveSheet = async (ctx: BaseActorContext, fileId: string, parentId: string | null): Promise<DriveFileRecord> => {
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.move')
  await assertFolderTarget(ctx, parentId)
  if (file.parentId !== parentId) {
    const updated = await updateDriveFile(file, { parentId })
    await recordAudit(ctx, fileId, file.workspaceId, 'sheet.moved', { fromParentId: file.parentId, toParentId: parentId })
    return updated
  }
  return file
}

export const saveSheetForActor = async (
  ctx: BaseActorContext,
  fileId: string,
  snapshotJson: unknown,
  options: { expectedVersion?: number; confirmationId?: string } = {},
): Promise<BaseSheetSnapshotRecord | SheetConfirmationRequiredResult> => {
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.save_snapshot')
  return commitSnapshot(ctx, file, snapshotOrThrow(snapshotJson), { kind: 'save', ...options })
}

export const importSheetForActor = async (
  ctx: BaseActorContext,
  fileId: string,
  input: { format: 'csv' | 'xlsx'; contentBase64: string; expectedVersion?: number; confirmationId?: string },
): Promise<BaseSheetSnapshotRecord | SheetConfirmationRequiredResult> => {
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.import')
  let models: SheetModel[]
  try {
    const bytes = decodeBase64(input.contentBase64)
    if (input.format === 'csv') models = importCsvText(Buffer.from(bytes).toString('utf8'), file.name)
    else models = await importXlsxBytes(bytes)
  } catch (error) {
    throw asIoError(error, 'INVALID_IMPORT')
  }
  let snapshot: Record<string, unknown>
  try {
    snapshot = snapshotFromModels(models, file.name)
  } catch (error) {
    throw asIoError(error, 'INVALID_IMPORT')
  }
  return commitSnapshot(ctx, file, snapshot, {
    kind: 'import',
    expectedVersion: input.expectedVersion,
    confirmationId: input.confirmationId,
  })
}

export const exportSheet = async (
  ctx: BaseActorContext,
  fileId: string,
  format: 'csv' | 'xlsx',
): Promise<{ format: 'csv' | 'xlsx'; filename: string; bytes: Uint8Array }> => {
  const { file } = await requireSheetFile(ctx, fileId, 'read', 'sheet.export')
  const snapshot = await loadSheetSnapshot(ctx, fileId)
  const models = modelsFromSnapshot(snapshot?.snapshotJson ?? emptyWorkbook(file.name))
  const baseName = file.name.replace(/[\\/:*?"<>|]+/g, '_')
  try {
    if (format === 'csv') {
      return { format, filename: `${baseName}.csv`, bytes: Buffer.from(exportCsvText(models), 'utf8') }
    }
    return { format, filename: `${baseName}.xlsx`, bytes: await exportXlsxBytes(models) }
  } catch (error) {
    throw asIoError(error, 'INVALID_IMPORT')
  }
}

export const exportSheetVersion = async (
  ctx: BaseActorContext,
  fileId: string,
  version: number,
  format: 'csv' | 'xlsx',
): Promise<{ format: 'csv' | 'xlsx'; filename: string; bytes: Uint8Array }> => {
  const { file } = await requireSheetFile(ctx, fileId, 'read', 'sheet.export')
  const historical = await getSheetVersionSnapshot(fileId, version)
  if (!historical) throw new BaseServiceError('SHEET_VERSION_NOT_FOUND', 'Sheet version not found', 404)
  const models = modelsFromSnapshot(historical.snapshotJson)
  const baseName = file.name.replace(/[\\/:*?"<>|]+/g, '_')
  try {
    if (format === 'csv') {
      return { format, filename: `${baseName}-v${version}.csv`, bytes: Buffer.from(exportCsvText(models), 'utf8') }
    }
    return { format, filename: `${baseName}-v${version}.xlsx`, bytes: await exportXlsxBytes(models) }
  } catch (error) {
    throw asIoError(error, 'INVALID_IMPORT')
  }
}

export const listSheetVersions = async (ctx: BaseActorContext, fileId: string): Promise<SheetVersionMeta[]> => {
  await requireSheetFile(ctx, fileId, 'read', 'sheet.versions_list')
  return listSheetVersionMetas(fileId)
}

export const restoreSheetVersion = async (
  ctx: BaseActorContext,
  fileId: string,
  version: number,
  options: { confirmationId?: string } = {},
): Promise<BaseSheetSnapshotRecord | SheetConfirmationRequiredResult> => {
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.version_restore')
  const historical = await getSheetVersionSnapshot(fileId, version)
  if (!historical) throw new BaseServiceError('SHEET_VERSION_NOT_FOUND', 'Sheet version not found', 404)
  return commitSnapshot(ctx, file, snapshotOrThrow(historical.snapshotJson), {
    kind: 'restore',
    confirmationId: options.confirmationId,
    restoredFrom: version,
  })
}

export const deleteSheet = async (
  ctx: BaseActorContext,
  fileId: string,
  options: { confirmationId?: string } = {},
): Promise<{ status: 'deleted'; fileId: string } | SheetConfirmationRequiredResult> => {
  const { file } = await requireSheetFile(ctx, fileId, 'edit', 'sheet.delete')
  const payloadHash = hashPayload({ action: 'delete_sheet', fileId })
  if (ctx.agentId) {
    if (!options.confirmationId) return requestConfirmation(ctx, file, 'delete_sheet', payloadHash)
    await consumeMatchingConfirmation(ctx, fileId, 'delete_sheet', payloadHash, options.confirmationId)
  }
  await softDeleteDriveFile(fileId)
  await recordAudit(ctx, fileId, file.workspaceId, 'sheet.deleted', {
    name: file.name,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
  })
  return { status: 'deleted', fileId }
}

export const decideSheetConfirmation = async (
  approver: BaseActorContext,
  confirmationId: string,
  decision: 'approve' | 'reject',
): Promise<SheetConfirmationRecord> => {
  if (approver.agentId) throw new BaseServiceError('SHEET_FORBIDDEN', 'Only a human user can approve or reject confirmations', 403)
  const confirmation = await getSheetConfirmationById(confirmationId)
  if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
  const scopedApprover: BaseActorContext = { ...approver, scopeWorkspaceId: confirmation.workspaceId }
  const { file } = await requireSheetFile(scopedApprover, confirmation.fileId, 'edit', 'confirmation.decide')
  if (confirmation.status !== 'pending') throw new BaseServiceError('CONFIRMATION_NOT_PENDING', `Confirmation status is ${confirmation.status}`, 409)
  if (Date.parse(confirmation.expiresAt) <= Date.now()) throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
  const updated = await decideSheetConfirmationRow({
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

export const listSheetAuditEvents = async (ctx: BaseActorContext, fileId: string, limit = 100) => {
  await requireSheetFile(ctx, fileId, 'edit', 'sheet.audit_list')
  return listSheetAudit(fileId, limit)
}

export const listSheetConfirmations = async (ctx: BaseActorContext, fileId: string): Promise<SheetConfirmationRecord[]> => {
  await requireSheetFile(ctx, fileId, 'edit', 'sheet.confirmations_list')
  return listPendingSheetConfirmationsForFile(fileId)
}

export const listPendingSheetConfirmations = async (ctx: BaseActorContext): Promise<SheetPendingConfirmation[]> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('SHEET_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const rows = await listPendingSheetConfirmationsByScope(ctx.scopeWorkspaceId)
  const visible: SheetPendingConfirmation[] = []
  for (const confirmation of rows) {
    try {
      const { file } = await requireSheetFile(ctx, confirmation.fileId, 'edit', 'sheet.confirmations_list', { auditDenial: false })
      visible.push({ confirmation, fileName: file.name })
    } catch (error) {
      if (error instanceof BaseServiceError && (error.status === 403 || error.status === 404)) continue
      throw error
    }
  }
  return visible
}

export const isSheetConfirmationResult = (
  value: BaseSheetSnapshotRecord | SheetConfirmationRequiredResult,
): value is SheetConfirmationRequiredResult => value != null && 'status' in value && value.status === 'confirmation_required'
