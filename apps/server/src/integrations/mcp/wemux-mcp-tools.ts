import type { McpServer } from './sdk'
import { registerWemuxMcpControlTools } from './wemux-mcp-control-tools'
import { registerWemuxMcpChatTools } from './wemux-mcp-chat-tools'
import { registerWemuxMcpSkillTools } from './wemux-mcp-skill-tools'
import { registerWemuxMcpTaskCollabTools } from './wemux-mcp-task-collab-tools'
import { registerWemuxMcpTaskTools } from './wemux-mcp-task-tools'
import { registerWemuxMcpWorkspaceSessionTools } from './wemux-mcp-workspace-session-tools'
import { registerWemuxMcpAgentRuntimeTools } from './wemux-mcp-agent-runtime-tools'
import { registerWemuxMcpDriveTools } from './wemux-mcp-drive-tools'
import { registerWemuxMcpFileTransferTools } from './wemux-mcp-file-transfer-tools'
import { registerWemuxMcpBaseTools } from './wemux-mcp-base-tools'
import { registerWemuxMcpDocTools } from './wemux-mcp-doc-tools'
import { registerWemuxMcpSheetTools } from './wemux-mcp-sheet-tools'
import { registerWemuxMcpInboxTools } from './wemux-mcp-inbox-tools'
import { registerWemuxMcpComputerTools } from './wemux-mcp-computer-tools'
import type { WemuxMcpContext } from './wemux-mcp-context'
import { enterpriseMcpToolRegistrations } from '../../extension-registry'

export const registerWemuxMcpTools = (server: McpServer, ctx: WemuxMcpContext) => {
  registerWemuxMcpControlTools(server, ctx)
  registerWemuxMcpChatTools(server, ctx)
  registerWemuxMcpTaskTools(server, ctx)
  registerWemuxMcpTaskCollabTools(server, ctx)
  registerWemuxMcpWorkspaceSessionTools(server, ctx)
  registerWemuxMcpAgentRuntimeTools(server, ctx)
  registerWemuxMcpDriveTools(server, ctx)
  registerWemuxMcpFileTransferTools(server, ctx)
  registerWemuxMcpBaseTools(server, ctx)
  registerWemuxMcpDocTools(server, ctx)
  registerWemuxMcpSheetTools(server, ctx)
  registerWemuxMcpInboxTools(server, ctx)
  registerWemuxMcpSkillTools(server, ctx)
  if (ctx.computerContext) {
    registerWemuxMcpComputerTools(server, ctx)
  }
  for (const registerEnterpriseMcp of enterpriseMcpToolRegistrations) {
    registerEnterpriseMcp(server, ctx)
  }
}
