// [INPUT]: 云节点输入
// [OUTPUT]: 云节点契约
// [POS]: managed cloud 类型
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const MANAGED_CLOUD_AUTO_EXECUTOR_ID = 'managed-cloud:auto'

export const isManagedCloudAutoExecutorId = (executorId?: string | null) => {
  return executorId?.trim() === MANAGED_CLOUD_AUTO_EXECUTOR_ID
}

type ManagedCloudExecutorLike = {
  executorSource?: string | null
  managedBy?: string | null
  runtimeClass?: string | null
}

/** 判断执行节点是否由托管云提供（存量 managedBy='vibemux' 也按托管处理）。 */
export const isManagedCloudExecutor = (executor?: ManagedCloudExecutorLike | null) => {
  if (!executor) {
    return false
  }

  return executor.executorSource === 'managed-cloud'
    || executor.managedBy === 'wemux'
    || executor.managedBy === 'vibemux'
    || executor.runtimeClass === 'managed-worker'
}
