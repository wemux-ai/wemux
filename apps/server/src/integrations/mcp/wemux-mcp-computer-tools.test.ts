import assert from 'node:assert/strict'
import test from 'node:test'

import type { AppState } from '@shared/types'
import type { McpServer } from './sdk'
import { registerWemuxMcpComputerTools } from './wemux-mcp-computer-tools'
import type { WemuxMcpContext } from './wemux-mcp-context'

type CapturedTool = {
  config: Record<string, unknown>
  callback: (input: Record<string, unknown>) => Promise<{
    isError?: boolean
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
  }>
  disabled: boolean
}

const captureComputerTools = (ctxOverrides: Partial<WemuxMcpContext> = {}) => {
  const tools = new Map<string, CapturedTool>()
  const server = {
    registerTool: (name: string, config: Record<string, unknown>, callback: CapturedTool['callback']) => {
      const captured: CapturedTool = { config, callback, disabled: false }
      tools.set(name, captured)
      return {
        disable() {
          captured.disabled = true
        },
      }
    },
  } as unknown as McpServer
  const ctx: WemuxMcpContext = {
    userId: 'user-a',
    runtimeAgentId: 'bot-a',
    executorId: 'computer-1',
    computerContext: {
      enabled: true,
      summary: '你已绑定电脑 Studio Mac',
      executorId: 'computer-1',
      workspaceId: 'ws-1',
    },
    getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as unknown as AppState,
    getConversations: () => [],
    ...ctxOverrides,
  }
  registerWemuxMcpComputerTools(server, ctx)
  return tools
}

test('all computer.* tools are registered and disabled when binding/feature gate is inactive', async () => {
  const tools = captureComputerTools({
    computerContext: { enabled: false, reason: 'computer_not_bound', executorId: 'computer-1' },
  })
  assert.equal(tools.size, 16)
  assert.equal([...tools.values()].every((tool) => tool.disabled), true)
  const info = tools.get('computer.info')!
  const result = await info.callback({})
  assert.equal(result.isError, true)
  assert.equal(JSON.parse(result.content[0]!.text ?? '{}').code, 'computer_not_bound')
})

test('enabled screenshot returns MCP image content and metadata without base64 text; errors keep structured code', async () => {
  const tools = captureComputerTools({
    callComputerTool: async ({ tool }) => {
      if (tool === 'computer.screenshot') {
        return {
          ok: true,
          tool,
          actionId: 'action-1',
          result: {
            actionId: 'action-1',
            imageBase64: 'aGVsbG8=',
            mimeType: 'image/png',
            imageWidth: 1280,
            imageHeight: 720,
            logicalWidth: 1512,
            logicalHeight: 982,
            coordinateSpace: 'logical',
          },
        }
      }
      return {
        ok: false,
        tool,
        actionId: 'action-2',
        error: {
          code: 'control_busy',
          message: '人类正在操作',
          retryable: true,
          details: { holder: { actorType: 'human', id: 'user-a', name: 'Owner' }, retryAfterMs: 1500 },
        },
      }
    },
  })
  const screenshot = tools.get('computer.screenshot')!
  assert.equal(screenshot.disabled, false)
  assert.match(String(screenshot.config.description), /Studio Mac/)
  const imageResult = await screenshot.callback({ maxLongEdge: 1280 })
  assert.equal(imageResult.isError, undefined)
  assert.equal(imageResult.content[0]?.type, 'image')
  assert.equal(imageResult.content[0]?.data, 'aGVsbG8=')
  assert.equal(imageResult.content[0]?.mimeType, 'image/png')
  const textMeta = imageResult.content[1]?.text ?? ''
  assert.equal(textMeta.includes('aGVsbG8='), false)
  assert.equal(JSON.parse(textMeta).coordinateSpace, 'logical')

  const click = tools.get('computer.click')!
  const errorResult = await click.callback({ x: 10, y: 20 })
  assert.equal(errorResult.isError, true)
  const errorPayload = JSON.parse(errorResult.content[0]!.text ?? '{}')
  assert.equal(errorPayload.code, 'control_busy')
  assert.equal(errorPayload.retryable, true)
  assert.equal(errorPayload.details.holder.actorType, 'human')
  assert.equal(errorPayload.details.retryAfterMs, 1500)
})
