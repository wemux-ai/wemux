/**
 * [INPUT]: 进程级全局作用域与模块实例令牌
 * [OUTPUT]: 判活所有权和同进程内只读的执行器状态查询
 * [POS]: 组合构建中核心与扩展各自内联 control-plane 模块时，只允许一个实例执行存活性巡检，避免重复实例误判执行器离线
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
const EXECUTOR_LIVENESS_OWNER_KEY = Symbol.for('wemux.executor-liveness-owner')
const PRESENCE_READER_KEY = Symbol.for('wemux.executor-presence-reader')

// Bundled extensions have a separate registry. Only the socket owner receives
// live updates. Give other bundles a snapshot without sharing the writable map.
export const getOwnerPresenceReader = <T>(
  scope: Record<symbol, unknown>,
  isOwner: boolean,
  read: (id: string) => T | undefined,
): ((id: string) => T | undefined) => {
  if (isOwner) {
    scope[PRESENCE_READER_KEY] = (id: string) => structuredClone(read(id))
    return read
  }
  return (id) => {
    const ownerRead = scope[PRESENCE_READER_KEY] as ((key: string) => T | undefined) | undefined
    return ownerRead ? ownerRead(id) : read(id)
  }
}

export const claimExecutorLivenessOwnership = (
  scope: Record<symbol, unknown>,
  token: symbol,
): boolean => {
  const current = scope[EXECUTOR_LIVENESS_OWNER_KEY]
  if (current) {
    return current === token
  }

  scope[EXECUTOR_LIVENESS_OWNER_KEY] = token
  return true
}
