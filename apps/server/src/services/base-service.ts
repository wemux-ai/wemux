// [INPUT]: Authenticated actor context (user, optional agent, current workspace scope) + base inputs.
// [OUTPUT]: Lightweight base CRUD, CSV import/export, Drive ACL, audit, and agent delete/overwrite confirmation.
// [POS]: Business layer for the T-87 base MVP; shared by phase-0 routes, formal drive routes, and MCP tools.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createHash, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type {
  BaseConfirmationAction,
  BaseConfirmationRecord,
  BaseFieldOption,
  BaseFieldRecord,
  BaseFieldType,
  BasePendingConfirmation,
  BaseRecordRecord,
  BaseSortRule,
  BaseTableRecord,
  BaseViewConfig,
  BaseViewRecord,
  DriveFileRecord,
  DrivePermissionRole,
} from '@shared/types'
import { BASE_FIELD_TYPES, BASE_MIME_TYPE } from '@shared/types'
import { isWorkspaceMember } from '../repositories/workspace'
import { notifyMobilePushEvent } from './mobile-push-dispatcher'
import {
  getDriveFileById,
  hasRoleLevel,
  resolveEffectiveRole,
  softDeleteDriveFile,
  updateDriveFile,
} from '../repositories/drive-store'
import {
  appendBaseAudit,
  consumeBaseConfirmation,
  decideBaseConfirmation as decideBaseConfirmationRow,
  deleteBaseFieldRow,
  deleteBaseRecord as deleteBaseRecordRow,
  getBaseByDriveFileId,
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
  listPendingBaseConfirmationsByScope,
  listPendingBaseConfirmationsForBase,
  touchBase,
  updateBaseFieldRow,
  updateBaseRecord as updateBaseRecordRow,
  updateBaseTitle,
} from '../repositories/base-store'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { driveFiles } from '../storage/postgres/schema-core'
import { BaseCsvError, buildBaseCsv, MAX_BASE_CSV_BYTES, parseBaseCsv } from './base-csv'

export { BASE_MIME_TYPE }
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
  options: { auditDenial?: boolean } = {},
): Promise<void> => {
  const deny = async (summary: Record<string, unknown>) => {
    if (options.auditDenial === false) return
    await recordAudit(ctx, base, 'access.denied', 'base', base.id, summary)
  }
  if (base.workspaceId !== ctx.scopeWorkspaceId) {
    // Cross-workspace / cross-scope access is rejected without leaking existence details.
    if (base.workspaceId) {
      await deny({
        action,
        required,
        reason: 'scope_mismatch',
        callerScopeWorkspaceId: ctx.scopeWorkspaceId,
      })
    }
    throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found in current workspace scope', 404)
  }
  if (base.workspaceId && !(await isWorkspaceMember(base.workspaceId, ctx.userId))) {
    await deny({
      action,
      required,
      reason: 'not_workspace_member',
    })
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const { role, target } = await resolveEffectiveRole(base.driveFileId, ctx.userId, ctx.agentId)
  if (!target || !hasRoleLevel(role, required)) {
    await deny({
      action,
      required,
      reason: 'insufficient_drive_role',
      role,
    })
    throw new BaseServiceError('BASE_FORBIDDEN', `Missing Drive '${required}' permission on this base`, 403)
  }
}

const requireBase = async (
  ctx: BaseActorContext,
  baseId: string,
  required: BaseRequiredRole,
  action: string,
  options: { auditDenial?: boolean } = {},
) => {
  const base = await getBaseById(baseId)
  if (!base) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  const file = await getDriveFileById(base.driveFileId)
  if (!file || file.deletedAt) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  await requireBaseAccess(ctx, base, required, action, options)
  return base
}

const assertBaseFolder = async (ctx: BaseActorContext, parentId: string | null) => {
  if (!parentId) return
  const folder = await getDriveFileById(parentId)
  if (!folder || folder.deletedAt || folder.fileType !== 'folder' || folder.workspaceId !== ctx.scopeWorkspaceId) {
    throw new BaseServiceError('INVALID_PARENT', 'Target folder not found in current workspace scope', 400)
  }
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
  input: { title: string; parentId?: string | null; fields?: BaseFieldInput[] },
): Promise<{ base: BaseTableRecord; fields: BaseFieldRecord[]; views: BaseViewRecord[]; file: DriveFileRecord }> => {
  const title = input.title?.trim()
  if (!title) throw new BaseServiceError('INVALID_TITLE', 'Base title is required')
  if (title.length > 200) throw new BaseServiceError('INVALID_TITLE', 'Base title is too long')
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  await assertBaseFolder(ctx, input.parentId ?? null)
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
    parentId: input.parentId ?? null,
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
  const file = await getDriveFileById(driveFileId)
  if (!file) throw new BaseServiceError('BASE_NOT_FOUND', 'Base file was not created', 500)
  return { base, fields, views, file }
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

export const updateBaseField = async (
  ctx: BaseActorContext,
  baseId: string,
  key: string,
  input: { name?: string; required?: boolean },
): Promise<BaseFieldRecord> => {
  const base = await requireBase(ctx, baseId, 'edit', 'field.update')
  const fields = await listBaseFields(baseId)
  const existing = fields.find((field) => field.key === key)
  if (!existing) throw new BaseServiceError('FIELD_NOT_FOUND', 'Field not found', 404)
  const nextName = input.name !== undefined ? input.name.trim() : existing.name
  if (!nextName) throw new BaseServiceError('INVALID_FIELD_NAME', 'Field name is required')
  if (nextName.length > 200) throw new BaseServiceError('INVALID_FIELD_NAME', 'Field name is too long')
  const nextRequired = input.required !== undefined ? input.required : existing.required
  const updated = await updateBaseFieldRow({
    baseId,
    key,
    name: nextName,
    required: nextRequired,
  })
  if (!updated) throw new BaseServiceError('FIELD_NOT_FOUND', 'Field not found', 404)
  await touchBase(baseId)
  await recordAudit(ctx, base, 'field.updated', 'field', updated.id, {
    key: updated.key,
    before: { name: existing.name, required: existing.required },
    after: { name: updated.name, required: updated.required },
  })
  return updated
}

export const deleteBaseField = async (
  ctx: BaseActorContext,
  baseId: string,
  key: string,
): Promise<{ key: string }> => {
  const base = await requireBase(ctx, baseId, 'edit', 'field.delete')
  const fields = await listBaseFields(baseId)
  const existing = fields.find((field) => field.key === key)
  if (!existing) throw new BaseServiceError('FIELD_NOT_FOUND', 'Field not found', 404)
  if (fields.length <= 1) {
    throw new BaseServiceError('LAST_FIELD', 'At least one field must remain', 400)
  }
  await deleteBaseFieldRow(baseId, key)
  await touchBase(baseId)
  await recordAudit(ctx, base, 'field.deleted', 'field', existing.id, {
    key: existing.key,
    name: existing.name,
    type: existing.type,
  })
  return { key }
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
    const file = await getDriveFileById(base.driveFileId)
    if (!file || file.deletedAt) continue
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
  action: BaseConfirmationAction
  baseId: string
  recordId?: string
  expiresAt: string
  message: string
}

const confirmationAuditAction = (action: BaseConfirmationAction) => {
  if (action === 'delete_record') return 'record.delete_requested' as const
  if (action === 'replace_record') return 'record.replace_requested' as const
  return 'base.delete_requested' as const
}

const requestConfirmation = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  action: BaseConfirmationAction,
  targetId: string,
  payloadHash: string,
  targetType: 'record' | 'base' = 'record',
): Promise<ConfirmationRequiredResult> => {
  const actor = actorOf(ctx)
  const confirmation = await insertBaseConfirmation({
    baseId: base.id,
    workspaceId: base.workspaceId,
    action,
    targetType,
    targetId,
    payloadHash,
    requestedByType: actor.type,
    requestedById: ctx.userId,
    requestedByAgentId: ctx.agentId ?? null,
    expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MS).toISOString(),
  })
  // 手机端后台推送：待确认审批，点击直达 /drive?approvals=1（仅确认 id，不含多维表格数据）。
  notifyMobilePushEvent({
    eventType: 'approval.pending',
    target: 'drive',
    userId: ctx.userId,
    confirmationId: confirmation.id,
  })
  await recordAudit(
    ctx,
    base,
    confirmationAuditAction(action),
    targetType,
    targetId,
    { confirmationId: confirmation.id, action, expiresAt: confirmation.expiresAt },
  )
  return {
    status: 'confirmation_required',
    confirmationId: confirmation.id,
    action,
    baseId: base.id,
    ...(targetType === 'record' ? { recordId: targetId } : {}),
    expiresAt: confirmation.expiresAt,
    message: 'Destructive Bot operation requires human confirmation before it can run.',
  }
}

const assertApprovedConfirmation = async (
  ctx: BaseActorContext,
  base: BaseTableRecord,
  confirmationId: string,
  action: BaseConfirmationAction,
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
    throw new BaseServiceError('CONFIRMATION_MISMATCH', 'Confirmation does not match this Bot or target', 403)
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
  const scopedApprover: BaseActorContext = { ...approver, scopeWorkspaceId: confirmation.workspaceId }
  const base = await requireBase(scopedApprover, confirmation.baseId, 'edit', 'confirmation.decide')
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
    scopedApprover,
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

export const isBaseConfirmationResult = (
  value: unknown,
): value is ConfirmationRequiredResult =>
  Boolean(value) && typeof value === 'object' && (value as { status?: string }).status === 'confirmation_required'

export const requireBaseByDriveFile = async (
  ctx: BaseActorContext,
  driveFileId: string,
  required: BaseRequiredRole,
  action: string,
) => {
  const located = await getBaseByDriveFileId(driveFileId)
  if (!located) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  return requireBase(ctx, located.id, required, action)
}

export const readBaseByDriveFile = async (ctx: BaseActorContext, driveFileId: string) => {
  const base = await requireBaseByDriveFile(ctx, driveFileId, 'read', 'base.describe')
  const file = await getDriveFileById(base.driveFileId)
  if (!file) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  const [fields, views] = await Promise.all([listBaseFields(base.id), listBaseViews(base.id)])
  const { role } = await resolveEffectiveRole(base.driveFileId, ctx.userId, ctx.agentId)
  if (!role) throw new BaseServiceError('BASE_FORBIDDEN', 'Missing Drive read permission on this base', 403)
  return { base, fields, views, file, role }
}

const csvFilename = (title: string) => {
  const cleaned = title.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'base'
  return `${cleaned}.csv`
}

const formatCsvCell = (field: BaseFieldRecord, value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (field.type === 'multi_select' && Array.isArray(value)) return value.map((item) => String(item)).join('|')
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

const coerceCsvCell = (field: BaseFieldRecord, raw: string): unknown => {
  const text = raw.trim()
  if (!text) return null
  if (text.length > 8000) throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} exceeds 8000 characters`)
  switch (field.type) {
    case 'number':
    case 'duration': {
      const value = Number(text)
      if (!Number.isFinite(value)) throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a finite number`)
      return value
    }
    case 'checkbox': {
      const normalized = text.toLowerCase()
      if (['true', '1', 'yes', 'y'].includes(normalized)) return true
      if (['false', '0', 'no', 'n'].includes(normalized)) return false
      throw new BaseServiceError('INVALID_FIELD_VALUE', `${field.key} must be a boolean`)
    }
    case 'multi_select':
      return text.split('|').map((item) => item.trim()).filter((item) => item.length > 0)
    default:
      return text
  }
}

/** Append-only CSV import. Existing rows are not overwritten, so Agents do not need a confirmation. */
export const importBaseCsv = async (
  ctx: BaseActorContext,
  baseId: string,
  csvText: string,
): Promise<{ created: number; records: BaseRecordRecord[] }> => {
  const base = await requireBase(ctx, baseId, 'edit', 'base.import')
  const fields = await listBaseFields(baseId)
  let parsed: { headers: string[]; rows: string[][] }
  try {
    parsed = parseBaseCsv(csvText)
  } catch (error) {
    if (error instanceof BaseCsvError) throw new BaseServiceError(error.code, error.message, 400)
    throw error
  }
  const known = new Set(fields.map((field) => field.key))
  for (const key of parsed.headers) {
    if (!known.has(key)) throw new BaseServiceError('UNKNOWN_FIELD', `Unknown field key: ${key}`)
  }
  for (const field of fields) {
    if (field.required && !parsed.headers.includes(field.key)) {
      throw new BaseServiceError('REQUIRED_FIELD_MISSING', `Missing required field: ${field.key}`)
    }
  }
  const byKey = new Map(fields.map((field) => [field.key, field]))
  const prepared = parsed.rows.map((row) => {
    const raw: Record<string, unknown> = {}
    parsed.headers.forEach((key, index) => {
      raw[key] = coerceCsvCell(byKey.get(key)!, row[index] ?? '')
    })
    return validateRecordValues(fields, raw, 'create')
  })
  const records: BaseRecordRecord[] = []
  for (const values of prepared) {
    const record = await insertBaseRecord({ baseId, values, actorId: actorOf(ctx).id })
    records.push(record)
    await recordAudit(ctx, base, 'record.created', 'record', record.id, {
      version: record.version,
      values: record.values,
      source: 'csv',
    })
  }
  await touchBase(baseId)
  await recordAudit(ctx, base, 'base.imported', 'base', baseId, { format: 'csv', count: records.length })
  return { created: records.length, records }
}

export const importBaseCsvBase64 = async (ctx: BaseActorContext, baseId: string, contentBase64: string) => {
  const bytes = Buffer.from(contentBase64, 'base64')
  if (bytes.byteLength > MAX_BASE_CSV_BYTES) throw new BaseServiceError('BASE_TOO_LARGE', 'CSV exceeds 1MB', 400)
  return importBaseCsv(ctx, baseId, bytes.toString('utf8'))
}

export const exportBaseCsv = async (ctx: BaseActorContext, baseId: string): Promise<{ filename: string; csv: string }> => {
  const base = await requireBase(ctx, baseId, 'read', 'base.export')
  const fields = await listBaseFields(baseId)
  const records = await listBaseRecords(baseId)
  const headers = fields.map((field) => field.key)
  const rows = records.map((record) => headers.map((key) => formatCsvCell(fields.find((field) => field.key === key)!, record.values[key])))
  return { filename: csvFilename(base.title), csv: buildBaseCsv(headers, rows) }
}

export const renameBase = async (ctx: BaseActorContext, baseId: string, name: unknown): Promise<DriveFileRecord> => {
  const nextName = typeof name === 'string' ? name.trim() : ''
  if (!nextName) throw new BaseServiceError('INVALID_TITLE', 'Base title is required')
  if (nextName.length > 200) throw new BaseServiceError('INVALID_TITLE', 'Base title is too long')
  const base = await requireBase(ctx, baseId, 'edit', 'base.rename')
  const file = await getDriveFileById(base.driveFileId)
  if (!file) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  if (file.name === nextName && base.title === nextName) return file
  const updated = await updateDriveFile(file, { name: nextName })
  await getDrizzleDb().update(driveFiles).set({ searchText: nextName }).where(eq(driveFiles.id, file.id))
  await updateBaseTitle(base.id, nextName)
  await recordAudit(ctx, base, 'base.renamed', 'base', base.id, { from: file.name, to: nextName })
  return { ...updated, searchText: nextName }
}

export const moveBase = async (ctx: BaseActorContext, baseId: string, parentId: string | null): Promise<DriveFileRecord> => {
  const base = await requireBase(ctx, baseId, 'edit', 'base.move')
  await assertBaseFolder(ctx, parentId)
  const file = await getDriveFileById(base.driveFileId)
  if (!file) throw new BaseServiceError('BASE_NOT_FOUND', 'Base not found', 404)
  if (file.parentId === parentId) return file
  const updated = await updateDriveFile(file, { parentId })
  await recordAudit(ctx, base, 'base.moved', 'base', base.id, { fromParentId: file.parentId, toParentId: parentId })
  return updated
}

export const deleteBase = async (
  ctx: BaseActorContext,
  baseId: string,
  options: { confirmationId?: string } = {},
): Promise<{ status: 'deleted'; baseId: string; driveFileId: string } | ConfirmationRequiredResult> => {
  const base = await requireBase(ctx, baseId, 'edit', 'base.delete')
  const payloadHash = hashConfirmationPayload({
    action: 'delete_base',
    baseId: base.id,
    driveFileId: base.driveFileId,
  })
  if (ctx.agentId) {
    if (!options.confirmationId) return requestConfirmation(ctx, base, 'delete_base', base.id, payloadHash, 'base')
    await assertApprovedConfirmation(ctx, base, options.confirmationId, 'delete_base', base.id, payloadHash)
  }
  await softDeleteDriveFile(base.driveFileId)
  await recordAudit(ctx, base, 'base.deleted', 'base', base.id, {
    name: base.title,
    driveFileId: base.driveFileId,
    ...(options.confirmationId ? { confirmationId: options.confirmationId } : {}),
  })
  return { status: 'deleted', baseId: base.id, driveFileId: base.driveFileId }
}

export const listBaseConfirmations = async (ctx: BaseActorContext, baseId: string) => {
  await requireBase(ctx, baseId, 'edit', 'base.confirmations_list')
  return listPendingBaseConfirmationsForBase(baseId)
}

export const listPendingBaseConfirmations = async (ctx: BaseActorContext): Promise<BasePendingConfirmation[]> => {
  if (ctx.scopeWorkspaceId && !(await isWorkspaceMember(ctx.scopeWorkspaceId, ctx.userId))) {
    throw new BaseServiceError('BASE_FORBIDDEN', 'Not a member of this workspace', 403)
  }
  const rows = await listPendingBaseConfirmationsByScope(ctx.scopeWorkspaceId)
  const visible: BasePendingConfirmation[] = []
  for (const confirmation of rows) {
    try {
      const base = await requireBase(ctx, confirmation.baseId, 'edit', 'base.confirmations_list', { auditDenial: false })
      const file = await getDriveFileById(base.driveFileId)
      if (!file || file.deletedAt) continue
      visible.push({ confirmation, fileName: file.name, driveFileId: file.id })
    } catch (error) {
      if (error instanceof BaseServiceError && (error.status === 403 || error.status === 404)) continue
      throw error
    }
  }
  return visible
}
