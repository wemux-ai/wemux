// [INPUT]: Executor identity/source/workspaceRoot and optional browser-requested terminal cwd.
// [OUTPUT]: Safe remapped terminal cwd for local executors and managed-cloud containers.
// [POS]: Shared server-side terminal cwd resolution for executor HTTP and WebSocket terminal routes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ExecutorRecord } from '@shared/types'
import { isManagedCloudExecutor } from '@shared/managed-cloud'
import { remapManagedWorkspaceProjectPath } from './workspace-repo-path'

export const MANAGED_CLOUD_TERMINAL_DEFAULT_CWD = '/workspace'

export const resolveExecutorTerminalCwd = (
  executor: Pick<ExecutorRecord, 'workspaceRoot' | 'executorSource' | 'managedBy' | 'runtimeClass'>,
  requestedCwd?: string,
): string | undefined => {
  const remapped = remapManagedWorkspaceProjectPath(executor.workspaceRoot, requestedCwd)
  if (remapped) {
    return remapped
  }

  if (isManagedCloudExecutor(executor)) {
    return executor.workspaceRoot?.trim() || MANAGED_CLOUD_TERMINAL_DEFAULT_CWD
  }

  return undefined
}
