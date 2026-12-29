import assert from 'node:assert/strict'
import test from 'node:test'
import type { DistributedTask } from '@shared/types'
import { createPromptQueue, createPromptQueueState } from './prompt-queue'
import { handleTaskMessage } from './task'
import type { ControlPlaneMessageHandlerParams } from './types'

const buildTask = (id: string): DistributedTask => ({
  id,
  projectId: 'project-1',
  title: 'intake pause test',
  description: 'test',
  status: 'pending',
  executorNodeId: 'executor-1',
  idempotencyKey: `key-${id}`,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} as unknown as DistributedTask)

const buildTaskParams = (options: {
  paused: boolean
  sent: unknown[]
  assignedTasks?: Map<string, unknown>
  queuedTaskIds?: string[]
  onDrain?: () => void
}) => {
  const assignedTasks = (options.assignedTasks ?? new Map()) as ControlPlaneMessageHandlerParams['assignedTasks']
  let queuedTaskIds = options.queuedTaskIds ?? []
  const params: ControlPlaneMessageHandlerParams = {
    expectedSocket: {} as WebSocket,
    getConnection: () => null,
    getCurrentSocket: () => undefined,
    send: (message) => {
      options.sent.push(message)
      return true
    },
    requestShutdown: () => {},
    openTerminalSession: (() => {}) as unknown as ControlPlaneMessageHandlerParams['openTerminalSession'],
    runTerminalCommand: (() => {}) as unknown as ControlPlaneMessageHandlerParams['runTerminalCommand'],
    terminalSessions: {} as ControlPlaneMessageHandlerParams['terminalSessions'],
    assignedTasks,
    activeExecutions: new Map(),
    getConfig: () => ({ executorId: 'executor-1' }) as ReturnType<ControlPlaneMessageHandlerParams['getConfig']>,
    setConfig: () => {},
    getQueuedTaskIds: () => queuedTaskIds,
    setQueuedTaskIds: (taskIds) => {
      queuedTaskIds = taskIds
    },
    getRunningTaskIds: () => [],
    setRunningTaskIds: () => {},
    isIntakePaused: () => options.paused,
    syncRuntimeState: () => {},
    drainExecutionQueue: () => options.onDrain?.(),
  }
  return { params, assignedTasks, getQueuedTaskIds: () => queuedTaskIds }
}

test('paused local intake rejects new task assignments without queueing or starting work', () => {
  const sent: unknown[] = []
  let drainCount = 0
  const { params, assignedTasks, getQueuedTaskIds } = buildTaskParams({
    paused: true,
    sent,
    onDrain: () => { drainCount += 1 },
  })
  const task = buildTask('task-paused')

  handleTaskMessage({
    type: 'task.assign',
    task,
    at: new Date().toISOString(),
  } as Parameters<typeof handleTaskMessage>[0], params)

  assert.equal(assignedTasks.size, 0)
  assert.deepEqual(getQueuedTaskIds(), [])
  assert.equal(drainCount, 0)
  assert.deepEqual(sent, [{
    type: 'task.ack',
    taskId: 'task-paused',
    idempotencyKey: 'key-task-paused',
    executorId: 'executor-1',
    accepted: false,
    reason: '本地节点正在等待现有任务结束并退出，暂不接收新任务。',
    reasonCode: 'task_intake_paused',
  }])
})

test('unpaused intake still accepts new task assignments normally', () => {
  const sent: unknown[] = []
  let drainCount = 0
  const { params, assignedTasks, getQueuedTaskIds } = buildTaskParams({
    paused: false,
    sent,
    onDrain: () => { drainCount += 1 },
  })
  const task = buildTask('task-normal')

  handleTaskMessage({
    type: 'task.assign',
    task,
    at: new Date().toISOString(),
  } as Parameters<typeof handleTaskMessage>[0], params)

  assert.equal(assignedTasks.size, 1)
  assert.deepEqual(getQueuedTaskIds(), ['task-normal'])
  assert.equal(drainCount, 1)
  assert.equal((sent[0] as { type?: string }).type, 'task.ack')
  assert.equal((sent[0] as { accepted?: boolean }).accepted, true)
})

test('paused local intake rejects new agent prompt requests without queueing them', () => {
  const sent: unknown[] = []
  const state = createPromptQueueState()
  const queue = createPromptQueue({
    expectedSocket: {} as WebSocket,
    getConnection: () => null,
    getCurrentSocket: () => undefined,
    send: (message) => {
      sent.push(message)
      return true
    },
    requestShutdown: () => {},
    openTerminalSession: (() => {}) as unknown as ControlPlaneMessageHandlerParams['openTerminalSession'],
    runTerminalCommand: (() => {}) as unknown as ControlPlaneMessageHandlerParams['runTerminalCommand'],
    terminalSessions: {} as ControlPlaneMessageHandlerParams['terminalSessions'],
    assignedTasks: new Map(),
    activeExecutions: new Map(),
    getConfig: () => ({ executorId: 'executor-1' }) as ReturnType<ControlPlaneMessageHandlerParams['getConfig']>,
    setConfig: () => {},
    getQueuedTaskIds: () => [],
    setQueuedTaskIds: () => {},
    getRunningTaskIds: () => [],
    setRunningTaskIds: () => {},
    isIntakePaused: () => true,
    syncRuntimeState: () => {},
    drainExecutionQueue: () => {},
    promptQueueState: state,
  })

  queue.handlePromptMessage({
    type: 'executor.agent.prompt.request',
    requestId: 'prompt-intake-paused',
    agentType: 'Codex',
    cwd: '/tmp/project',
    title: 'test',
    prompt: 'continue',
    at: new Date().toISOString(),
  })

  assert.equal(state.pendingPromptRequests.size, 0)
  assert.deepEqual(sent, [{
    type: 'executor.agent.prompt.response',
    executorId: 'executor-1',
    requestId: 'prompt-intake-paused',
    result: {
      ok: false,
      output: '本机节点正在等待现有任务结束并退出，暂不接收新任务。',
      retryable: true,
      reasonCode: 'task_intake_paused',
    },
    at: (sent[0] as { at: string }).at,
  }])
})
