/**
 * [INPUT]: Calling user plus source/target executor records.
 * [OUTPUT]: Allow/deny decision for cross-node file transfer.
 * [POS]: Control-plane authorization for LAN Direct and cloud-relay transfers.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { nodesShareTransferScope } from '@shared/file-transfer'
import type { ExecutorRecord } from '@shared/types'
import { isExecutorVisibleToUser } from '../control-plane/collaboration'

export const assertFileTransferAccess = (params: {
  userId: string
  source: ExecutorRecord | null | undefined
  target: ExecutorRecord | null | undefined
}) => {
  if (!params.source || !params.target) {
    return { ok: false as const, message: '源节点或目标节点不存在。' }
  }
  if (!isExecutorVisibleToUser(params.source, params.userId) || !isExecutorVisibleToUser(params.target, params.userId)) {
    return { ok: false as const, message: '无权访问源节点或目标节点。' }
  }
  if (!nodesShareTransferScope({
    sourceOwnerUserId: params.source.ownerUserId,
    targetOwnerUserId: params.target.ownerUserId,
    sourceWorkspaceIds: params.source.workspaceIds,
    targetWorkspaceIds: params.target.workspaceIds,
  })) {
    return { ok: false as const, message: '源节点与目标节点不属于同一用户或同一组织。' }
  }
  return { ok: true as const, source: params.source, target: params.target }
}

export const isLanDirectEligible = (executor: Pick<ExecutorRecord, 'executorSource' | 'runtimeClass' | 'transferListenPort' | 'status'>) => (
  executor.status === 'online'
  && executor.executorSource !== 'managed-cloud'
  && executor.runtimeClass !== 'managed-worker'
  && typeof executor.transferListenPort === 'number'
  && executor.transferListenPort > 0
)
