// [INPUT]: None (shared type-only contracts).
// [OUTPUT]: Lightweight base (Airtable-like table) records, fields, views, audit, and confirmation shapes for T-87.
// [POS]: Shared domain types for the base MVP; consumed by Drizzle schema, server service, MCP tools, and web UI.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type BaseFieldType =
  | 'text'
  | 'number'
  | 'select'
  | 'multi_select'
  | 'date'
  | 'user'
  | 'duration'
  | 'checkbox'
  | 'url'

export const BASE_MIME_TYPE = 'application/vnd.wemux.base+json'

export const BASE_FIELD_TYPES: BaseFieldType[] = [
  'text',
  'number',
  'select',
  'multi_select',
  'date',
  'user',
  'duration',
  'checkbox',
  'url',
]

export interface BaseFieldOption {
  label: string
  value: string
  color?: string
}

export interface BaseTableRecord {
  id: string
  driveFileId: string
  workspaceId: string | null
  title: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface BaseFieldRecord {
  id: string
  baseId: string
  key: string
  name: string
  type: BaseFieldType
  options: BaseFieldOption[]
  required: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface BaseRecordRecord {
  id: string
  baseId: string
  values: Record<string, unknown>
  version: number
  createdBy: string
  updatedBy: string
  createdAt: string
  updatedAt: string
}

export type BaseViewType = 'grid'

export type BaseFilterOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'gt'
  | 'lt'
  | 'is_empty'
  | 'is_not_empty'

export interface BaseFilterCondition {
  fieldKey: string
  operator: BaseFilterOperator
  value?: unknown
}

export interface BaseSortRule {
  fieldKey: string
  direction: 'asc' | 'desc'
}

export interface BaseViewConfig {
  filter?: {
    conjunction: 'and' | 'or'
    conditions: BaseFilterCondition[]
  }
  sort?: BaseSortRule[]
  hiddenFieldKeys?: string[]
}

export interface BaseViewRecord {
  id: string
  baseId: string
  name: string
  type: BaseViewType
  config: BaseViewConfig
  sortOrder: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type BaseAuditAction =
  | 'base.created'
  | 'field.created'
  | 'field.updated'
  | 'field.deleted'
  | 'view.created'
  | 'record.created'
  | 'record.updated'
  | 'record.replaced'
  | 'record.delete_requested'
  | 'record.replace_requested'
  | 'record.deleted'
  | 'base.imported'
  | 'base.renamed'
  | 'base.moved'
  | 'base.delete_requested'
  | 'base.deleted'
  | 'confirmation.approved'
  | 'confirmation.rejected'
  | 'access.denied'

export interface BaseAuditEventRecord {
  id: string
  workspaceId: string | null
  baseId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: BaseAuditAction
  targetType: string
  targetId: string
  summary: Record<string, unknown>
  createdAt: string
}

export type BaseConfirmationAction = 'delete_record' | 'replace_record' | 'delete_base'
export type BaseConfirmationStatus = 'pending' | 'approved' | 'rejected' | 'consumed'

export interface BaseConfirmationRecord {
  id: string
  baseId: string
  workspaceId: string | null
  action: BaseConfirmationAction
  targetType: 'record' | 'base'
  targetId: string
  payloadHash: string
  requestedByType: 'user' | 'agent'
  requestedById: string
  requestedByAgentId: string | null
  status: BaseConfirmationStatus
  decidedBy: string | null
  decidedAt: string | null
  expiresAt: string
  createdAt: string
}

export interface BasePendingConfirmation {
  confirmation: BaseConfirmationRecord
  fileName: string
  driveFileId: string
}

export interface BaseSheetSnapshotRecord {
  driveFileId: string
  workspaceId: string | null
  version: number
  snapshotJson: Record<string, unknown>
  updatedBy: string
  updatedAt: string
}
