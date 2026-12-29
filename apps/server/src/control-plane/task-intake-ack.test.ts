import assert from 'node:assert/strict'
import test from 'node:test'
import type { DistributedTask } from '@shared/types'
import {
  TASK_INTAKE_PAUSED_REASON_CODE,
  buildPausedIntakeRequeue,
  isPausedIntakeTaskRejection,
} from './task-intake-ack'

const task = (): DistributedTask => ({
  id: 'task-1',
  originTaskId: 'origin-1',
  projectId: 'project-1',
  agentType: 'OpenCode',
  repoUrl: 'https://example.com/repo.git',
  defaultBranch: 'main',
  baseCommit: 'abc123',
  description: 'demo',
  status: 'assigned',
  priority: 'none',
  timeoutSec: 300,
  originNodeId: 'node-origin',
  executorNodeId: 'executor-1',
  returnMode: 'branch',
  syncBackStrategy: 'none',
  idempotencyKey: 'idem-1',
  retryCount: 0,
  leaseExpiresAt: '2026-12-29T04:00:30.000Z',
  errorMessage: 'old error',
  createdAt: '2026-12-29T04:00:00.000Z',
  updatedAt: '2026-12-29T04:00:00.000Z',
})

test('paused intake rejection is stable-code or legacy-text identified and never a terminal failure', () => {
  assert.equal(isPausedIntakeTaskRejection({ accepted: false, reasonCode: TASK_INTAKE_PAUSED_REASON_CODE }), true)
  assert.equal(isPausedIntakeTaskRejection({
    accepted: false,
    reason: '本地节点正在等待现有任务结束并退出，暂不接收新任务。',
  }), true)
  assert.equal(isPausedIntakeTaskRejection({ accepted: false, reason: 'unsupported repository' }), false)
  assert.equal(isPausedIntakeTaskRejection({ accepted: true, reasonCode: TASK_INTAKE_PAUSED_REASON_CODE }), false)
})

test('requeue clears the lease/error and keeps identity so the task can be dispatched later', () => {
  const original = task()
  const requeued = buildPausedIntakeRequeue(original, '2026-12-29T04:01:00.000Z')
  assert.equal(requeued.status, 'queued')
  assert.equal(requeued.leaseExpiresAt, undefined)
  assert.equal(requeued.errorMessage, undefined)
  assert.equal(requeued.id, original.id)
  assert.equal(requeued.idempotencyKey, original.idempotencyKey)
  assert.equal(requeued.executorNodeId, 'executor-1')
  assert.equal(requeued.retryCount, original.retryCount)
  assert.equal(requeued.updatedAt, '2026-12-29T04:01:00.000Z')
  assert.equal(original.status, 'assigned')
})
