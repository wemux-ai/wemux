import assert from 'node:assert/strict'
import test from 'node:test'
import { buildExecutorSchedulingCandidates } from './executor-scheduling'
import type { ExecutorRecord } from './types'

const executor = (executorId: string, overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId,
  machineId: `machine-${executorId}`,
  machineName: executorId,
  name: executorId,
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 2,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-12-29T00:00:00.000Z',
  presence: {
    runningTaskIds: [],
    queuedTaskIds: [],
    intakePaused: false,
    lastHeartbeatAt: '2026-12-29T00:00:00.000Z',
  },
  ...overrides,
})

test('paused intake keeps the executor online but not accepting new tasks and ranks accepting nodes first', () => {
  const paused = executor('exec-paused', {
    presence: {
      runningTaskIds: [],
      queuedTaskIds: [],
      intakePaused: true,
      lastHeartbeatAt: '2026-12-29T00:00:00.000Z',
    },
  })
  const accepting = executor('exec-accepting')
  const candidates = buildExecutorSchedulingCandidates({
    distributedTasks: [],
    executors: [paused, accepting],
    projectBindings: [],
    projectId: 'project-1',
  })

  const pausedCandidate = candidates.find((candidate) => candidate.executor.executorId === 'exec-paused')
  const acceptingCandidate = candidates.find((candidate) => candidate.executor.executorId === 'exec-accepting')
  assert.equal(pausedCandidate?.online, true)
  assert.equal(pausedCandidate?.acceptingTasks, false)
  assert.equal(acceptingCandidate?.acceptingTasks, true)
  assert.equal(candidates[0]?.executor.executorId, 'exec-accepting')
  assert.ok(pausedCandidate?.reasons.some((reason) => reason.includes('暂停接收新任务')))
})

test('offline and legacy (no intakePaused field) executors are handled conservatively', () => {
  const offline = executor('exec-offline', {
    status: 'offline',
    presence: {
      runningTaskIds: [],
      queuedTaskIds: [],
      lastHeartbeatAt: '2026-12-29T00:00:00.000Z',
    },
  })
  const legacy = executor('exec-legacy', {
    presence: {
      runningTaskIds: [],
      queuedTaskIds: [],
      lastHeartbeatAt: '2026-12-29T00:00:00.000Z',
    },
  })
  const candidates = buildExecutorSchedulingCandidates({
    distributedTasks: [],
    executors: [offline, legacy],
    projectBindings: [],
    projectId: 'project-1',
  })
  assert.equal(candidates.find((candidate) => candidate.executor.executorId === 'exec-offline')?.acceptingTasks, false)
  assert.equal(candidates.find((candidate) => candidate.executor.executorId === 'exec-legacy')?.acceptingTasks, true)
})
