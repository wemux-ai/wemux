// [INPUT]: Authenticated actor context + Drive-hosted sheet file id + Univer snapshot JSON.
// [OUTPUT]: Drive ACL-checked load/save of sheet snapshots (sheet_snapshots) and sheet file creation helper.
// [POS]: Server service for T-87 phase 0 sheets verification (persistence only; editor runs client-side with Univer OSS core).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { BaseSheetSnapshotRecord } from '@shared/types'
import { isWorkspaceMember } from '../repositories/workspace'
import { hasRoleLevel, resolveEffectiveRole } from '../repositories/drive-store'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { driveFiles, sheetSnapshots } from '../storage/postgres/schema-core'
import { BaseServiceError, type BaseActorContext, type BaseRequiredRole } from './base-service'

export const SHEET_MIME_TYPE = 'application/vnd.wemux.sheet+json'
const nowIso = () => new Date().toISOString()

export const createSheetFile = async (input: { userId: string; workspaceId: string | null; name: string }) => {
  const now = nowIso()
  const record = {
    id: randomUUID(),
    workspaceId: input.workspaceId,
    parentId: null,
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
