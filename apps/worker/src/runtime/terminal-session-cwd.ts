// [INPUT]: Worker workspaceRoot and control-plane-requested terminal cwd.
// [OUTPUT]: Existing/created terminal working directory, defaulting container-empty roots to /workspace.
// [POS]: Worker-side terminal session cwd resolution shared by terminal session create and one-shot requests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { mkdirSync } from 'node:fs'
import { normalizeWorkspaceRoot } from '@shared/workspace-paths'
import { normalizeFilesystemPath } from './local-git-repository'
import { isManagedProjectPath, remapManagedProjectPath } from './managed-workspace-path'

export const DEFAULT_MANAGED_TERMINAL_CWD = '/workspace'

export const resolveTerminalSessionCwd = (workspaceRoot?: string, cwd?: string): string => {
  const rawWorkspaceRoot = workspaceRoot?.trim() || ''
  const effectiveWorkspaceRoot = rawWorkspaceRoot || DEFAULT_MANAGED_TERMINAL_CWD
  const normalizedWorkspaceRoot = normalizeWorkspaceRoot(effectiveWorkspaceRoot)
  const requestedCwd = cwd?.trim() || normalizedWorkspaceRoot
  const remappedCwd = remapManagedProjectPath(normalizedWorkspaceRoot, requestedCwd)
  const resolvedCwd = remappedCwd || normalizeFilesystemPath(normalizedWorkspaceRoot)

  if (isManagedProjectPath(normalizedWorkspaceRoot, resolvedCwd)) {
    mkdirSync(resolvedCwd, { recursive: true })
  }

  return resolvedCwd
}
