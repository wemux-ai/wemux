// [INPUT]: Persisted Bot placement snapshots, work items, approvals, audit logs, and pagination cursors.
// [OUTPUT]: Bot-scoped projection DTOs for work-items, approvals, and audit queries (A3).
// [POS]: Read-only BOT attribution contracts; projection views never duplicate source truth.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { BotWorkItemKind } from './bot'
import type {
  BotPlacementSnapshot,
  BotWorkItemEntry,
  BotPlacementSource,
  BotTarget,
  PlacementResolvedNode,
} from './bot-placement'


export interface BotWorkItemProjection {
  id: string
  botId: string
  entry: BotWorkItemEntry
  kind: BotWorkItemKind | string
  title: string
  status: string
  placement: BotPlacementSnapshot | null
  target: BotTarget | null
  resolvedNode: PlacementResolvedNode | null
  placementSource: BotPlacementSource | null
  executorNodeId: string | null
  workspaceId?: string
  workspaceSessionId?: string
  taskId?: string
  conversationId?: string
  createdAt: string
  updatedAt?: string
  startedAt?: string
  completedAt?: string
}

export type BotApprovalProjectionKind = 'computer-approval' | 'approval-request'

export interface BotApprovalProjection {
  id: string
  botId: string
  kind: BotApprovalProjectionKind
  status: string
  title: string
  computerId?: string
  tool?: string
  riskLevel?: string
  sessionId?: string
  workspaceId?: string
  workspaceSessionId?: string
  createdAt: string
  updatedAt?: string
  expiresAt?: string
  detail?: Record<string, unknown>
}

export type BotAuditProjectionKind = 'placement' | 'computer' | 'audit'

export interface BotAuditProjection {
  id: string
  botId?: string
  kind: BotAuditProjectionKind
  eventType: string
  actorType: string
  actorId?: string
  status?: 'resolved' | 'denied'
  placement?: BotPlacementSnapshot | null
  entry?: BotWorkItemEntry
  workItemKind?: BotWorkItemKind
  workItemId?: string
  errorCode?: string
  message?: string
  computerId?: string
  workspaceId?: string
  workspaceSessionId?: string
  taskId?: string
  conversationId?: string
  channelBindingId?: string
  payload?: Record<string, unknown>
  createdAt: string
}

export interface BotProjectionPage<T> {
  items: T[]
  limit: number
  hasMore: boolean
  nextCursor?: string
}
