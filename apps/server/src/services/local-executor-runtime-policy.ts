// [INPUT]: 执行节点归属（本机 / 托管云）与 Agent runtime settings
// [OUTPUT]: 下发到 worker 的 runtime settings（本机强制安全审批）
// [POS]: Bot 对话执行前的本机权限策略边界
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { DEFAULT_AGENT_SETTINGS } from '@shared/agent-config'
import type {
  AgentRuntimeSettings,
  ClaudeCodeAgentSettings,
  CodexAgentSettings,
} from '@shared/types'
import type { ServerAgentType } from './server-agent'

const LOCAL_CODEX_APPROVAL: CodexAgentSettings['approval'] = 'on-request'
const LOCAL_CLAUDE_PERMISSION_MODE: ClaudeCodeAgentSettings['permissionMode'] = 'default'

/**
 * 用户本机执行时不允许静默提权：Codex 至少 on-request，Claude 至少 default（会询问）。
 * 云节点保持原有配置，不把云端便利性永久改得更危险或更啰嗦。
 */
export const applyLocalExecutorRuntimePolicy = (params: {
  isLocalExecutor: boolean
  agentType: ServerAgentType
  settings?: AgentRuntimeSettings
}): AgentRuntimeSettings | undefined => {
  if (!params.isLocalExecutor) {
    return params.settings
  }

  if (params.agentType === 'Codex') {
    const base = {
      ...DEFAULT_AGENT_SETTINGS.Codex,
      ...(params.settings as Partial<CodexAgentSettings> | undefined),
    }
    return {
      ...base,
      approval: base.approval === 'never' ? LOCAL_CODEX_APPROVAL : base.approval,
    }
  }

  if (params.agentType === 'ClaudeCode') {
    const base = {
      ...DEFAULT_AGENT_SETTINGS.ClaudeCode,
      ...(params.settings as Partial<ClaudeCodeAgentSettings> | undefined),
    }
    return {
      ...base,
      permissionMode: base.planMode ? base.permissionMode : LOCAL_CLAUDE_PERMISSION_MODE,
    }
  }

  return params.settings
}
