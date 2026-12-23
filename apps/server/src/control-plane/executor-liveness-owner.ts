/**
 * [INPUT]: 进程级全局作用域与模块实例令牌
 * [OUTPUT]: 判断当前模块实例是否拥有执行器在线存活性巡检职责
 * [POS]: 组合构建中核心与扩展各自内联 control-plane 模块时，只允许一个实例执行存活性巡检，避免重复实例误判执行器离线
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
const EXECUTOR_LIVENESS_OWNER_KEY = Symbol.for('wemux.executor-liveness-owner')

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
