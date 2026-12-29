// [INPUT]: Managed-cloud gate ensure/start/stop requests from public control-plane entry points.
// [OUTPUT]: Per-owner in-flight serialization, reconnect keep policy, and fail-closed stop results.
// [POS]: Public managed-cloud lifecycle coordinator. Container create/delete still belongs to the registered gate implementation.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  getManagedCloudGate,
  type ManagedCloudExecutorStartParams,
} from './gate/managed-cloud-gate'

const inflight = new Map<string, Promise<unknown>>()

export class ManagedCloudStopError extends Error {
  readonly statusCode = 409

  constructor(message: string) {
    super(message)
    this.name = 'ManagedCloudStopError'
  }
}

export const resetManagedCloudLifecycleLocksForTests = () => {
  inflight.clear()
}

const readTrimmedString = (value: unknown) => (
  typeof value === 'string' ? value.trim() : ''
)

const resolveOwnerLockKey = (params: Record<string, unknown>, fallback: string) => {
  return readTrimmedString(params.ownerUserId) || fallback
}

const withInflightLock = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const existing = inflight.get(key)
  if (existing) {
    return existing as Promise<T>
  }

  const pending = run().finally(() => {
    if (inflight.get(key) === pending) {
      inflight.delete(key)
    }
  })
  inflight.set(key, pending)
  return pending
}

const isFailedStopResult = (result: unknown) => {
  if (!result || typeof result !== 'object') {
    return false
  }

  const record = result as Record<string, unknown>
  return record.ok === false
    || record.deleted === false
    || record.cleaned === false
    || record.stopped === false
}

const readStopFailureMessage = (result: unknown) => {
  if (result && typeof result === 'object' && typeof (result as { message?: unknown }).message === 'string') {
    const message = (result as { message: string }).message.trim()
    if (message) {
      return message
    }
  }
  return '托管云节点容器删除失败，节点尚未回收。'
}

/** 同一用户并发 ensure 共用一次底层创建，避免重复拉起容器。 */
export const ensureManagedCloudExecutor = async (params: ManagedCloudExecutorStartParams) => {
  const key = `ensure:${resolveOwnerLockKey(params, 'anonymous')}`
  return withInflightLock(key, () => getManagedCloudGate().ensureExecutor(params))
}

/** 同一用户/节点并发 start 共用一次底层启动。 */
export const startManagedCloudExecutor = async (params: ManagedCloudExecutorStartParams) => {
  const executorId = readTrimmedString(params.executorId)
  const key = `start:${resolveOwnerLockKey(params, executorId || 'anonymous')}`
  return withInflightLock(key, () => getManagedCloudGate().startExecutor(params))
}

/**
 * 停止托管节点。底层删除失败时抛错，调用方不得把节点标成已回收/已删除。
 * 公开版默认 gate 返回 null，视为无需清理。
 */
export const stopManagedCloudExecutor = async (params: Record<string, unknown>) => {
  const result = await getManagedCloudGate().stopExecutor(params)
  if (isFailedStopResult(result)) {
    throw new ManagedCloudStopError(readStopFailureMessage(result))
  }
  return result
}

/**
 * 执行器 WebSocket 重连只恢复控制面连接，不得停止或删除仍在运行的托管容器。
 */
export const resolveManagedCloudReconnectAction = (_params?: {
  executorStatus?: string | null
  lifecycleState?: string | null
}): 'keep' => 'keep'

export const normalizeManagedCloudLifecycleForDisplay = <T extends {
  status?: string | null
  managedCloudLifecycle?: {
    state?: string
    stoppedAt?: string
    stopReason?: string
  } | null
}>(executor: T): T => {
  const lifecycle = executor.managedCloudLifecycle
  if (!lifecycle || executor.status !== 'online' || lifecycle.state === 'active') {
    return executor
  }

  return {
    ...executor,
    managedCloudLifecycle: {
      ...lifecycle,
      state: 'active',
      stoppedAt: undefined,
      stopReason: undefined,
    },
  }
}
