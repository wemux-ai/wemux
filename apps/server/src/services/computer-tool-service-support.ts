// [INPUT]: Computer tool feature gate, executor transport adapter, active-window preflight metadata, and structured error/lease helpers.
// [OUTPUT]: Shared helper types/functions (including redacted preflight active-window lookup) used by computer-tool-service without owning orchestration state.
// [POS]: Support module split out of computer-tool-service to keep the orchestration service focused.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'

import { getEnv } from '@shared/env'
import type {
  ComputerActionEvent,
  ComputerApprovalRequestRecord,
  ComputerToolCallContext,
  ComputerToolError,
  ComputerToolErrorCode,
  ComputerToolName,
  ComputerToolResult,
  ComputerWindowInfo,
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
  /** Optional read-only preflight metadata for server-side risk classification. */
  getActiveWindow?(computerId: string): Promise<ComputerWindowInfo | null>
  /** Optional read-only window list so window-targeted tools classify the target window, not the frontmost one. */
  listWindows?(computerId: string): Promise<ComputerWindowInfo[]>
  sendLeaseState(computerId: string, message: Extract<ControlPlaneToExecutorMessage, { type: 'executor.host-control.lease.state' }>): boolean
}

const readPreflightWindowInfo = (value: unknown): ComputerWindowInfo | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const boundsRecord = record.bounds && typeof record.bounds === 'object' && !Array.isArray(record.bounds)
    ? record.bounds as Record<string, unknown>
    : null
  const x = typeof boundsRecord?.x === 'number' && Number.isFinite(boundsRecord.x) ? boundsRecord.x : 0
  const y = typeof boundsRecord?.y === 'number' && Number.isFinite(boundsRecord.y) ? boundsRecord.y : 0
  const width = typeof boundsRecord?.width === 'number' && Number.isFinite(boundsRecord.width) ? boundsRecord.width : 0
  const height = typeof boundsRecord?.height === 'number' && Number.isFinite(boundsRecord.height) ? boundsRecord.height : 0
  const appName = typeof record.appName === 'string' ? record.appName : ''
  const title = typeof record.title === 'string' ? record.title : ''
  if (!appName && !title) {
    return null
  }
  return {
    windowId: typeof record.windowId === 'string' || typeof record.windowId === 'number'
      ? String(record.windowId)
      : '',
    appName,
    ...(typeof record.bundleId === 'string' && record.bundleId ? { bundleId: record.bundleId } : {}),
    title,
    bounds: { x, y, width, height },
    ...(typeof record.displayId === 'string' && record.displayId ? { displayId: record.displayId } : {}),
    isActive: record.isActive === true,
    isOnScreen: record.isOnScreen === true,
  }
}

export const defaultComputerToolExecutorAdapter: ComputerToolExecutorAdapter = {
  isOnline: (computerId) => executorRegistry.getExecutor(computerId)?.status === 'online',
  getExecutor: (computerId) => executorRegistry.getExecutor(computerId),
  executeTool: (computerId, payload) => executorWsService.requestComputerTool(computerId, payload),
  async getActiveWindow(computerId) {
    const at = new Date().toISOString()
    try {
      const response = await executorWsService.requestComputerTool(computerId, {
        call: {
          requestId: randomUUID(),
          computerId,
          botId: 'risk-preflight',
          ownerUserId: 'risk-preflight',
          tool: 'computer.active_window',
          arguments: {},
          timeoutMs: 3_000,
          at,
        },
        timeoutMs: 3_000,
      })
      if (!response.ok) {
        return null
      }
      return readPreflightWindowInfo(response.result?.window)
    } catch {
      return null
    }
  },
  async listWindows(computerId) {
    const at = new Date().toISOString()
    const response = await executorWsService.requestComputerTool(computerId, {
      call: {
        requestId: randomUUID(),
        computerId,
        botId: 'risk-preflight',
        ownerUserId: 'risk-preflight',
        tool: 'computer.list_windows',
        arguments: { includeOffscreen: true },
        timeoutMs: 3_000,
        at,
      },
      timeoutMs: 3_000,
    })
    if (!response.ok || !Array.isArray(response.result?.windows)) {
      throw new Error(response.error?.message || '电脑未返回窗口列表。')
    }
    return response.result.windows
      .map((item) => readPreflightWindowInfo(item))
      .filter((item): item is ComputerWindowInfo => item !== null)
  },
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
  if (tool === 'computer.act_window') {
    const action = args.action === 'set_text' ? '写入文本（内容已隐藏）' : '点击元素'
    return {
      title: 'BOT 请求在指定窗口执行一次操作',
      prompt: `动作：${tool}\n原因：${reason}\n窗口：${typeof args.windowId === 'string' ? args.windowId : '未知'}\n元素：${typeof args.ref === 'string' ? args.ref : '未知'}\n操作：${action}\n目标窗口所属应用可能包含敏感信息，请确认后再允许。`,
    }
  }
  if (tool === 'computer.read_window') {
    return {
      title: 'BOT 请求读取指定窗口的无障碍内容',
      prompt: `动作：${tool}\n原因：${reason}\n窗口：${typeof args.windowId === 'string' ? args.windowId : '未知'}\n目标窗口所属应用或标题可能包含敏感信息（密码框值始终隐藏），请确认后再允许读取。`,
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

