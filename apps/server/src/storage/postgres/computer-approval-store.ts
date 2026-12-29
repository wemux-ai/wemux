// [INPUT]: Computer tool approval create/transition/query requests from computer-approval-service.
// [OUTPUT]: Typed persistent approval record contracts, atomic Postgres store methods, and row mapping.
// [POS]: A4 Postgres persistence boundary for pending/resolved Computer tool approvals.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { and, asc, desc, eq, lte, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'

import type {
  ComputerApprovalRequestRecord,
  ComputerApprovalRequestStatus,
  ComputerToolName,
} from '@shared/types'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { computerApprovalRequests } from './schema'

export type PersistedComputerApprovalRecord = ComputerApprovalRequestRecord & {
  status: ComputerApprovalRequestStatus
  updatedAt: string
  version: number
  promptRequestId?: string
  result?: Record<string, unknown>
  error?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

export type CreatePendingApprovalInput = {
  approvalId: string
  interactionId: string
  ownerUserId: string
  botId: string
  computerId: string
  sessionId?: string
  workspaceId?: string
  workspaceSessionId?: string
  promptRequestId?: string
  tool: ComputerToolName
  title: string
  prompt?: string
  reason: string
  argsSummary: Record<string, unknown>
  expiresAt: string
  createdAt: string
  updatedAt: string
  metadata?: Record<string, unknown>
}

export type CreatePendingApprovalResult =
  | { ok: true; record: PersistedComputerApprovalRecord }
  | { ok: false; reason: 'duplicate_pending' }

export type PendingApprovalTransitionTarget = Exclude<ComputerApprovalRequestStatus, 'pending'>

export type TransitionPendingApprovalInput = {
  approvalId: string
  to: PendingApprovalTransitionTarget
  resolvedAt: string
  resolvedBy?: string
  expectedOwnerUserId?: string
  expectedBotId?: string
  result?: Record<string, unknown>
  error?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

export type CancelPendingApprovalsInput = {
  botId?: string
  computerId?: string
  sessionId?: string
  resolvedAt: string
  resolvedBy?: string
  metadata?: Record<string, unknown>
}

export type ListPendingApprovalsInput = {
  ownerUserId?: string
  botId?: string
  computerId?: string
}

export interface ComputerApprovalStore {
  createPendingApproval(input: CreatePendingApprovalInput): Promise<CreatePendingApprovalResult>
  getApproval(approvalId: string): Promise<PersistedComputerApprovalRecord | null>
  getApprovalByInteractionId(interactionId: string): Promise<PersistedComputerApprovalRecord | null>
  hasPendingApprovalForBot(botId: string): Promise<boolean>
  listPendingApprovals(input?: ListPendingApprovalsInput): Promise<PersistedComputerApprovalRecord[]>
  listApprovalsForBotOwner(ownerUserId: string, botId: string, limit?: number): Promise<PersistedComputerApprovalRecord[]>
  transitionPendingApproval(input: TransitionPendingApprovalInput): Promise<PersistedComputerApprovalRecord | null>
  cancelPendingApprovals(input: CancelPendingApprovalsInput): Promise<PersistedComputerApprovalRecord[]>
  expireOverduePending(now: string): Promise<PersistedComputerApprovalRecord[]>
}

type ComputerApprovalRow = typeof computerApprovalRequests.$inferSelect

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const mapComputerApprovalRow = (row: ComputerApprovalRow): PersistedComputerApprovalRecord => ({
  approvalId: row.approvalId,
  interactionId: row.interactionId,
  ownerUserId: row.ownerUserId,
  botId: row.botId,
  computerId: row.computerId,
  ...(row.sessionId ? { sessionId: row.sessionId } : {}),
  ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
  ...(row.workspaceSessionId ? { workspaceSessionId: row.workspaceSessionId } : {}),
  ...(row.promptRequestId ? { promptRequestId: row.promptRequestId } : {}),
  tool: row.toolName,
  title: row.title,
  ...(row.prompt ? { prompt: row.prompt } : {}),
  reason: row.reason,
  argsSummary: row.argsSummaryJson ?? {},
  status: row.status,
  ...(row.resolvedBy ? { resolvedBy: row.resolvedBy } : {}),
  ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
  ...(row.resultJson ? { result: row.resultJson } : {}),
  ...(row.errorJson ? { error: row.errorJson } : {}),
  ...(row.metadataJson ? { metadata: row.metadataJson } : {}),
  expiresAt: row.expiresAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  version: row.version,
})

const buildPendingWhere = (input: ListPendingApprovalsInput | undefined) => {
  const filters = [eq(computerApprovalRequests.status, 'pending')]
  if (input?.ownerUserId) filters.push(eq(computerApprovalRequests.ownerUserId, input.ownerUserId))
  if (input?.botId) filters.push(eq(computerApprovalRequests.botId, input.botId))
  if (input?.computerId) filters.push(eq(computerApprovalRequests.computerId, input.computerId))
  return and(...filters)
}

const isUniqueViolationError = (error: unknown) => {
  if (!error || typeof error !== 'object') return false
  const direct = error as { code?: string; constraint?: string; message?: string }
  const cause = (error as { cause?: { code?: string; constraint?: string; message?: string } }).cause
  if (direct.code !== '23505' && cause?.code !== '23505') return false
  const detail = `${direct.constraint ?? ''} ${direct.message ?? ''} ${cause?.constraint ?? ''} ${cause?.message ?? ''}`
  // Pending-per-BOT unique index is the cross-instance concurrency guard; other unique keys are ID collisions.
  if (detail.includes('one_pending_per_bot')) return true
  return !detail.includes('computer_approval_requests_pkey') && !detail.includes('interaction_uq')
}

export const createPostgresComputerApprovalStore = (): ComputerApprovalStore => ({
  async createPendingApproval(input) {
    await ensurePostgresReady()
    try {
      const rows = await getDrizzleDb()
        .insert(computerApprovalRequests)
        .values({
          approvalId: input.approvalId,
          interactionId: input.interactionId,
          ownerUserId: input.ownerUserId,
          botId: input.botId,
          computerId: input.computerId,
          sessionId: input.sessionId ?? null,
          workspaceId: input.workspaceId ?? null,
          workspaceSessionId: input.workspaceSessionId ?? null,
          promptRequestId: input.promptRequestId ?? null,
          toolName: input.tool,
          title: input.title,
          prompt: input.prompt ?? null,
          reason: input.reason,
          argsSummaryJson: input.argsSummary,
          status: 'pending',
          metadataJson: input.metadata ?? null,
          expiresAt: input.expiresAt,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
          version: 1,
        })
        .returning()
      return { ok: true, record: clone(mapComputerApprovalRow(rows[0])) }
    } catch (error) {
      if (isUniqueViolationError(error)) {
        return { ok: false, reason: 'duplicate_pending' }
      }
      throw error
    }
  },

  async getApproval(approvalId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerApprovalRequests)
      .where(eq(computerApprovalRequests.approvalId, approvalId))
      .limit(1)
    return rows[0] ? clone(mapComputerApprovalRow(rows[0])) : null
  },

  async getApprovalByInteractionId(interactionId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerApprovalRequests)
      .where(eq(computerApprovalRequests.interactionId, interactionId))
      .limit(1)
    return rows[0] ? clone(mapComputerApprovalRow(rows[0])) : null
  },

  async hasPendingApprovalForBot(botId) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select({ approvalId: computerApprovalRequests.approvalId })
      .from(computerApprovalRequests)
      .where(and(
        eq(computerApprovalRequests.botId, botId),
        eq(computerApprovalRequests.status, 'pending'),
      ))
      .limit(1)
    return rows.length > 0
  },

  async listPendingApprovals(input) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .select()
      .from(computerApprovalRequests)
      .where(buildPendingWhere(input))
      .orderBy(asc(computerApprovalRequests.createdAt), asc(computerApprovalRequests.approvalId))
    return rows.map((row) => clone(mapComputerApprovalRow(row)))
  },

  async listApprovalsForBotOwner(ownerUserId, botId, limit = 200) {
    await ensurePostgresReady()
    const bounded = Math.max(1, Math.min(500, Math.floor(limit)))
    const rows = await getDrizzleDb()
      .select()
      .from(computerApprovalRequests)
      .where(and(
        eq(computerApprovalRequests.ownerUserId, ownerUserId),
        eq(computerApprovalRequests.botId, botId),
      ))
      .orderBy(desc(computerApprovalRequests.createdAt), desc(computerApprovalRequests.approvalId))
      .limit(bounded)
    return rows.map((row) => clone(mapComputerApprovalRow(row)))
  },

  async transitionPendingApproval(input) {
    await ensurePostgresReady()
    const filters = [
      eq(computerApprovalRequests.approvalId, input.approvalId),
      eq(computerApprovalRequests.status, 'pending'),
    ]
    if (input.expectedOwnerUserId) {
      filters.push(eq(computerApprovalRequests.ownerUserId, input.expectedOwnerUserId))
    }
    if (input.expectedBotId) {
      filters.push(eq(computerApprovalRequests.botId, input.expectedBotId))
    }
    const patch: PgUpdateSetSource<typeof computerApprovalRequests> = {
      status: input.to,
      resolvedBy: input.resolvedBy ?? null,
      resolvedAt: input.resolvedAt,
      updatedAt: input.resolvedAt,
      version: sql`${computerApprovalRequests.version} + 1`,
      ...(input.result !== undefined ? { resultJson: input.result } : {}),
      ...(input.error !== undefined ? { errorJson: input.error } : {}),
      ...(input.metadata !== undefined ? { metadataJson: input.metadata } : {}),
    }
    const rows = await getDrizzleDb()
      .update(computerApprovalRequests)
      .set(patch)
      .where(and(...filters))
      .returning()
    return rows[0] ? clone(mapComputerApprovalRow(rows[0])) : null
  },

  async cancelPendingApprovals(input) {
    if (!input.botId && !input.computerId && !input.sessionId) return []
    await ensurePostgresReady()
    const filters = [eq(computerApprovalRequests.status, 'pending')]
    if (input.botId) filters.push(eq(computerApprovalRequests.botId, input.botId))
    if (input.computerId) filters.push(eq(computerApprovalRequests.computerId, input.computerId))
    if (input.sessionId) filters.push(eq(computerApprovalRequests.sessionId, input.sessionId))
    const patch: PgUpdateSetSource<typeof computerApprovalRequests> = {
      status: 'canceled',
      resolvedBy: input.resolvedBy ?? 'system',
      resolvedAt: input.resolvedAt,
      updatedAt: input.resolvedAt,
      version: sql`${computerApprovalRequests.version} + 1`,
      ...(input.metadata !== undefined ? { metadataJson: input.metadata } : {}),
    }
    const rows = await getDrizzleDb()
      .update(computerApprovalRequests)
      .set(patch)
      .where(and(...filters))
      .returning()
    return rows
      .map((row) => clone(mapComputerApprovalRow(row)))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.approvalId.localeCompare(right.approvalId))
  },

  async expireOverduePending(now) {
    await ensurePostgresReady()
    const rows = await getDrizzleDb()
      .update(computerApprovalRequests)
      .set({
        status: 'expired',
        resolvedBy: 'system',
        resolvedAt: now,
        updatedAt: now,
        version: sql`${computerApprovalRequests.version} + 1`,
      })
      .where(and(
        eq(computerApprovalRequests.status, 'pending'),
        lte(computerApprovalRequests.expiresAt, now),
      ))
      .returning()
    return rows
      .map((row) => clone(mapComputerApprovalRow(row)))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.approvalId.localeCompare(right.approvalId))
  },
})

export const postgresComputerApprovalStore = createPostgresComputerApprovalStore()
