// [INPUT]: 执行节点归属（本机 / 托管云）与 Agent runtime settings
// [OUTPUT]: 下发到 worker 的 runtime settings（本机强制安全审批）
// [POS]: Bot 对话与工作区会话执行前的本机权限策略边界
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { DEFAULT_AGENT_SETTINGS, LOCAL_PI_TOOL_APPROVAL_ENV } from '@shared/agent-config'
import { isManagedCloudExecutor } from '@shared/managed-cloud'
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

/**
 * Pi 没有内建 approval policy，本机执行通过 runtime env 打开工具确认门禁。
 * 只注入本机 Pi，云节点保持原样。
 */
export const applyLocalExecutorRuntimeEnv = (params: {
  isLocalExecutor: boolean
  agentType: ServerAgentType
  runtimeEnv?: Record<string, string>
}): Record<string, string> | undefined => {
  if (!params.isLocalExecutor || params.agentType !== 'Pi') {
    return params.runtimeEnv
  }

  return {
    ...(params.runtimeEnv ?? {}),
    [LOCAL_PI_TOOL_APPROVAL_ENV]: '1',
  }
}

/** 只依赖执行节点的归属字段，避免策略层耦合完整 ExecutorRecord。 */
export type LocalExecutorLike = {
  executorSource?: string | null
  managedBy?: string | null
  runtimeClass?: string | null
}

/**
 * 本机 / 托管云归属判定 + 两条本机策略的统一入口。
 * Bot 私聊与工作区会话必须共用这一口径，避免任一执行路径绕开本机审批。
 */
export const resolveLocalExecutorRuntimeOverrides = (params: {
  executor?: LocalExecutorLike | null
  isManagedExecutor: (executor?: LocalExecutorLike | null) => boolean
  agentType: ServerAgentType
  settings?: AgentRuntimeSettings
  runtimeEnv?: Record<string, string>
}) => {
  const isLocalExecutor = !params.isManagedExecutor(params.executor)
    && !isManagedCloudExecutor(params.executor)

  return {
    isLocalExecutor,
    settings: applyLocalExecutorRuntimePolicy({
      isLocalExecutor,
      agentType: params.agentType,
      settings: params.settings,
    }),
    runtimeEnv: applyLocalExecutorRuntimeEnv({
      isLocalExecutor,
      agentType: params.agentType,
      runtimeEnv: params.runtimeEnv,
    }),
  }
}
