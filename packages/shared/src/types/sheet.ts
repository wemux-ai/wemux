// [INPUT]: None (shared type-only contracts).
// [OUTPUT]: Sheet MVP types (snapshot, versions, audit, agent confirmations).
// [POS]: Shared contracts for the sheet service, sheet.* MCP tools, HTTP routes and the web sheet page.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const SHEET_MIME_TYPE = 'application/vnd.wemux.sheet+json'

export type SheetCell = string | number | boolean | null

export interface SheetModel {
  name: string
  rows: SheetCell[][]
}

export interface SheetSummary {
  id: string
  name: string
  workspaceId: string | null
  parentId: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  version: number
}

export interface SheetVersionMeta {
  version: number
  updatedBy: string
  createdAt: string
  byteSize: number
}

export type SheetAuditAction =
  | 'sheet.created'
  | 'sheet.snapshot_saved'
  | 'sheet.imported'
  | 'sheet.renamed'
  | 'sheet.moved'
  | 'sheet.overwrite_requested'
  | 'sheet.import_requested'
  | 'sheet.restore_requested'
  | 'sheet.delete_requested'
  | 'sheet.deleted'
  | 'sheet.version_restored'
  | 'confirmation.approved'
  | 'confirmation.rejected'
  | 'access.denied'

export interface SheetAuditEventRecord {
  id: string
  workspaceId: string | null
  fileId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: SheetAuditAction
  summary: Record<string, unknown>
  createdAt: string
}

export type SheetConfirmationAction = 'overwrite_sheet' | 'import_sheet' | 'restore_sheet' | 'delete_sheet'

export interface SheetConfirmationRecord {
  id: string
  fileId: string
  workspaceId: string | null
  action: SheetConfirmationAction
  payloadHash: string
  requestedByType: 'user' | 'agent'
  requestedById: string
  requestedByAgentId: string | null
  status: 'pending' | 'approved' | 'rejected' | 'consumed'
  decidedBy: string | null
  decidedAt: string | null
  expiresAt: string
  createdAt: string
}

export interface SheetPendingConfirmation {
  confirmation: SheetConfirmationRecord
  fileName: string
}

export interface SheetConfirmationRequiredResult {
  status: 'confirmation_required'
  confirmationId: string
  action: SheetConfirmationAction
  fileId: string
  expiresAt: string
  message: string
}
