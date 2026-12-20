// [INPUT]: Computer registry persistence requests from the registry service and future desktop/lease services.
// [OUTPUT]: Typed records plus an async store interface and its composed Drizzle/Postgres implementation.
// [POS]: Storage entrypoint for computers, enrollments, desktop sessions/viewers, control leases, and audit logs.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerStore } from './computer-store-types'
import { createComputerBindingMethods } from './computer-store-bindings'
import { createComputerCoreMethods } from './computer-store-core'
import { createComputerDesktopMethods } from './computer-store-desktop'

export type {
  ComputerAuditCursor,
  ComputerAuditDraft,
  ComputerAuditLogRecord,
  ComputerBotBindingCreateResult,
  ComputerBotBindingRecord,
  ComputerBotBindingUpdateInput,
  ComputerControlLeaseRecord,
  ComputerDesktopSessionRecord,
  ComputerDesktopViewerRecord,
  ComputerEnrollmentRecord,
  ComputerLeaseAcquireInput,
  ComputerLeaseAcquireResult,
  ComputerLeaseReleaseInput,
  ComputerLeaseTakeoverInput,
  ComputerLeaseTakeoverResult,
  ComputerRecord,
  ComputerStore,
  ConsumeComputerEnrollmentResult,
} from './computer-store-types'
export { buildComputerAuditCursor, parseComputerAuditCursor } from './computer-store-types'

export const createPostgresComputerStore = (): ComputerStore => ({
  ...createComputerCoreMethods(),
  ...createComputerDesktopMethods(),
  ...createComputerBindingMethods(),
})

export const postgresComputerStore = createPostgresComputerStore()
