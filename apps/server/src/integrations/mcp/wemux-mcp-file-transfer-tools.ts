/**
 * [INPUT]: Authenticated MCP context plus local/Drive/cross-node file transfer arguments.
 * [OUTPUT]: drive.upload_file / drive.download_file / transfer_file tool results.
 * [POS]: MCP adapter for binary Drive I/O and dual-channel node-to-node transfer.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { z } from 'zod'
import { ErrorCode, McpError, type McpServer } from './sdk'
import { toToolResult, type WemuxMcpContext } from './wemux-mcp-context'
import {
  downloadDriveFileToLocalPath,
  transferFileBetweenNodes,
  uploadLocalFileToDrive,
} from '../../services/file-transfer-service'

const requireExecutorId = (ctx: WemuxMcpContext, explicit?: string) => {
  const executorId = explicit?.trim() || ctx.executorId?.trim()
  if (!executorId) {
    throw new McpError(ErrorCode.InvalidParams, '当前调用没有绑定执行节点，无法读写本地文件。')
  }
  return executorId
}

export const registerWemuxMcpFileTransferTools = (server: McpServer, ctx: WemuxMcpContext) => {
  server.registerTool('drive.upload_file', {
    title: 'Drive Upload Binary File',
    description: '从当前执行节点的本地路径流式上传任意二进制文件到云盘（对象存储直传，不经 Server 内存）。返回 fileId / sizeBytes / mimeType / sha256。组织传 workspaceId，个人传 personal: true。',
    inputSchema: z.object({
      localPath: z.string().min(1).describe('当前节点上的绝对本地文件路径'),
      personal: z.boolean().optional().describe('true 表示个人 Drive'),
      workspaceId: z.string().optional().describe('组织 Drive 的协作组织 ID'),
      parentId: z.string().optional().describe('父目录 ID'),
      name: z.string().optional().describe('云盘文件名，缺省使用本地文件名'),
      executorId: z.string().optional().describe('源节点 ID，缺省为当前节点'),
    }),
  }, async (input) => {
    try {
      const result = await uploadLocalFileToDrive({
        userId: ctx.userId,
        executorId: requireExecutorId(ctx, input.executorId),
        localPath: input.localPath,
        personal: input.personal === true || !input.workspaceId?.trim(),
        workspaceId: input.workspaceId,
        parentId: input.parentId,
        name: input.name,
      })
      return toToolResult(result)
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, error instanceof Error ? error.message : '上传失败。')
    }
  })

  server.registerTool('drive.download_file', {
    title: 'Drive Download Binary File',
    description: '把云盘任意文件（含视频/压缩包等二进制）流式下载到当前执行节点的本地绝对路径。返回 fileId / sizeBytes / mimeType / sha256 / localPath。',
    inputSchema: z.object({
      fileId: z.string().min(1).describe('Drive 文件 ID'),
      targetPath: z.string().min(1).describe('当前节点落盘绝对路径'),
      executorId: z.string().optional().describe('目标节点 ID，缺省为当前节点'),
    }),
  }, async (input) => {
    try {
      const result = await downloadDriveFileToLocalPath({
        userId: ctx.userId,
        runtimeAgentId: ctx.runtimeAgentId,
        executorId: requireExecutorId(ctx, input.executorId),
        fileId: input.fileId,
        targetPath: input.targetPath,
      })
      return toToolResult(result)
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, error instanceof Error ? error.message : '下载失败。')
    }
  })

  server.registerTool('transfer_file', {
    title: 'Transfer File Across Nodes',
    description: '在同一用户或同一组织的两个执行节点之间传输文件。默认 auto：优先局域网直连，不通则无缝回退对象存储中转。返回 channel（lan_direct / cloud_relay）、fallbackReason、targetPath、sizeBytes、sha256、durationMs，便于向用户说明走了哪条通道。',
    inputSchema: z.object({
      sourcePath: z.string().min(1).describe('源节点上的绝对文件路径'),
      targetNodeId: z.string().min(1).describe('目标节点 ID'),
      targetPath: z.string().min(1).describe('目标节点落盘绝对路径'),
      sourceNodeId: z.string().optional().describe('源节点 ID，缺省为当前节点'),
      mode: z.enum(['auto', 'lan', 'relay']).optional().describe('auto=自动；lan=强制局域网；relay=强制云端中转'),
    }),
  }, async (input) => {
    try {
      const result = await transferFileBetweenNodes({
        userId: ctx.userId,
        sourceNodeId: requireExecutorId(ctx, input.sourceNodeId),
        sourcePath: input.sourcePath,
        targetNodeId: input.targetNodeId,
        targetPath: input.targetPath,
        mode: input.mode,
      })
      return toToolResult(result)
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, error instanceof Error ? error.message : '跨节点传输失败。')
    }
  })
}
