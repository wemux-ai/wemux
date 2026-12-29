// [INPUT]: MCP context (user, optional runtime Agent) + scope + document arguments.
// [OUTPUT]: doc.list / doc.read / doc.create / doc.append_blocks / doc.replace_blocks / doc.rename / doc.move / doc.delete / doc.versions_list / doc.audit_list tools.
// [POS]: MCP adapter for T-87 docs MVP; every tool delegates to services/doc-service.ts (same Drive ACL/workspace isolation/audit/confirmation path as Web).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { z } from 'zod'
import { VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS } from '@shared/mcp'
import { ErrorCode, McpError, type McpServer } from './sdk'
import { toToolResult, type WemuxMcpContext } from './wemux-mcp-context'
import {
  BaseServiceError,
  type BaseActorContext,
} from '../../services/base-service'
import { DOC_BLOCK_TYPES } from '../../services/collab-doc-service'
import {
  appendDocBlocks,
  createDoc,
  deleteDoc,
  listDocAuditEvents,
  listDocVersions,
  listDocs,
  moveDoc,
  readDoc,
  renameDoc,
  replaceDocBlocks,
} from '../../services/doc-service'

const scopeSchema = z.discriminatedUnion('personal', [
  z.object({ personal: z.literal(true).describe('Personal drive scope (workspaceId = null).') }),
  z.object({
    personal: z.literal(false).describe('Workspace scope; document must belong to this workspace.'),
    workspaceId: z.string().min(1).describe('Current workspace id.'),
  }),
])

const actorFromMcp = (ctx: WemuxMcpContext, scope: { personal: boolean; workspaceId?: string }): BaseActorContext => ({
  userId: ctx.userId,
  agentId: ctx.runtimeAgentId,
  scopeWorkspaceId: scope.personal ? null : (scope.workspaceId ?? null),
})

const runDocTool = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof BaseServiceError) {
      throw new McpError(ErrorCode.InvalidParams, `${error.code}: ${error.message}`)
    }
    throw error
  }
}

const blocksSchema = z.array(z.object({
  type: z.enum(DOC_BLOCK_TYPES),
  text: z.string(),
  checked: z.boolean().optional(),
  url: z.string().max(2000).optional(),
  language: z.string().max(32).optional(),
  rows: z.array(z.array(z.string().max(2000)).max(12)).max(30).optional(),
})).describe('BlockNote blocks. Types: paragraph, heading_1..6, bullet_list_item, numbered_list_item, check_list_item (checked), toggle_list_item, quote, code (language), divider, image (url + caption text), table (rows).')

export const registerWemuxMcpDocTools = (server: McpServer, ctx: WemuxMcpContext) => {
  server.registerTool('doc.list', {
    title: 'Doc List',
    description: '列出当前工作空间（或 personal:true 个人空间）内可访问的协作文档。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema }),
  }, async ({ scope }) => toToolResult({
    ok: true,
    docs: await runDocTool(() => listDocs(actorFromMcp(ctx, scope))),
  }))

  server.registerTool('doc.read', {
    title: 'Doc Read',
    description: '读取协作文档内容（blocks / markdown / plainText）与当前角色。只读，免确认；跨工作空间不可见。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema, fileId: z.string().min(1) }),
  }, async ({ scope, fileId }) => toToolResult({
    ok: true,
    ...(await runDocTool(() => readDoc(actorFromMcp(ctx, scope), fileId))),
  }))

  server.registerTool('doc.create', {
    title: 'Doc Create',
    description: '在 Drive 当前工作空间创建协作文档，可带初始 blocks。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      title: z.string().min(1).max(200),
      blocks: blocksSchema.optional(),
      parentId: z.string().min(1).nullable().optional(),
    }),
  }, async ({ scope, title, blocks, parentId }) => toToolResult({
    ok: true,
    ...(await runDocTool(() => createDoc(actorFromMcp(ctx, scope), { title, blocks, parentId }))),
  }))

  server.registerTool('doc.append_blocks', {
    title: 'Doc Append Blocks',
    description: '向协作文档末尾追加 blocks（不覆盖已有内容）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      blocks: blocksSchema,
    }),
  }, async ({ scope, fileId, blocks }) => toToolResult({
    ok: true,
    content: await runDocTool(() => appendDocBlocks(actorFromMcp(ctx, scope), fileId, blocks)),
  }))

  server.registerTool('doc.replace_blocks', {
    title: 'Doc Replace Blocks',
    description: '整篇替换协作文档的 blocks（覆盖全文，记录前后摘要审计）。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      blocks: blocksSchema,
    }),
  }, async ({ scope, fileId, blocks }) => toToolResult({
    ok: true,
    content: await runDocTool(() => replaceDocBlocks(actorFromMcp(ctx, scope), fileId, blocks)),
  }))

  server.registerTool('doc.rename', {
    title: 'Doc Rename',
    description: '重命名协作文档（同时更新 Drive 文件名）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      name: z.string().min(1).max(200),
    }),
  }, async ({ scope, fileId, name }) => toToolResult({
    ok: true,
    file: await runDocTool(() => renameDoc(actorFromMcp(ctx, scope), fileId, name)),
  }))

  server.registerTool('doc.move', {
    title: 'Doc Move',
    description: '移动协作文档到同工作空间的目标目录（parentId: null 表示根目录）。写操作记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      parentId: z.string().min(1).nullable(),
    }),
  }, async ({ scope, fileId, parentId }) => toToolResult({
    ok: true,
    file: await runDocTool(() => moveDoc(actorFromMcp(ctx, scope), fileId, parentId)),
  }))

  server.registerTool('doc.delete', {
    title: 'Doc Delete',
    description: '删除协作文档（移入 Drive 回收站）。Agent 调用首次返回 confirmation_required，需用户批准后带 confirmationId 重试；删除记录审计。',
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      confirmationId: z.string().min(1).optional(),
    }),
  }, async ({ scope, fileId, confirmationId }) => toToolResult({
    ok: true,
    result: await runDocTool(() => deleteDoc(actorFromMcp(ctx, scope), fileId, { confirmationId })),
  }))

  server.registerTool('doc.versions_list', {
    title: 'Doc Versions List',
    description: '列出协作文档的历史版本快照（version / 时间 / 大小）。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({ scope: scopeSchema, fileId: z.string().min(1) }),
  }, async ({ scope, fileId }) => toToolResult({
    ok: true,
    versions: await runDocTool(() => listDocVersions(actorFromMcp(ctx, scope), fileId)),
  }))

  server.registerTool('doc.audit_list', {
    title: 'Doc Audit List',
    description: '列出协作文档的审计事件（需要编辑权限）。只读，免确认。',
    annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS,
    inputSchema: z.object({
      scope: scopeSchema,
      fileId: z.string().min(1),
      limit: z.number().int().min(1).max(500).optional(),
    }),
  }, async ({ scope, fileId, limit }) => toToolResult({
    ok: true,
    events: await runDocTool(() => listDocAuditEvents(actorFromMcp(ctx, scope), fileId, limit)),
  }))
}
