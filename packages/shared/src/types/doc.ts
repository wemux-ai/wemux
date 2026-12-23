// [INPUT]: None (shared type-only contracts).
// [OUTPUT]: Collaborative document MVP types (blocks, export, versions, audit, confirmations).
// [POS]: Shared contracts shared by server doc service, MCP doc.* tools, HTTP routes and the web document page.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type DocBlockType =
  | 'paragraph'
  | 'heading_1'
  | 'heading_2'
  | 'heading_3'
  | 'heading_4'
  | 'heading_5'
  | 'heading_6'
  | 'bullet_list_item'
  | 'numbered_list_item'
  | 'check_list_item'
  | 'toggle_list_item'
  | 'quote'
  | 'code'
  | 'divider'
  | 'image'
  | 'table'

export interface DocBlockInput {
  type: DocBlockType
  /** Plain text. For image this is the caption. Empty for divider and table. */
  text: string
  /** check_list_item only. */
  checked?: boolean
  /** image URL (http, https, or site-relative). */
  url?: string
  /** code block language tag. Omitted or "text" exports as a plain fence. */
  language?: string
  /** table cells, row-major. The first row is the header. */
  rows?: string[][]
}

export interface DocBlockRecord {
  id: string
  type: string
  text: string
  checked?: boolean
  url?: string
  language?: string
}

export interface DocContent {
  markdown: string
  plainText: string
  blocks: DocBlockRecord[]
}

export interface DocVersionRecord {
  version: number
  lastSeq: number
  createdAt: string
  sizeBytes: number
}

export type DocAuditAction =
  | 'doc.created'
  | 'doc.blocks_appended'
  | 'doc.blocks_replaced'
  | 'doc.renamed'
  | 'doc.moved'
  | 'doc.delete_requested'
  | 'doc.deleted'
  | 'doc.version_saved'
  | 'doc.version_restored'
  | 'confirmation.approved'
  | 'confirmation.rejected'
  | 'access.denied'

export interface DocAuditEventRecord {
  id: string
  workspaceId: string | null
  fileId: string
  actorType: 'user' | 'agent'
  actorId: string
  action: DocAuditAction
  summary: Record<string, unknown>
  createdAt: string
}

export type DocConfirmationAction = 'delete_doc'

export interface DocConfirmationRecord {
  id: string
  fileId: string
  workspaceId: string | null
  action: DocConfirmationAction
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

export interface DocPendingConfirmation {
  confirmation: DocConfirmationRecord
  fileName: string
}

export const DOC_MIME_TYPE = 'application/vnd.wemux.doc+json'
