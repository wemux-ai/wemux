// [INPUT]: Organization ids and normalized runtime placement targets from @shared/runtime-placement.
// [OUTPUT]: Collab workspace default runtime target record read/write backed by Drizzle.
// [POS]: Persistence boundary for collab_workspaces.default_runtime_* columns.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { eq } from 'drizzle-orm'
import {
  runtimeTargetFromStoredParts,
  runtimeTargetStoredParts,
  type RuntimePlacementTarget,
} from '@shared/runtime-placement'
import { getDrizzleDb } from './drizzle-db'
import { collabWorkspaces } from './schema-core'

export interface WorkspaceRuntimeTargetRecord {
  workspaceId: string
  target: RuntimePlacementTarget | null
  updatedByUserId?: string
  updatedAt?: string
}

export interface WorkspaceRuntimeTargetStore {
  read(workspaceId: string): Promise<WorkspaceRuntimeTargetRecord | null>
  write(input: {
    workspaceId: string
    target: RuntimePlacementTarget | null
    updatedByUserId: string
    updatedAt: string
  }): Promise<boolean>
}

export const readWorkspaceRuntimeTarget = async (
  workspaceId: string,
): Promise<WorkspaceRuntimeTargetRecord | null> => {
  const normalizedWorkspaceId = workspaceId.trim()
  if (!normalizedWorkspaceId) {
    return null
  }
  const [row] = await getDrizzleDb()
    .select({
      id: collabWorkspaces.id,
      kind: collabWorkspaces.defaultRuntimeKind,
      targetId: collabWorkspaces.defaultRuntimeId,
      updatedByUserId: collabWorkspaces.defaultRuntimeUpdatedBy,
      updatedAt: collabWorkspaces.defaultRuntimeUpdatedAt,
    })
    .from(collabWorkspaces)
    .where(eq(collabWorkspaces.id, normalizedWorkspaceId))
    .limit(1)
  if (!row) {
    return null
  }
  return {
    workspaceId: row.id,
    target: runtimeTargetFromStoredParts(row.kind, row.targetId),
    ...(row.updatedByUserId ? { updatedByUserId: row.updatedByUserId } : {}),
    ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
  }
}

export const writeWorkspaceRuntimeTarget = async (input: {
  workspaceId: string
  target: RuntimePlacementTarget | null
  updatedByUserId: string
  updatedAt: string
}): Promise<boolean> => {
  const normalizedWorkspaceId = input.workspaceId.trim()
  if (!normalizedWorkspaceId) {
    return false
  }
  const parts = runtimeTargetStoredParts(input.target)
  const rows = await getDrizzleDb()
    .update(collabWorkspaces)
    .set({
      defaultRuntimeKind: parts.kind,
      defaultRuntimeId: parts.targetId,
      defaultRuntimeUpdatedBy: input.updatedByUserId,
      defaultRuntimeUpdatedAt: input.updatedAt,
    })
    .where(eq(collabWorkspaces.id, normalizedWorkspaceId))
    .returning({ id: collabWorkspaces.id })
  return rows.length > 0
}

export const postgresWorkspaceRuntimeTargetStore: WorkspaceRuntimeTargetStore = {
  read: readWorkspaceRuntimeTarget,
  write: writeWorkspaceRuntimeTarget,
}
