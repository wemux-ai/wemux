// [INPUT]: Postgres better-auth verification table, clock, and mobile handoff service calls.
// [OUTPUT]: Singleton mobile auth handoff service backed by shared Postgres storage.
// [POS]: Server handoff persistence adapter; stores only hashes in namespaced verification rows so one-time consumption is atomic across nodes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { betterAuthVerifications } from '../storage/postgres/schema'
import {
  createMobileAuthHandoffService,
  type MobileAuthCodeRecord,
  type MobileAuthFlowRecord,
  type MobileAuthHandoffStore,
  type StoredMobileAuthValue,
} from './mobile-auth-handoff-core'

export * from './mobile-auth-handoff-core'

const FLOW_PREFIX = 'wemux:mobile-auth:flow:'
const CODE_PREFIX = 'wemux:mobile-auth:code:'

type SerializedStoredValue<T> = {
  value: T
  expiresAt: string
}

const serializeStoredValue = <T>(value: T, expiresAt: Date): string => JSON.stringify({
  value,
  expiresAt: expiresAt.toISOString(),
} satisfies SerializedStoredValue<T>)

const reviveStoredValue = <T>(raw: string): StoredMobileAuthValue<T> | null => {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedStoredValue<T>>
    if (!parsed || typeof parsed.expiresAt !== 'string' || parsed.value === undefined) return null
    const expiresAt = new Date(parsed.expiresAt)
    if (Number.isNaN(expiresAt.getTime())) return null
    return { value: parsed.value, expiresAt }
  } catch {
    return null
  }
}

const createPostgresMobileAuthHandoffStore = (): MobileAuthHandoffStore => {
  const put = async <T>(identifier: string, value: T, expiresAt: Date) => {
    const db = getDrizzleDb()
    const timestamp = new Date()
    await db.insert(betterAuthVerifications).values({
      id: randomUUID(),
      identifier,
      value: serializeStoredValue(value, expiresAt),
      expiresAt,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
  }

  const read = async <T>(identifier: string, at: Date): Promise<StoredMobileAuthValue<T> | null> => {
    const rows = await getDrizzleDb()
      .select({ value: betterAuthVerifications.value })
      .from(betterAuthVerifications)
      .where(and(
        eq(betterAuthVerifications.identifier, identifier),
        gt(betterAuthVerifications.expiresAt, at),
      ))
      .limit(1)
    const raw = rows[0]?.value
    return raw ? reviveStoredValue<T>(raw) : null
  }

  const consume = async <T>(identifier: string, at: Date): Promise<StoredMobileAuthValue<T> | null> => {
    const rows = await getDrizzleDb()
      .delete(betterAuthVerifications)
      .where(and(
        eq(betterAuthVerifications.identifier, identifier),
        gt(betterAuthVerifications.expiresAt, at),
      ))
      .returning({ value: betterAuthVerifications.value })
    const raw = rows[0]?.value
    return raw ? reviveStoredValue<T>(raw) : null
  }

  return {
    putFlow: (flowId, value, expiresAt) => put(`${FLOW_PREFIX}${flowId}`, value, expiresAt),
    readFlow: (flowId, at) => read<MobileAuthFlowRecord>(`${FLOW_PREFIX}${flowId}`, at),
    consumeFlow: (flowId, at) => consume<MobileAuthFlowRecord>(`${FLOW_PREFIX}${flowId}`, at),
    putCode: (codeHash, value, expiresAt) => put(`${CODE_PREFIX}${codeHash}`, value, expiresAt),
    consumeCode: (codeHash, at) => consume<MobileAuthCodeRecord>(`${CODE_PREFIX}${codeHash}`, at),
  }
}

export const mobileAuthHandoffService = createMobileAuthHandoffService(createPostgresMobileAuthHandoffStore())
