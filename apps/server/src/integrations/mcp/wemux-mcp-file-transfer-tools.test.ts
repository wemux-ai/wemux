import assert from 'node:assert/strict'
import test from 'node:test'
import type { AppState } from '@shared/types'
import type { McpServer } from './sdk'
import { registerWemuxMcpFileTransferTools } from './wemux-mcp-file-transfer-tools'
import { registerWemuxMcpChatTools } from './wemux-mcp-chat-tools'
import type { WemuxMcpContext } from './wemux-mcp-context'

type CapturedTool = {
  config: Record<string, unknown>
  callback: (input: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }>
}

const captureTools = () => {
  const tools = new Map<string, CapturedTool>()
  const server = {
    registerTool: (name: string, config: Record<string, unknown>, callback: CapturedTool['callback']) => {
      tools.set(name, { config, callback })
      return {}
    },
  } as unknown as McpServer
  const ctx: WemuxMcpContext = {
    userId: 'user-1',
    runtimeAgentId: 'agent-1',
    executorId: 'node-a',
    getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as unknown as AppState,
    getConversations: () => [],
  }
  registerWemuxMcpFileTransferTools(server, ctx)
  registerWemuxMcpChatTools(server, ctx)
  return tools
}

test('registers binary drive tools, transfer_file, and chat.send attachment schema', () => {
  const tools = captureTools()
  assert.ok(tools.get('drive.upload_file'))
  assert.ok(tools.get('drive.download_file'))
  assert.ok(tools.get('transfer_file'))
  const send = tools.get('chat.send')
  assert.ok(send)
  const schema = send?.config.inputSchema as { attachments?: unknown }
  assert.ok(schema.attachments)
})
