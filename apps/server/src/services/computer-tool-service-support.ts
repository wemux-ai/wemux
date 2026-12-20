// [INPUT]: Computer tool feature gate, executor transport adapter, and structured error/lease helpers.
// [OUTPUT]: Shared helper types/functions used by computer-tool-service without owning orchestration state.
// [POS]: Support module split out of computer-tool-service to keep the orchestration service focused.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { getEnv } from '@shared/env'
import type {
  ComputerActionEvent,
  ComputerApprovalRequestRecord,
  ComputerToolCallContext,
  ComputerToolError,
  ComputerToolErrorCode,
  ComputerToolName,
  ComputerToolResult,
  ControlPlaneToExecutorMessage,
  ExecutorDescriptor,
  LeaseHolderDto,
  LeaseStateDto,
} from '@shared/types'
import { dispatchExecutorTaskMessage } from '../control-plane/executor-task-message'
import { executorRegistry } from '../control-plane/executor-registry'
import { executorWsService } from '../control-plane/executor-ws-service'
import { resolveUserFeatureFlags } from './user-experimental-settings-service'

export const MAX_COMPUTER_SCREENSHOT_BASE64_BYTES = 1024 * 1024

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])

export const isHostComputerEnvEnabled = (): boolean => {
  const raw = getEnv('WEMUX_HOST_COMPUTER_ENABLED')?.trim().toLowerCase()
  if (raw) {
    return TRUE_VALUES.has(raw)
  }
  return process.env.NODE_ENV !== 'production'
}

export type ComputerFeatureGateResult = { enabled: boolean; reason?: string }

export type ComputerToolFeatureGate = (userId: string, context: {
  executorId: string
  executorCapabilities?: string[]
  computer?: { hostCapabilities?: { screen?: { available?: boolean }; input?: { available?: boolean } } }
}) => ComputerFeatureGateResult

export const defaultComputerToolFeatureGate: ComputerToolFeatureGate = (userId, context) => {
  if (!isHostComputerEnvEnabled()) {
    return { enabled: false, reason: 'experimental.computerUse.disabled_by_env' }
  }
  const flags = resolveUserFeatureFlags(userId)
  if (!flags.computerUse) {
    return { enabled: false, reason: 'experimental.computerUse.disabled_by_user' }
  }
  const capabilities = context.executorCapabilities ?? []
  if (!capabilities.includes('host.computer') || !capabilities.includes('experimental.computerUse')) {
    return { enabled: false, reason: 'experimental.computerUse.unsupported_by_node' }
  }
  return { enabled: true }
}

export type ComputerToolExecutorAdapter = {
  isOnline(computerId: string): boolean
  getExecutor(computerId: string): import('@shared/types').ExecutorDescriptor | null
  executeTool(computerId: string, payload: {
    call: ComputerToolCallContext
    leaseId?: string
    leaseGeneration?: number
    leaseEpoch?: number
    timeoutMs?: number
  }): Promise<{
    ok: boolean
    actionId: string
    result?: ComputerToolResult
    error?: ComputerToolError
    actionEvents?: ComputerActionEvent[]
    at: string
  }>
  sendLeaseState(computerId: string, message: Extract<ControlPlaneToExecutorMessage, { type: 'executor.host-control.lease.state' }>): boolean
}

export const defaultComputerToolExecutorAdapter: ComputerToolExecutorAdapter = {
  isOnline: (computerId) => executorRegistry.getExecutor(computerId)?.status === 'online',
  getExecutor: (computerId) => executorRegistry.getExecutor(computerId),
  executeTool: (computerId, payload) => executorWsService.requestComputerTool(computerId, payload),
  sendLeaseState: (computerId, message) => dispatchExecutorTaskMessage(computerId, message),
}

export const toolError = (
  code: ComputerToolErrorCode,
  message: string,
  options: { retryable?: boolean; details?: ComputerToolError['details'] } = {},
): ComputerToolError => ({
  code,
  message,
  ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
  ...(options.details ? { details: options.details } : {}),
})

export const mapHolder = (holder?: LeaseHolderDto): { actorType: 'human' | 'bot'; id: string; name?: string } | undefined => (
  holder
    ? {
        actorType: holder.kind === 'human' ? 'human' : 'bot',
        id: holder.id,
        ...(holder.name ? { name: holder.name } : {}),
      }
    : undefined
)

export const buildApprovalCopy = (
  tool: ComputerToolName,
  args: Record<string, unknown>,
  reason: string,
): { title: string; prompt: string } => {
  if (tool === 'computer.launch_app') {
    const app = typeof args.app === 'string'
      ? args.app
      : typeof args.file === 'string'
        ? args.file.split(/[\\/]/).pop() || args.file
        : ''
    return {
      title: `BOT 请求启动应用：${app || '未知应用'}`,
      prompt: `动作：${tool}\n原因：${reason}`,
    }
  }
  if (tool === 'computer.type' && args.secret === true) {
    return {
      title: 'BOT 请求输入敏感内容（内容已隐藏）',
      prompt: `动作：${tool}\n原因：${reason}\n文本长度：${typeof args.text === 'string' ? args.text.length : 0}（内容已隐藏）`,
    }
  }
  if (tool === 'computer.key') {
    return {
      title: 'BOT 请求执行系统级按键',
      prompt: `动作：${tool}\n原因：${reason}`,
    }
  }
  return {
    title: `BOT 请求执行电脑操作：${tool.replace('computer.', '')}`,
    prompt: `动作：${tool}\n原因：${reason}\n目标：当前前台应用可能包含敏感信息，请确认后再允许。`,
  }
}

export const mapLeaseStateToExecutorMessage = (
  computerId: string,
  lease: LeaseStateDto,
  reason?: string,
): Extract<ControlPlaneToExecutorMessage, { type: 'executor.host-control.lease.state' }> => ({
  type: 'executor.host-control.lease.state',
  computerId,
  surface: 'pointer',
  status: lease.status === 'controlled' ? 'controlled' : 'free',
  ...(lease.leaseId ? { leaseId: lease.leaseId } : {}),
  ...(typeof lease.epoch === 'number' ? { generation: lease.epoch, epoch: lease.epoch } : {}),
  ...(lease.holder
    ? {
        holder: {
          actorType: lease.holder.kind === 'human' ? 'human' : 'bot',
          actorId: lease.holder.id,
          ...(lease.holder.name ? { actorName: lease.holder.name } : {}),
        },
      }
    : {}),
  ...(reason ? { reason } : {}),
  ...(lease.expiresAt ? { expiresAt: lease.expiresAt } : {}),
  at: new Date().toISOString(),
})

