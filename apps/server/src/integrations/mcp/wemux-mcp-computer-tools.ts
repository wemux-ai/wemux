// [INPUT]: Authenticated MCP context carrying runtimeAgentId/executorId/computer binding availability.
// [OUTPUT]: MCP `computer.*` tools with schema validation, structured structured errors, and screenshot image content.
// [POS]: Agent-facing Computer tool surface over the server-authoritative computer-tool-service.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS } from '@shared/mcp'
import {
  COMPUTER_TOOL_NAMES,
  COMPUTER_READ_ONLY_TOOLS,
} from '@shared/computer-policy'
import type { ComputerToolErrorCode, ComputerToolName } from '@shared/types'
import { computerToolInputShapes } from '../../services/computer-tool-args'
import { computerToolService } from '../../services/computer-tool-service'
import type { McpServer } from './sdk'
import type { WemuxMcpContext } from './wemux-mcp-context'

const TOOL_DESCRIPTIONS: Record<ComputerToolName, string> = {
  'computer.info': '读取绑定电脑的显示器布局、光标、当前窗口、权限与控制租约信息。坐标空间为全局逻辑坐标（左上角原点）。',
  'computer.screenshot': '截取绑定电脑屏幕（默认主屏，可指定 displayId/region）。返回图像与逻辑坐标映射元数据；需开启电脑工具且绑定有效。',
  'computer.cursor': '读取当前系统光标位置与所在显示器（逻辑坐标）。',
  'computer.list_windows': '列出绑定电脑上的可见窗口（可过滤 app）。',
  'computer.active_window': '读取当前前台窗口与所属应用。',
  'computer.read_window': '按 windowId 读取指定窗口的无障碍元素快照（macOS 精确窗口，不经全局键鼠、不移动指针、不抢焦点）。返回 snapshotId 与元素引用 eN、角色、标题/值（安全输入框按 role 或 subrole 隐藏且不遍历子树）及全局逻辑坐标；只读、不需要控制租约，需要窗口信息权限、辅助功能授权，并受允许/禁止应用与敏感窗口审批约束；无法确认目标窗口时拒绝。',
  'computer.act_window': '对指定窗口快照中的一个元素执行且仅执行一次操作：press（AXPress 点击）或 set_text（写入文本框）。快照一次性使用并立即失效，执行后自动回读该窗口并返回 changed 与不含文本的变化统计；目标窗口变更、失焦不可靠、权限撤销、人接管或租约失效即停止且不重试。需要控制租约与输入权限。',
  'computer.move': '移动鼠标到全局逻辑坐标或归一化坐标；需要控制租约。',
  'computer.click': '在指定坐标（缺省当前光标）点击鼠标；需要控制租约，敏感应用会自动请求审批。',
  'computer.double_click': '双击指定坐标（clickCount=2）；需要控制租约。',
  'computer.right_click': '右键点击指定坐标；需要控制租约。',
  'computer.type': '输入文本（支持 Unicode，最多 4000 字符）。文本不会写入日志/审计/事件；secret=true 需要审批。',
  'computer.key': '按下按键或快捷键（Enter/Tab/Escape/Backspace/Delete/方向键/F1-F12/单字符 + cmd/ctrl/alt/shift/fn）；系统级组合键需要审批。',
  'computer.scroll': '在指定坐标滚轮滚动（direction+amount 或 deltaX/deltaY）；需要控制租约。',
  'computer.launch_app': '启动已安装应用或打开文件（禁止 shell 解释）；默认需要审批。',
  'computer.wait': '短暂等待（最多 10 秒）让界面响应，不占用控制租约。',
  'computer.request_control': '显式申请电脑控制租约；人类持有控制时不会抢占，返回 control_busy。',
  'computer.release_control': '主动释放当前 BOT 的电脑控制租约（幂等）。',
}

const mapUnavailableError = (ctx: WemuxMcpContext): { code: ComputerToolErrorCode; message: string } => {
  const reason = ctx.computerContext?.reason || ''
  if (!ctx.runtimeAgentId) {
    return { code: 'computer_not_bound', message: '当前调用不是 BOT 身份，不能使用电脑工具。' }
  }
  if (reason === 'computer_offline') {
    return { code: 'computer_offline', message: '绑定的电脑当前离线。' }
  }
  if (reason === 'computer_owner_mismatch' || reason === 'bot_not_found') {
    return { code: 'computer_owner_mismatch', message: '当前 BOT、用户与电脑归属不一致。' }
  }
  if (reason === 'agent_control_disabled' || reason === 'computer_not_approved' || reason === 'permission_denied') {
    return { code: 'permission_denied', message: '当前电脑或绑定权限不允许 BOT 操作。' }
  }
  if (reason === 'computer_not_bound') {
    return { code: 'computer_not_bound', message: '当前 BOT 尚未绑定电脑。' }
  }
  return { code: 'feature_disabled', message: '电脑工具未开启或当前节点不支持。' }
}

const errorResult = (error: { code: string; message: string; retryable?: boolean; details?: unknown }) => ({
  isError: true as const,
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify({
        code: error.code,
        message: error.message,
        ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
        ...(error.details ? { details: error.details } : {}),
      }),
    },
  ],
})

const successResult = (tool: ComputerToolName, result: Record<string, unknown>) => {
  if (tool === 'computer.screenshot') {
    const imageBase64 = typeof result.imageBase64 === 'string' ? result.imageBase64 : ''
    const mimeType = typeof result.mimeType === 'string' && result.mimeType.trim()
      ? result.mimeType.trim()
      : 'image/jpeg'
    const { imageBase64: _imageBase64, mimeType: _mimeType, ...meta } = result
    return {
      content: [
        ...(imageBase64
          ? [{ type: 'image' as const, data: imageBase64, mimeType }]
          : []),
        { type: 'text' as const, text: JSON.stringify(meta) },
      ],
    }
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(result),
      },
    ],
  }
}

export const registerWemuxMcpComputerTools = (server: McpServer, ctx: WemuxMcpContext) => {
  const context = ctx.computerContext
  const availability = context?.enabled === true
  const workspaceId = context?.workspaceId?.trim() || undefined
  const workspaceSessionId = context?.workspaceSessionId?.trim() || undefined
  const promptRequestId = context?.promptRequestId?.trim() || undefined

  for (const tool of COMPUTER_TOOL_NAMES) {
    const registered = server.registerTool(tool, {
      title: tool,
      description: `${TOOL_DESCRIPTIONS[tool]}${availability && context?.summary ? `\n${context.summary}` : ''}`,
      ...(COMPUTER_READ_ONLY_TOOLS.has(tool) ? { annotations: VIBEMUX_READ_ONLY_MCP_TOOL_ANNOTATIONS } : {}),
      inputSchema: computerToolInputShapes[tool],
    }, async (rawArgs: Record<string, unknown>) => {
      if (!availability) {
        const unavailable = mapUnavailableError(ctx)
        return errorResult(unavailable)
      }
      const runtimeAgentId = ctx.runtimeAgentId?.trim()
      if (!runtimeAgentId) {
        return errorResult({ code: 'computer_not_bound', message: '当前调用不是 BOT 身份。' })
      }
      const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
      const output = ctx.callComputerTool
        ? await ctx.callComputerTool({ tool, args })
        : await computerToolService.handleToolCall({
            ownerUserId: ctx.userId,
            botId: runtimeAgentId,
            executorId: ctx.executorId,
            tool,
            args,
            workspaceId,
            workspaceSessionId,
            promptRequestId,
            sessionId: workspaceSessionId,
          })
      if (!output.ok) {
        return errorResult(output.error)
      }
      return successResult(tool, output.result as Record<string, unknown>)
    })
    if (!availability && registered && typeof registered.disable === 'function') {
      registered.disable()
    }
  }
}
