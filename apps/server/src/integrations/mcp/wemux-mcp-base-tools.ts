// [INPUT]: MCP context (user, optional runtime Agent) + scope + base arguments.
// [OUTPUT]: base.list / base.describe / base.query_records / base.create_record / base.update_record / base.replace_record / base.delete_record / base.create_field / base.create_view / base.audit_list tools.
// [POS]: MCP adapter for T-87 lightweight base; every tool delegates to base-service.ts (same ACL/audit/confirmation path as Web).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { z } from 'zod'
import { VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS } from '@shared/mcp'
import { BASE_FIELD_TYPES } from '@shared/types'
import { ErrorCode, McpError, type McpServer } from './sdk'
import { toToolResult, type WemuxMcpContext } from './wemux-mcp-context'
import {
  BaseServiceError,
  addBaseField,
  createBaseRecord,
  createBaseView,
  deleteBaseRecord,
  describeBase,
  listBaseAuditEvents,
  listBases,
  queryBaseRecords,
  replaceBaseRecord,
  updateBaseRecord,
  type BaseActorContext,
} from '../../services/base-service'

const scopeSchema = z.discriminatedUnion('personal', [
  z.object({ personal: z.literal(true).describe('Personal drive scope (workspaceId = null).') }),
  z.object({
    personal: z.literal(false).describe('Workspace scope; base must belong to this workspace.'),
    workspaceId: z.string().min(1).describe('Current workspace id.'),
  }),
])

const actorFromMcp = (ctx: WemuxMcpContext, scope: { personal: boolean; workspaceId?: string }): BaseActorContext => ({
  userId: ctx.userId,
  agentId: ctx.runtimeAgentId,
  scopeWorkspaceId: scope.personal ? null : (scope.workspaceId ?? null),
})

const runBaseTool = async <T>(fn: () => Promise<T>) => {
  try {
    return { ok: true as const, ...(await fn()) as Record<string, unknown> }
  } catch (error) {
    if (error instanceof BaseServiceError) {
      throw new McpError(ErrorCode.InvalidParams, `${error.code}: ${error.message}`)
    }
    throw error
  }
}

const valuesSchema = z.record(z.string(), z.unknown())
const filterSchema = z.object({
  conjunction: z.enum(['and', 'or']).default('and'),
  conditions: z.array(z.object({
    fieldKey: z.string().min(1),
    operator: z.enum(['eq', 'neq', 'contains', 'gt', 'lt', 'is_empty', 'is_not_empty']),
    value: z.unknown().optional(),
  })),
})
const sortSchema = z.array(z.object({
  fieldKey: z.string().min(1),
  direction: z.enum(['asc', 'desc']),
}))

export const registerWemuxMcpBaseTools = (server: McpServer, ctx: WemuxMcpContext) => {
  server.registerTool('base.list', {
    title: 'Base List',
    description: '列出当前工作空间（或 personal:true 个人空间）内可访问的轻量多维表格 base。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema }),
  }, async ({ scope }) => toToolResult(await runBaseTool(async () => ({
    bases: await listBases(actorFromMcp(ctx, scope)),
  }))))

  server.registerTool('base.describe', {
    title: 'Base Describe',
    description: '读取 base 的字段定义与视图配置。只读，免确认；跨工作空间不可见。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema, baseId: z.string().min(1) }),
  }, async ({ scope, baseId }) => toToolResult(await runBaseTool(async () => (
    describeBase(actorFromMcp(ctx, scope), baseId)
  ))))

  server.registerTool('base.query_records', {
    title: 'Base Query Records',
    description: '分页查询 base 记录，可按 viewId 或 filter/sort 过滤排序。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      viewId: z.string().min(1).optional(),
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(100).optional(),
      filter: filterSchema.optional(),
      sort: sortSchema.optional(),
    }),
  }, async ({ scope, baseId, ...options }) => toToolResult(await runBaseTool(async () => (
    queryBaseRecords(actorFromMcp(ctx, scope), baseId, options)
  ))))

  server.registerTool('base.create_record', {
    title: 'Base Create Record',
    description: '在 base 中创建一条记录（按字段类型校验）。写操作会记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      values: valuesSchema,
    }),
  }, async ({ scope, baseId, values }) => toToolResult(await runBaseTool(async () => ({
    record: await createBaseRecord(actorFromMcp(ctx, scope), baseId, values),
  }))))

  server.registerTool('base.update_record', {
    title: 'Base Update Record',
    description: '按字段局部更新记录（patch）；支持 expectedVersion 乐观锁。写操作记录审计，不要求确认。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      recordId: z.string().min(1),
      patch: valuesSchema,
      expectedVersion: z.number().int().min(1).optional(),
    }),
  }, async ({ scope, baseId, recordId, patch, expectedVersion }) => toToolResult(await runBaseTool(async () => ({
    record: await updateBaseRecord(actorFromMcp(ctx, scope), baseId, recordId, patch, { expectedVersion }),
  }))))

  server.registerTool('base.replace_record', {
    title: 'Base Replace Record',
    description: '整条覆盖记录值。Agent 调用属于破坏性覆盖：首次调用返回 confirmation_required，需用户确认后带 confirmationId 重试。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      recordId: z.string().min(1),
      values: valuesSchema,
      expectedVersion: z.number().int().min(1).optional(),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, baseId, recordId, values, expectedVersion, confirmationId }) => toToolResult(await runBaseTool(async () => ({
    result: await replaceBaseRecord(actorFromMcp(ctx, scope), baseId, recordId, values, { expectedVersion, confirmationId }),
  }))))

  server.registerTool('base.delete_record', {
    title: 'Base Delete Record',
    description: '删除记录。Agent 调用首次返回 confirmation_required，需用户确认后带 confirmationId 重试；删除会记审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      recordId: z.string().min(1),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, baseId, recordId, confirmationId }) => toToolResult(await runBaseTool(async () => ({
    result: await deleteBaseRecord(actorFromMcp(ctx, scope), baseId, recordId, { confirmationId }),
  }))))

  server.registerTool('base.create_field', {
    title: 'Base Create Field',
    description: '为 base 新增字段（复用任务自定义字段类型：text/number/select/multi_select/date/user/duration/checkbox/url）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      key: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(BASE_FIELD_TYPES as [string, ...string[]]),
      options: z.array(z.object({ label: z.string(), value: z.string(), color: z.string().optional() })).optional(),
      required: z.boolean().optional(),
    }),
  }, async ({ scope, baseId, ...field }) => toToolResult(await runBaseTool(async () => ({
    field: await addBaseField(actorFromMcp(ctx, scope), baseId, field as Parameters<typeof addBaseField>[2]),
  }))))

  server.registerTool('base.create_view', {
    title: 'Base Create View',
    description: '为 base 创建网格视图，可带筛选/排序配置。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      name: z.string().min(1),
      config: z.object({
        filter: filterSchema.optional(),
        sort: sortSchema.optional(),
        hiddenFieldKeys: z.array(z.string()).optional(),
      }).optional(),
    }),
  }, async ({ scope, baseId, name, config }) => toToolResult(await runBaseTool(async () => ({
    view: await createBaseView(actorFromMcp(ctx, scope), baseId, { name, config }),
  }))))

  server.registerTool('base.audit_list', {
    title: 'Base Audit List',
    description: '列出 base 的审计事件（需要编辑权限）。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({
      scope: scopeSchema,
      baseId: z.string().min(1),
      limit: z.number().int().min(1).max(500).optional(),
    }),
  }, async ({ scope, baseId, limit }) => toToolResult(await runBaseTool(async () => ({
    events: await listBaseAuditEvents(actorFromMcp(ctx, scope), baseId, limit),
  }))))
}
