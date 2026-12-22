// [INPUT]: Authenticated actor context (user, optional agent, current workspace scope) + base inputs.
// [OUTPUT]: Lightweight base CRUD, Drive ACL + workspace isolation checks, audit trail, and agent delete/overwrite confirmation flow.
// [POS]: Business layer for T-87 phase 0 base prototype; shared by HTTP routes and MCP tools (no bypass path).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHash, randomUUID } from 'node:crypto'
import type {
  BaseConfirmationRecord,
  BaseFieldOption,
  BaseFieldRecord,
  BaseFieldType,
  BaseRecordRecord,
  BaseSortRule,
  BaseTableRecord,
  BaseViewConfig,
  BaseViewRecord,
} from '@shared/types'
import { BASE_FIELD_TYPES } from '@shared/types'
import { isWorkspaceMember } from '../repositories/workspace'
import {
  hasRoleLevel,
  resolveEffectiveRole,
} from '../repositories/drive-store'
import {
  appendBaseAudit,
  consumeBaseConfirmation,
  decideBaseConfirmation as decideBaseConfirmationRow,
  deleteBaseRecord as deleteBaseRecordRow,
  getBaseById,
  getBaseConfirmationById,
  getBaseRecordById,
  insertBase,
  insertBaseConfirmation,
  insertBaseField,
  insertBaseRecord,
  insertBaseView,
  listBaseAudit,
  listBaseFields,
  listBaseRecords,
  listBasesByScope,
  listBaseViews,
  touchBase,
  updateBaseRecord as updateBaseRecordRow,
} from '../repositories/base-store'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { driveFiles } from '../storage/postgres/schema-core'

export const BASE_MIME_TYPE = 'application/vnd.wemux.base+json'
const CONFIRMATION_TTL_MS = 15 * 60 * 1000
const nowIso = () => new Date().toISOString()

export type BaseErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 422 | 500

export class BaseServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: BaseErrorStatus = 400,
  ) {
    super(`${code}: ${message}`)
    this.name = 'BaseServiceError'
  }
}

export interface BaseActorContext {
  /** Acting user id (owner of the session; MCP always acts for a user). */
  userId: string
  /** Runtime agent id when called by an Agent through MCP; absent for direct human calls. */
  agentId?: string
  /** Current workspace scope; null = personal space. Data is isolated per scope. */
  scopeWorkspaceId: string | null
}

export type BaseRequiredRole = 'read' | 'edit' | 'manage'

export interface BaseFieldInput {
  key: string
  name: string
  type: BaseFieldType
  options?: BaseFieldOption[]
  required?: boolean
}

export interface BaseViewInput {
  name: string
  config?: BaseViewConfig
}

export interface BaseQueryOptions {
  page?: number
  pageSize?: number
  viewId?: string
  filter?: BaseViewConfig['filter']
  sort?: BaseSortRule[]
}

const actorOf = (ctx: BaseActorContext): { type: 'user' | 'agent'; id: string } =>
  ctx.agentId
    ? { type: 'agent', id: ctx.agentId }
    : { type: 'user', id: ctx.userId }

const recordAudit = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  action: Parameters<typeof appendBaseAudit>[0]['action'],
  targetType: string,
  targetId: string,
  summary: Record<string, unknown> = {},
) => {
  const actor = actorOf(ctx)
  await appendBaseAudit({
    workspaceId: base.workspaceId,
    baseId: base.id,
    actorType: actor.type,
    actorId: actor.id,
    action,
    targetType,
    targetId,
    summary,
  })
}

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
  return `{${entries.join(',')}}`
}

const hashConfirmationPayload = (payload: unknown): string =>
  createHash('sha256').update(stableStringify(payload)).digest('hex')

/**
 * Authorization gate for every base operation:
 * 1. Workspace isolation: the base must live in the caller's current workspace scope.
 * 2. Workspace membership for workspace-owned bases.
 * 3. Drive file permission via `drive_file_permissions` (+ creator ancestor rules).
 */
const requireBaseAccess = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  required: BaseRequiredRole,
  action: string,
): Promise<void> => {
  if (base.workspaceId !== ctx.scopeWorkspaceId) {
    // Cross-workspace / cross-scope access is rejected without leaking existence details.
    if (base.workspaceId) {
      await recordAudit(ctx, base, 'access.denied', 'base', base.id, {
        action,
        required,
        reason: 'scope_mismatch',
        callerScopeWorkspaceId: ctx.scopeWorkspaceId,
      })
    }
    throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found in current workspace scope', 404)
  }
  if (base.workspaceId && !(await isWorkspaceMember(base.workspaceId, ctx.userId))) {
    await recordAudit(ctx, base, 'access.denied', 'base', base.id, {
      action,
      required,
      reason: 'not_workspace_member',
    })
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role, target } = await resolveEffectiveRole(base.driveFileId, ctx.userId, ctx.agentId)
  if (!target || !hasRoleLevel(role, required)) {
    await recordAudit(ctx, base, 'access.denied', 'base', base.id, {
      action,
      required,
      reason: 'insufficient_drive_role',
      role,
    })
    throw new BaseServiceError('BASE_FORBIDDEN', `Missing Drive '${required}' permission on this base`, 403)
  }
}

const requireBase = async (ctx: BaseActorContext, baseId: string, required: BaseRequiredRole, action: string) => {
  const base = await getBaseById(baseId)
  if (!base) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  await requireBaseAccess(ctx, base, required, action)
  return base
}

// ---------- field / value validation ----------

const FIELD_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

const normalizeFieldOptions = (options: BaseFieldOption[] | undefined): BaseFieldOption[] => {
  if (!options) return []
  const seen = new Set<string>()
  return options.map((option) => {
    const value = String(option.value ?? '').trim()
    const label = String(option.label ?? value).trim()
    if (!value || !label) throw new BaseServiceError('INVALID_FIELD_OPTIONS', 'Option value and label are required')
    if (seen.has(value)) throw new BaseServiceError('INVALID_FIELD_OPTIONS', `Duplicate option value: ${value}`)
    seen.add(value)
    return { value, label, ...(option.color ? { color: option.color } : {}) }
  })
}

const assertFieldDefinition = (input: BaseFieldInput) => {
  if (!FIELD_KEY_PATTERN.test(input.key)) {
    throw new BaseServiceError('INVALID_FIELD_KEY', `Invalid field key: ${input.key}`)
  }
  if (!BASE_FIELD_TYPES.includes(input.type)) {
    throw new BaseServiceError('INVALID_FIELD_TYPE', `Unsupported field type: ${String(input.type)}`)
  }
  const name = input.name?.trim()
  if (!name) throw new BaseServiceError('INVALID_FIELD_NAME', 'Field name is required')
  return { ...input, name, options: normalizeFieldOptions(input.options) }
}

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0)

const fieldOptionsOf = (field: BaseFieldRecord): BaseFieldOption[] => field.options ?? []

const validateFieldValue = (field: BaseFieldRecord, value: unknown): unknown => {
  if (value === null || value === undefined) return null
  switch (field.type) {
    case 'text':
    case 'user':
      if (typeof value !== 'string') throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a string`)
      return value
    case 'url': {
      if (typeof value !== 'string') throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a URL string`)
      try {
        const parsed = new URL(value)
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol')
      } catch {
        throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be an http(s) URL`)
      }
      return value
    }
    case 'number':
    case 'duration':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a finite number`)
      }
      return value
    case 'checkbox':
      if (typeof value !== 'boolean') throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a boolean`)
      return value
    case 'date':
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be an ISO date string`)
      }
      return value
    case 'select': {
      if (typeof value !== 'string') throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a string`)
      const options = fieldOptionsOf(field)
      if (options.length > 0 && !options.some((option) => option.value === value)) {
        throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must match one of its option values`)
      }
      return value
    }
    case 'multi_select': {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be an array of strings`)
      }
      const options = fieldOptionsOf(field)
      if (options.length > 0) {
        for (const item of value as string[]) {
          if (!options.some((option) => option.value === item)) {
            throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} contains an unknown option: ${item}`)
          }
        }
      }
      return [...new Set(value as string[])]
    }
    default:
      throw new BaseServiceError('INVALID_FIELD_TYPE', `Unsupported field type: ${String(field.type)}`)
  }
}

const validateRecordValues = (
  fields: BaseFieldRecord[],
  rawValues: Record<string, unknown>,
  mode: 'create' | 'patch' | 'replace',
): Record<string, unknown> => {
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    throw new BaseServiceError('INVALID_RECORD_VALUES', 'values must be an object')
  }
  const byKey = new Map(fields.map((field) => [field.key, field]))
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(rawValues)) {
    if (!byKey.has(key)) {
      throw new BaseServiceError('UNKNOWN_FIELD', `Unknown field key: ${key}`)
    }
  }
  for (const field of fields) {
    const provided = Object.prototype.hasOwnProperty.call(rawValues, field.key)
    if (!provided) {
      if (mode !== 'patch' && field.required) {
        throw new BaseServiceError('REQUIRED_FIELD_MISSING', `Missing required field: ${field.key}`)
      }
      continue
    }
    const value = validateFieldValue(field, rawValues[field.key])
    if (field.required && isBlank(value)) {
      throw new BaseServiceError('REQUIRED_FIELD_MISSING', `Field ${field.key} is required`)
    }
    result[field.key] = value
  }
  return result
}

// ---------- view filter / sort ----------

const compareValues = (a: unknown, b: unknown): number => {
  if (a === b) return 0
  if (a === null || a === undefined) return 1
  if (b === null || b === undefined) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return String(a).localeCompare(String(b))
}

const matchesCondition = (record: BaseRecordRecord, condition: NonNullable<BaseViewConfig['filter']>['conditions'][number]): boolean => {
  const value = record.values[condition.fieldKey]
  switch (condition.operator) {
    case 'eq': return value === condition.value
    case 'neq': return value !== condition.value
    case 'contains':
      if (Array.isArray(value)) return value.includes(condition.value)
      return typeof value === 'string' && typeof condition.value === 'string' && value.includes(condition.value)
    case 'gt': return compareValues(value, condition.value) > 0
    case 'lt': return compareValues(value, condition.value) < 0
    case 'is_empty': return isBlank(value)
    case 'is_not_empty': return !isBlank(value)
    default: return true
  }
}

export const applyViewToRecords = ($records: BaseRecordRecord[], config: BaseViewConfig): BaseRecordRecord[] => {
  let records = [...$records]
  const conditions = config.filter?.conditions ?? []
  if (conditions.length > 0) {
    const conjunction = config.filter?.conjunction ?? 'and'
    records = records.filter((record) => conjunction === 'and'
      ? conditions.every((condition) => matchesCondition(record, condition))
      : conditions.some((condition) => matchesCondition(record, condition)))
  }
  const sortRules = config.sort ?? []
  if (sortRules.length > 0) {
    records.sort((a, b) => {
      for (const rule of sortRules) {
        const compared = compareValues(a.values[rule.fieldKey], b.values[rule.fieldKey])
        if (compared !== 0) return rule.direction === 'desc' ? -compared : compared
      }
      return 0
    })
  }
  return records
}

// ---------- base / field / view operations ----------

export const createBase = async (
  ctx: BaseActorContext,
  input: { title: string; fields?: BaseFieldInput[] },
): Promise<{ base: BaseTableRecord; fields: BaseFieldRecord[]; views: BaseViewRecord[] }> => {
  const title = input.title?.trim()
  if (!title) throw new BaseServiceError('INVALID_TITLE', 'Base title is required')
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const fieldInputs = (input.fields ?? []).map(assertFieldDefinition)
  const seenKeys = new Set<string>()
  for (const field of fieldInputs) {
    if (seenKeys.has(field.key)) throw new BaseServiceError('DUPLICATE_FIELD_KEY', `Duplicate field key: ${field.key}`)
    seenKeys.add(field.key)
  }
  const now = nowIso()
  const baseId = randomUUID()
  const driveFileId = randomUUID()
  await getDrizzleDb().insert(driveFiles).values({
    id: driveFileId,
    workspaceId: ctx.scopeWorkspaceId,
    parentId: null,
    name: title,
    fileType: 'file',
    mimeType: BASE_MIME_TYPE,
    sizeBytes: 0,
    s3Key: null,
    thumbnailS3Key: null,
    contentType: 'document',
    searchText: title,
    version: 1,
    visibility: 'team',
    deletedAt: null,
    createdBy: ctx.userId,
    createdAt: now,
    updatedAt: now,
  })
  const base = await insertBase({
    id: baseId,
    driveFileId,
    workspaceId: ctx.scopeWorkspaceId,
    title,
    createdBy: ctx.userId,
  })
  const fields: BaseFieldRecord[] = []
  for (const [index, field] of fieldInputs.entries()) {
    fields.push(await insertBaseField({ ...field, baseId, sortOrder: index }))
  }
  const views: BaseViewRecord[] = [
    await insertBaseView({ baseId, name: 'Grid', config: {}, sortOrder: 0, createdBy: ctx.userId }),
  ]
  await recordAudit(ctx, base, 'base.created', 'base', baseId, { title, fieldKeys: fields.map((field) => field.key) })
  return { base, fields, views }
}

export const addBaseField = async (ctx: BaseActorContext, baseId: string, input: BaseFieldInput): Promise<BaseFieldRecord> => {
  const definition = assertFieldDefinition(input)
  const base = await requireBase(ctx, baseId, 'edit', 'field.create')
  const existing = await listBaseFields(baseId)
  if (existing.some((field) => field.key === definition.key)) {
    throw new BaseServiceError('DUPLICATE_FIELD_KEY', `Field key already exists: ${definition.key}`, 409)
  }
  let field: BaseFieldRecord
  try {
    field = await insertBaseField({
      ...definition,
      baseId,
      sortOrder: existing.length,
    })
  } catch (error) {
    if (typeof error === 'object' && error && (error as { code?: string }).code === '23505') {
      throw new BaseServiceError('DUPLICATE_FIELD_KEY', `Field key already exists: ${definition.key}`, 409)
    }
    throw error
  }
  await touchBase(baseId)
  await recordAudit(ctx, base, 'field.created', 'field', field.id, {
    key: field.key,
    type: field.type,
    required: field.required,
  })
  return field
}

export const createBaseView = async (ctx: BaseActorContext, baseId: string, input: BaseViewInput): Promise<BaseViewRecord> => {
  const base = await requireBase(ctx, baseId, 'edit', 'view.create')
  const name = input.name?.trim()
  if (!name) throw new BaseServiceError('INVALID_VIEW_NAME', 'View name is required')
  const fields = await listBaseFields(baseId)
  const fieldKeys = new Set(fields.map((field) => field.key))
  const conditions = input.config?.filter?.conditions ?? []
  for (const condition of conditions) {
    if (!fieldKeys.has(condition.fieldKey)) {
      throw new BaseServiceError('UNKNOWN_FIELD', `Filter references unknown field: ${condition.fieldKey}`)
    }
  }
  for (const rule of input.config?.sort ?? []) {
    if (!fieldKeys.has(rule.fieldKey)) {
      throw new BaseServiceError('UNKNOWN_FIELD', `Sort references unknown field: ${rule.fieldKey}`)
    }
    if (!['asc', 'desc'].includes(rule.direction)) {
      throw new BaseServiceError('INVALID_SORT', 'Sort direction must be asc or desc')
    }
  }
  const views = await listBaseViews(baseId)
  const view = await insertBaseView({
    baseId,
    name,
    config: input.config ?? {},
    sortOrder: views.length,
    createdBy: ctx.userId,
  })
  await touchBase(baseId)
  await recordAudit(ctx, base, 'view.created', 'view', view.id, { name, config: view.config })
  return view
}

export const describeBase = async (ctx: BaseActorContext, baseId: string) => {
  const base = await requireBase(ctx, baseId, 'read', 'base.describe')
  const [fields, views] = await Promise.all([listBaseFields(baseId), listBaseViews(baseId)])
  return { base, fields, views }
}

export const listBases = async (ctx: BaseActorContext): Promise<BaseTableRecord[]> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const rows = await listBasesByScope(ctx.scopeWorkspaceId, ctx.userId)
  const visible: BaseTableRecord[] = []
  for (const base of rows) {
    const { role } = await resolveEffectiveRole(base.driveFileId, ctx.userId, ctx.agentId)
    if (hasRoleLevel(role, 'read')) visible.push(base)
  }
  return visible
}

// ---------- record operations ----------

export const queryBaseRecords = async (
  ctx: BaseActorContext,
  baseId: string,
  options: BaseQueryOptions = {},
): Promise<{ records: BaseRecordRecord[]; total: number; page: number; pageSize: number; viewId?: string }> => {
  await requireBase(ctx, baseId, 'read', 'record.query')
  const fields = await listBaseFields(baseId)
  const page = Math.max(1, Math.floor(options.page ?? 1))
  const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize ?? 20)))
  const views = await listBaseViews(baseId)
  let config: BaseViewConfig = {}
  if (options.viewId) {
    const view = views.find((item) => item.id === options.viewId)
    if (!view) throw new BaseServiceError('VIEW_NOT_FOUND', 'View not found', 404)
    config = { ...view.config }
  }
  if (options.filter) config = { ...config, filter: options.filter }
  if (options.sort) config = { ...config, sort: options.sort }
  for (const condition of config.filter?.conditions ?? []) {
    if (!fields.some((field) => field.key === condition.fieldKey)) {
      throw new BaseServiceError('UNKNOWN_FIELD', `Filter references unknown field: ${condition.fieldKey}`)
    }
  }
  for (const rule of config.sort ?? []) {
    if (!fields.some((field) => field.key === rule.fieldKey)) {
      throw new BaseServiceError('UNKNOWN_FIELD', `Sort references unknown field: ${rule.fieldKey}`)
    }
  }
  const all = await listBaseRecords(baseId)
  const filtered = applyViewToRecords(all, config)
  const start = (page - 1) * pageSize
  return {
    records: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
    ...(options.viewId ? { viewId: options.viewId } : {}),
  }
}

export const createBaseRecord = async (
  ctx: BaseActorContext,
  baseId: string,
  values: Record<string, unknown>,
): Promise<BaseRecordRecord> => {
  const base = await requireBase(ctx, baseId, 'edit', 'record.create')
  const fields = await listBaseFields(baseId)
  const validated = validateRecordValues(fields, values, 'create')
  const record = await insertBaseRecord({ baseId, values: validated, actorId: actorOf(ctx).id })
  await touchBase(baseId)
  await recordAudit(ctx, base, 'record.created', 'record', record.id, {
    version: record.version,
    values: record.values,
  })
  return record
}

export const updateBaseRecord = async (
  ctx: BaseActorContext,
  baseId: string,
  recordId: string,
  patch: Record<string, unknown>,
  options: { expectedVersion?: number } = {},
): Promise<BaseRecordRecord> => {
  const base = await requireBase(ctx, baseId, 'edit', 'record.update')
  const existing = await getBaseRecordById(baseId, recordId)
  if (!existing) throw new BaseServiceError('RECORD_NOT_FOUND', 'Record not found', 404)
  if (options.expectedVersion !== undefined && options.expectedVersion !== existing.version) {
    throw new BaseServiceError('VERSION_CONFLICT', `Expected version ${options.expectedVersion}, current ${existing.version}`, 409)
  }
  const fields = await listBaseFields(baseId)
  const validatedPatch = validateRecordValues(fields, patch, 'patch')
  const merged = { ...existing.values, ...validatedPatch }
  const updated = await updateBaseRecordRow({
    baseId,
    recordId,
    values: merged,
    actorId: actorOf(ctx).id,
    expectedVersion: existing.version,
  })
  if (!updated) throw new BaseServiceError('VERSION_CONFLICT', 'Record changed concurrently; retry with latest version', 409)
  await touchBase(baseId)
  const before: Record<string, unknown> = {}
  for (const key of Object.keys(validatedPatch)) before[key] = existing.values[key] ?? null
  await recordAudit(ctx, base, 'record.updated', 'record', recordId, {
    before,
    after: validatedPatch,
    version: updated.version,
  })
  return updated
}

export type ConfirmationRequiredResult = {
  status: 'confirmation_required'
  confirmationId: string
  action: 'delete_record' | 'replace_record'
  baseId: string
  recordId: string
  expiresAt: string
  message: string
}

const requestConfirmation = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  action: 'delete_record' | 'replace_record',
  recordId: string,
  payloadHash: string,
): Promise<ConfirmationRequiredResult> => {
  const actor = actorOf(ctx)
  const confirmation = await insertBaseConfirmation({
    baseId: base.id,
    workspaceId: base.workspaceId,
    action,
    targetId: recordId,
    payloadHash,
    requestedByType: actor.type,
    requestedById: ctx.userId,
    requestedByAgentId: ctx.agentId ?? null,
    expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString(),
  })
  await recordAudit(
    ctx,
    base,
    action === 'delete_record' ? 'record.delete_requested' : 'record.replace_requested',
    'record',
    recordId,
    { confirmationId: confirmation.id, action, expiresAt: confirmation.expiresAt },
  )
  return {
    status: 'confirmation_required',
    confirmationId: confirmation.id,
    action,
    baseId: base.id,
    recordId,
    expiresAt: confirmation.expiresAt,
    message: 'Destructive Agent operation requires human confirmation before it can run.',
  }
}

const assertApprovedConfirmation = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  confirmationId: string,
  action: 'delete_record' | 'replace_record',
  recordId: string,
  payloadHash: string,
): Promise<BaseConfirmationRecord> => {
  const confirmation = await getBaseConfirmationById(confirmationId)
  if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
  const sameRequest =
    confirmation.baseId === base.id &&
    confirmation.action === action &&
    confirmation.targetId === recordId &&
    confirmation.requestedByType === 'agent' &&
    confirmation.requestedByAgentId === (ctx.agentId ?? null) &&
    confirmation.requestedById === ctx.userId
  if (!sameRequest) {
    throw new BaseServiceError('CONFIRMATION_MISMATCH', 'Confirmation does not match this Agent or target', 403)
  }
  if (confirmation.status !== 'approved') {
    throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', `Confirmation status is ${confirmation.status}`, 409)
  }
  if (Date.parse(confirmation.expiresAt) <= Date.now()) {
    throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
  }
  if (confirmation.payloadHash !== payloadHash) {
    throw new BaseServiceError('CONFIRMATION_STALE', 'Record changed after confirmation was requested', 409)
  }
  const consumed = await consumeBaseConfirmation(confirmationId)
  if (!consumed) {
    throw new BaseServiceError('CONFIRMATION_NOT_APPROVED', 'Confirmation was already consumed or is no longer approved', 409)
  }
  return confirmation
}

export const replaceBaseRecord = async (
  ctx: BaseActorContext,
  baseId: string,
  recordId: string,
  values: Record<string, unknown>,
  options: { expectedVersion?: number; confirmationId?: string } = {},
): Promise<BaseRecordRecord | ConfirmationRequiredResult> => {
  const base = await requireBase(ctx, baseId, 'edit', 'record.replace')
  const existing = await getBaseRecordById(baseId, recordId)
  if (!existing) throw new BaseServiceError('RECORD_NOT_FOUND', 'Record not found', 404)
  if (options.expectedVersion !== undefined && options.expectedVersion !== existing.version) {
    throw new BaseServiceError('VERSION_CONFLICT', `Expected version ${options.expectedVersion}, current ${existing.version}`, 409)
  }
  const fields = await listBaseFields(baseId)
  const validated = validateRecordValues(fields, values, 'replace')
  const isAgent = Boolean(ctx.agentId)
  const payloadHash = hashConfirmationPayload({
    action: 'replace_record',
    baseId,
    recordId,
    version: existing.version,
    values: validated,
  })
  if (isAgent) {
    if (!options.confirmationId) {
      return requestConfirmation(ctx, base, 'replace_record', recordId, payloadHash)
    }
    await assertApprovedConfirmation(ctx, base, options.confirmationId, 'replace_record', recordId, payloadHash)
  }
  const updated = await updateBaseRecordRow({
    baseId,
    recordId,
    values: validated,
    actorId: actorOf(ctx).id,
    expectedVersion: existing.version,
  })
  if (!updated) throw new BaseServiceError('VERSION_CONFLICT', 'Record changed concurrently; retry with latest version', 409)
  await touchBase(baseId)
  await recordAudit(ctx, base, 'record.replaced', 'record', recordId, {
    before: existing.values,
    after: validated,
    version: updated.version,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
  })
  return updated
}

export const deleteBaseRecord = async (
  ctx: BaseActorContext,
  baseId: string,
  recordId: string,
  options: { confirmationId?: string } = {},
): Promise<{ status: 'deleted'; recordId: string } | ConfirmationRequiredResult> => {
  const base = await requireBase(ctx, baseId, 'edit', 'record.delete')
  const existing = await getBaseRecordById(baseId, recordId)
  if (!existing) throw new BaseServiceError('RECORD_NOT_FOUND', 'Record not found', 404)
  const payloadHash = hashConfirmationPayload({
    action: 'delete_record',
    baseId,
    recordId,
    version: existing.version,
  })
  if (ctx.agentId) {
    if (!options.confirmationId) {
      return requestConfirmation(ctx, base, 'delete_record', recordId, payloadHash)
    }
    await assertApprovedConfirmation(ctx, base, options.confirmationId, 'delete_record', recordId, payloadHash)
  }
  const deleted = await deleteBaseRecordRow(baseId, recordId)
  if (!deleted) throw new BaseServiceError('RECORD_NOT_FOUND', 'Record not found', 404)
  await touchBase(baseId)
  await recordAudit(ctx, base, 'record.deleted', 'record', recordId, {
    deletedValues: existing.values,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
  })
  return { status: 'deleted', recordId }
}

const decideBaseConfirmationStore = decideBaseConfirmationRow

/** Only a human workspace user may approve/reject an Agent's pending confirmation. */
export const decideBaseConfirmation = async (
  approver: BaseActorContext,
  confirmationId: string,
  decision: 'approve' | 'reject',
): Promise<BaseConfirmationRecord> => {
  if (approver.agentId) {
    throw new BaseServiceError('BASE_FORBIDDEN', 'Only a human user can approve or reject confirmations', 403)
  }
  const confirmation = await getBaseConfirmationById(confirmationId)
  if (!confirmation) throw new BaseServiceError('CONFIRMATION_NOT_FOUND', 'Confirmation not found', 404)
  const base = await requireBase(approver, confirmation.baseId, 'edit', 'confirmation.decide')
  if (confirmation.status !== 'pending') {
    throw new BaseServiceError('CONFIRMATION_NOT_PENDING', `Confirmation status is ${confirmation.status}`, 409)
  }
  if (Date.parse(confirmation.expiresAt) <= Date.now()) {
    throw new BaseServiceError('CONFIRMATION_EXPIRED', 'Confirmation has expired', 410)
  }
  const updated = await decideBaseConfirmationRow({
    confirmationId,
    status: decision === 'approve' ? 'approved' : 'rejected',
    decidedBy: approver.userId,
  })
  if (!updated) throw new BaseServiceError('CONFIRMATION_NOT_PENDING', 'Confirmation was decided concurrently', 409)
  await recordAudit(
    approver,
    base,
    decision === 'approve' ? 'confirmation.approved' : 'confirmation.rejected',
    'confirmation',
    confirmationId,
    { action: confirmation.action, targetId: confirmation.targetId, requestedByAgentId: confirmation.requestedByAgentId },
  )
  return updated
}

export const listBaseAuditEvents = async (ctx: BaseActorContext, baseId: string, limit = 100) => {
  await requireBase(ctx, baseId, 'edit', 'audit.list')
  return listBaseAudit(baseId, limit)
}
