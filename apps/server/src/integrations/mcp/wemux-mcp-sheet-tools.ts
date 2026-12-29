// [INPUT]: MCP context (user, optional runtime Agent) + scope + sheet arguments.
// [OUTPUT]: sheet.list / sheet.read / sheet.create / sheet.save_snapshot / sheet.import / sheet.export / sheet.rename / sheet.move / sheet.delete / sheet.versions_list / sheet.audit_list.
// [POS]: MCP adapter for the T-87 sheet MVP. Every tool delegates to services/sheet-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { z } from 'zod'
import { VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS } from '@shared/mcp'
import { ErrorCode, McpError, type McpServer } from './sdk'
import { toToolResult, type WemuxMcpContext } from './wemux-mcp-context'
import { BaseServiceError, type BaseActorContext } from '../../services/base-service'
import {
  createSheet,
  deleteSheet,
  exportSheet,
  importSheetForActor,
  listSheetAuditEvents,
  listSheetVersions,
  listSheets,
  moveSheet,
  readSheet,
  renameSheet,
  saveSheetForActor,
} from '../../services/sheet-service'

const scopeSchema = z.discriminatedUnion('personal', [
  z.object({ personal: z.literal(true).describe('Personal drive scope (workspaceId = null).') }),
  z.object({
    personal: z.literal(false).describe('Workspace scope; the sheet must belong to this workspace.'),
    workspaceId: z.string().min(1).describe('Current workspace id.'),
  }),
])

const cellSchema = z.union([z.string().max(8000), z.number(), z.boolean(), z.null()])
const modelsSchema = z.array(z.object({
  name: z.string().min(1).max(100),
  rows: z.array(z.array(cellSchema).max(50)).max(5000),
})).max(20).describe('Initial sheets. Cells are string, number, boolean, or null. A string starting with = is a formula.')

const actorFromMcp = (ctx: WemuxMcpContext, scope: { personal: boolean; workspaceId?: string }): BaseActorContext => ({
  userId: ctx.userId,
  agentId: ctx.runtimeAgentId,
  scopeWorkspaceId: scope.personal ? null : (scope.workspaceId ?? null),
})

const runSheetTool = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof BaseServiceError) {
      throw new McpError(ErrorCode.InvalidParams, `${error.code}: ${error.message}`)
    }
    throw error
  }
}

export const registerWemuxMcpSheetTools = (server: McpServer, ctx: WemuxMcpContext) => {
  server.registerTool('sheet.list', {
    title: 'Sheet List',
    description: '列出当前工作空间（或 personal:true 个人空间）内可访问的表格。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema }),
  }, async ({ scope }) => toToolResult({
    ok: true,
    sheets: await runSheetTool(() => listSheets(actorFromMcp(ctx, scope))),
  }))

  server.registerTool('sheet.read', {
    title: 'Sheet Read',
    description: '读取表格当前快照与角色。只读，免确认；跨工作空间不可见。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema, fileId: z.string().min(1) }),
  }, async ({ scope, fileId }) => toToolResult({
    ok: true,
    ...(await runSheetTool(() => readSheet(actorFromMcp(ctx, scope), fileId))),
  }))

  server.registerTool('sheet.create', {
    title: 'Sheet Create',
    description: '在 Drive 当前工作空间创建表格，可带初始行列。创建本身记审计，不额外要求覆盖确认。',
    inputSchema: z.object({
      scope: scopeSchema,
      title: z.string().min(1).max(200),
      models: modelsSchema.optional(),
      parentId: z.string().min(1).nullable().optional(),
    }),
  }, async ({ scope, title, models, parentId }) => toToolResult({
    ok: true,
    ...(await runSheetTool(() => createSheet(actorFromMcp(ctx, scope), { title, models, parentId }))),
  }))

  server.registerTool('sheet.save_snapshot', {
    title: 'Sheet Save Snapshot',
    description: '保存 Univer 工作簿快照。已有快照时，Agent 首次返回 confirmation_required，需用户批准后带同一快照与 confirmationId 重试。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      snapshot: z.record(z.string(), z.any()),
      expectedVersion: z.number().int().positive().optional(),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, fileId, snapshot, expectedVersion, confirmationId }) => toToolResult({
    ok: true,
    result: await runSheetTool(() => saveSheetForActor(actorFromMcp(ctx, scope), fileId, snapshot, { expectedVersion, confirmationId })),
  }))

  server.registerTool('sheet.import', {
    title: 'Sheet Import',
    description: '用 csv 或 xlsx（contentBase64）覆盖表格。xlsx 走 ExcelJS，csv 走 SheetJS。Agent 覆盖已有内容时需要人工确认。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      format: z.enum(['csv', 'xlsx']),
      contentBase64: z.string().min(1).max(4_000_000),
      expectedVersion: z.number().int().positive().optional(),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, fileId, format, contentBase64, expectedVersion, confirmationId }) => toToolResult({
    ok: true,
    result: await runSheetTool(() => importSheetForActor(actorFromMcp(ctx, scope), fileId, {
      format,
      contentBase64,
      expectedVersion,
      confirmationId,
    })),
  }))

  server.registerTool('sheet.export', {
    title: 'Sheet Export',
    description: '导出当前表格。format=csv 使用 SheetJS，format=xlsx 使用 ExcelJS。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      format: z.enum(['csv', 'xlsx']).optional(),
    }),
  }, async ({ scope, fileId, format }) => {
    const exported = await runSheetTool(() => exportSheet(actorFromMcp(ctx, scope), fileId, format ?? 'csv'))
    return toToolResult({
      ok: true,
      format: exported.format,
      filename: exported.filename,
      contentBase64: Buffer.from(exported.bytes).toString('base64'),
    })
  })

  server.registerTool('sheet.rename', {
    title: 'Sheet Rename',
    description: '重命名表格（同时更新 Drive 文件名）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      name: z.string().min(1).max(200),
    }),
  }, async ({ scope, fileId, name }) => toToolResult({
    ok: true,
    file: await runSheetTool(() => renameSheet(actorFromMcp(ctx, scope), fileId, name)),
  }))

  server.registerTool('sheet.move', {
    title: 'Sheet Move',
    description: '移动表格到同工作空间的目标目录（parentId: null 表示根目录）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      parentId: z.string().min(1).nullable(),
    }),
  }, async ({ scope, fileId, parentId }) => toToolResult({
    ok: true,
    file: await runSheetTool(() => moveSheet(actorFromMcp(ctx, scope), fileId, parentId)),
  }))

  server.registerTool('sheet.delete', {
    title: 'Sheet Delete',
    description: '删除表格（移入 Drive 回收站）。Agent 调用首次返回 confirmation_required，需用户批准后带 confirmationId 重试。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, fileId, confirmationId }) => toToolResult({
    ok: true,
    result: await runSheetTool(() => deleteSheet(actorFromMcp(ctx, scope), fileId, { confirmationId })),
  }))

  server.registerTool('sheet.versions_list', {
    title: 'Sheet Versions List',
    description: '列出表格历史快照（version / 时间 / 大小）。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema, fileId: z.string().min(1) }),
  }, async ({ scope, fileId }) => toToolResult({
    ok: true,
    versions: await runSheetTool(() => listSheetVersions(actorFromMcp(ctx, scope), fileId)),
  }))

  server.registerTool('sheet.audit_list', {
    title: 'Sheet Audit List',
    description: '列出表格审计事件（需要编辑权限）。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      limit: z.number().int().min(1).max(500).optional(),
    }),
  }, async ({ scope, fileId, limit }) => toToolResult({
    ok: true,
    events: await runSheetTool(() => listSheetAuditEvents(actorFromMcp(ctx, scope), fileId, limit)),
  }))
}
