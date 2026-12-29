// [INPUT]: Managed-cloud gate and owner-scoped Bot dispatch requests.
// [OUTPUT]: Placement error messages/status mapping plus the default managed-cloud ensure/start adapter.
// [POS]: A2 shared placement cloud adapter used by bot-placement-service; keeps cloud gate details out of entry points.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { AppState, ExecutorDescriptor } from '@shared/types'
import type { PlacementErrorCode } from '@shared/bot-placement'
import { getManagedCloudGate } from './gate/managed-cloud-gate'
import { ensureManagedCloudExecutor, startManagedCloudExecutor } from './managed-cloud-lifecycle'

export const BOT_PLACEMENT_SERVICE_ERROR_MESSAGES = {
  bot_not_found: 'BOT 不存在或不属于当前账号。',
  invalid_request: '请求参数无效。',
  node_not_found: '目标节点不存在。',
  node_offline: '目标节点当前离线。',
  node_not_allowed: '目标节点不可见或不属于当前账号。',
  node_not_approved: '目标电脑尚未通过所有者批准。',
  node_revoked: '目标电脑已被撤销。',
  computer_offline: '目标电脑当前离线，无法执行任务。',
  bot_computer_mismatch: '目标节点与该 BOT 已绑定的电脑不一致。',
  capability_mismatch: '目标节点能力不满足工作项需求。',
  quota_exceeded: '目标节点配额不足。',
  cloud_provider_disabled: '托管云节点当前不可用。',
  cloud_start_failed: '托管云节点启动失败。',
  no_eligible_node: '没有可用的执行节点。',
  agent_choice_disabled: 'BOT 策略未允许 Bot 自主选择节点。',
  session_node_locked: '当前会话节点已锁定，不能在运行中切换节点。',
} as const


export interface BotPlacementCloudResultSuccess {
  ok: true
  executorId: string
  displayName?: string
  executor?: ExecutorDescriptor
}

export type BotPlacementCloudResult =
  | BotPlacementCloudResultSuccess
  | { ok: false; code: PlacementErrorCode; message: string }

export interface BotPlacementCloudAdapter {
  isAvailable(): boolean
  ensureHeadless(params: {
    ownerUserId: string
    workspaceId?: string
    state: AppState
  }): Promise<BotPlacementCloudResult>
  startManagedExecutor(params: {
    ownerUserId: string
    executorId: string
    workspaceId?: string
    state: AppState
  }): Promise<BotPlacementCloudResult>
}


const errorMessageOf = (error: unknown) => (
  error instanceof Error ? error.message : typeof error === 'string' ? error : ''
)

export type BotPlacementFailureStatus = 402 | 403 | 404 | 409 | 503

export const botPlacementFailureStatus = (code: PlacementErrorCode | 'bot_not_found'): BotPlacementFailureStatus => {
  if (code === 'bot_not_found' || code === 'node_not_found') return 404
  if (code === 'quota_exceeded') return 402
  if (code === 'computer_offline' || code === 'node_offline' || code === 'cloud_provider_disabled' || code === 'cloud_start_failed' || code === 'no_eligible_node') {
    return 503
  }
  if (code === 'capability_mismatch' || code === 'session_node_locked' || code === 'bot_computer_mismatch') return 409
  return 403
}

export const createDefaultBotPlacementCloudAdapter = (): BotPlacementCloudAdapter => {
  const isAvailable = () => {
    try {
      return getManagedCloudGate().isDevOnlyEnabled()
    } catch {
      return false
    }
  }
  const ensureAvailable = (): { ok: true } | { ok: false; code: PlacementErrorCode; message: string } => {
    const gate = getManagedCloudGate()
    try {
      gate.ensureDevOnlyAccess()
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        code: 'cloud_provider_disabled',
        message: errorMessageOf(error) || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.cloud_provider_disabled,
      }
    }
  }
  const mapCloudStartError = (error: unknown): { ok: false; code: PlacementErrorCode; message: string } => {
    const gate = getManagedCloudGate()
    if (gate.isUsageLimitError(error)) {
      return {
        ok: false,
        code: 'quota_exceeded',
        message: errorMessageOf(error) || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.quota_exceeded,
      }
    }
    const message = errorMessageOf(error)
    if (!isAvailable() || /not available|disabled|not configured|not enabled|未开放|未配置/i.test(message)) {
      return {
        ok: false,
        code: 'cloud_provider_disabled',
        message: message || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.cloud_provider_disabled,
      }
    }
    return {
      ok: false,
      code: 'cloud_start_failed',
      message: message || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.cloud_start_failed,
    }
  }
  const ensureUsage = async (
    state: AppState,
    ownerUserId: string,
  ): Promise<{ ok: true } | { ok: false; code: PlacementErrorCode; message: string }> => {
    const gate = getManagedCloudGate()
    try {
      await gate.ensureUsageAccess({ state, userId: ownerUserId })
      return { ok: true }
    } catch (error) {
      if (gate.isUsageLimitError(error)) {
        return {
          ok: false,
          code: 'quota_exceeded',
          message: errorMessageOf(error) || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.quota_exceeded,
        }
      }
      return {
        ok: false,
        code: 'cloud_start_failed',
        message: errorMessageOf(error) || BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.cloud_start_failed,
      }
    }
  }

  return {
    isAvailable,
    async ensureHeadless({ ownerUserId, workspaceId, state }) {
      const available = ensureAvailable()
      if (!available.ok) return available
      const usage = await ensureUsage(state, ownerUserId)
      if (!usage.ok) return usage
      try {
        const result = await ensureManagedCloudExecutor({
          config: state.config,
          ownerUserId,
          workspaceId,
          projects: state.projects,
        })
        const executor = result?.executor as ExecutorDescriptor | undefined
        const executorId = typeof executor?.executorId === 'string' ? executor.executorId.trim() : ''
        if (!executorId) {
          return {
            ok: false,
            code: 'cloud_start_failed',
            message: BOT_PLACEMENT_SERVICE_ERROR_MESSAGES.cloud_start_failed,
          }
        }
        return {
          ok: true,
          executorId,
          displayName: executor?.name?.trim() || undefined,
          executor: executor ?? undefined,
        }
      } catch (error) {
        return mapCloudStartError(error)
      }
    },
    async startManagedExecutor({ ownerUserId, executorId, workspaceId, state }) {
      const available = ensureAvailable()
      if (!available.ok) return available
      const usage = await ensureUsage(state, ownerUserId)
      if (!usage.ok) return usage
      try {
        const started = await startManagedCloudExecutor({
          config: state.config,
          executorId,
          workspaceId,
          ownerUserId,
          projects: state.projects,
        })
        const executor = started as ExecutorDescriptor | undefined
        return {
          ok: true,
          executorId: typeof executor?.executorId === 'string' && executor.executorId.trim()
            ? executor.executorId.trim()
            : executorId,
          displayName: executor?.name?.trim() || undefined,
          executor: executor ?? undefined,
        }
      } catch (error) {
        return mapCloudStartError(error)
      }
    },
  }
}

