// [INPUT]: task.ack messages sent by executors and the current distributed task.
// [OUTPUT]: Whether a rejection only means temporary paused intake and the requeued task snapshot for it.
// [POS]: Pure helper used by the executor WS message handler; paused intake must never fail or drop a task.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { DistributedTask } from '@shared/types'

export const TASK_INTAKE_PAUSED_REASON_CODE = 'task_intake_paused'
const LEGACY_PAUSED_INTAKE_REASON_FRAGMENT = '暂不接收新任务'

export const isPausedIntakeTaskRejection = (message: {
  accepted?: boolean
  reason?: string
  reasonCode?: string
}): boolean => {
  if (message.accepted !== false) {
    return false
  }
  if (message.reasonCode === TASK_INTAKE_PAUSED_REASON_CODE) {
    return true
  }
  // Workers built before the stable reasonCode still sent this exact reason.
  return typeof message.reason === 'string' && message.reason.includes(LEGACY_PAUSED_INTAKE_REASON_FRAGMENT)
}

export const buildPausedIntakeRequeue = (task: DistributedTask, updatedAt: string): DistributedTask => ({
  ...task,
  status: 'queued',
  leaseExpiresAt: undefined,
  errorMessage: undefined,
  updatedAt,
})
