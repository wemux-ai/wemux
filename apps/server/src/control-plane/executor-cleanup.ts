// [INPUT]: Deleted/revoked executor id and control-plane project bindings.
// [OUTPUT]: Side-effect cleanup of project bindings and preferred executor references.
// [POS]: Shared cleanup path reused by executor deletion and Computer revoke/reject/self-unpair.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { loadState, saveProject } from '../storage/app-state-store'
import { deactivateProjectBinding, listProjectBindings } from '../storage/distributed-task-store'

export const cleanupDeletedExecutorReferences = (executorId: string) => {
  for (const binding of listProjectBindings().filter((item) => item.nodeId === executorId)) {
    deactivateProjectBinding(binding.projectId, binding.nodeId)
  }

  for (const project of loadState().projects.filter((item) => item.preferredExecutorId === executorId)) {
    saveProject({
      ...project,
      preferredExecutorId: undefined,
    })
  }
}
