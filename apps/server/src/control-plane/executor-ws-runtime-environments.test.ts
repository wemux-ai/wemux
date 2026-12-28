import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  ExecutorDescriptor,
  ExecutorRuntimeEnvironmentsSnapshot,
  ExecutorRuntimeEnvironmentUpgradeResult,
  RuntimeEnvironmentUpgradeProgress,
} from '@shared/types'
import { executorRegistry } from './executor-registry'
import { executorRequestRoutingDeps } from './executor-node-routing'
import { executorWsService } from './executor-ws-service'
import { handleExecutorMessage } from './executor-ws-message-handler'
import type { ExecutorSocket } from './executor-ws-service-state'

const executor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'exec-1',
  machineId: 'machine-1',
  machineName: 'Mac 1',
  name: 'Mac 1',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 2,
  capabilities: [],
  labels: [],
  createdAt: '2026-12-28T00:00:00.000Z',
  ...overrides,
})

const createFakeSocket = () => {
  const sent: Array<{ type: string; requestId?: string; [key: string]: unknown }> = []
  const socket = {
    OPEN: 1,
    readyState: 1,
    send(payload: string) {
      sent.push(JSON.parse(payload) as { type: string; requestId?: string; [key: string]: unknown })
    },
    close() {},
  } as unknown as ExecutorSocket
  return { socket, sent }
}

test('runtime environment probe and upgrade flow through executor WS request/response messages', async () => {
  const { socket, sent } = createFakeSocket()
  const getSocketMock = test.mock.method(executorRegistry, 'getSocket', (executorId: string) => (
    executorId === 'exec-1' ? socket : null
  ))
  const getExecutorMock = test.mock.method(executorRegistry, 'getExecutor', (executorId: string) => (
    executorId === 'exec-1' ? executor() : null
  ))

  try {
    const snapshot: ExecutorRuntimeEnvironmentsSnapshot = {
      capturedAt: '2026-12-28T00:00:00.000Z',
      environments: [{
        id: 'opencode',
        label: 'OpenCode',
        availability: 'available',
        available: true,
        version: '1.17.3',
        upgradeSupported: true,
        upgradeAction: 'upgrade',
        upgradeStrategy: 'npm-global',
      }],
    }
    const probePromise = executorWsService.requestRuntimeEnvironments('exec-1', 5_000)
    for (let index = 0; index < 20 && sent.length < 1; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const probeRequest = sent.at(-1)
    assert.equal(probeRequest?.type, 'executor.runtime-environments.request')
    handleExecutorMessage('exec-1', JSON.stringify({
      type: 'executor.runtime-environments.response',
      executorId: 'exec-1',
      requestId: probeRequest?.requestId,
      snapshot,
      at: '2026-12-28T00:00:00.000Z',
    }))
    assert.deepEqual(await probePromise, snapshot)

    const progressEvents: RuntimeEnvironmentUpgradeProgress[] = []
    const result: ExecutorRuntimeEnvironmentUpgradeResult = {
      ok: true,
      environmentId: 'opencode',
      previousVersion: '1.17.3',
      version: '2.0.0',
      progress: [],
      startedAt: '2026-12-28T00:00:01.000Z',
      finishedAt: '2026-12-28T00:00:02.000Z',
    }
    const upgradePromise = executorWsService.requestRuntimeEnvironmentUpgrade('exec-1', {
      upgradeId: 'upgrade-1',
      environmentId: 'opencode',
      onProgress: (progress) => progressEvents.push(progress),
    }, 5_000)
    for (let index = 0; index < 20 && sent.length < 2; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    const upgradeRequest = sent.at(-1)
    assert.equal(upgradeRequest?.type, 'executor.runtime-environment.upgrade.request')
    assert.equal(upgradeRequest?.upgradeId, 'upgrade-1')
    assert.equal(upgradeRequest?.environmentId, 'opencode')

    handleExecutorMessage('exec-1', JSON.stringify({
      type: 'executor.runtime-environment.upgrade.progress',
      executorId: 'exec-1',
      requestId: upgradeRequest?.requestId,
      upgradeId: 'upgrade-1',
      environmentId: 'opencode',
      progress: {
        phase: 'installing',
        message: 'OpenCode: added 1 package',
        at: '2026-12-28T00:00:01.500Z',
      },
      at: '2026-12-28T00:00:01.500Z',
    }))
    // Mismatched upgrade ids are ignored instead of leaking progress to another request.
    handleExecutorMessage('exec-1', JSON.stringify({
      type: 'executor.runtime-environment.upgrade.progress',
      executorId: 'exec-1',
      requestId: upgradeRequest?.requestId,
      upgradeId: 'other-upgrade',
      environmentId: 'opencode',
      progress: {
        phase: 'failed',
        message: 'wrong request',
        at: '2026-12-28T00:00:01.600Z',
      },
      at: '2026-12-28T00:00:01.600Z',
    }))
    handleExecutorMessage('exec-1', JSON.stringify({
      type: 'executor.runtime-environment.upgrade.response',
      executorId: 'exec-1',
      requestId: upgradeRequest?.requestId,
      upgradeId: 'upgrade-1',
      result,
      at: '2026-12-28T00:00:02.000Z',
    }))

    assert.deepEqual(await upgradePromise, result)
    assert.equal(progressEvents.length, 1)
    assert.equal(progressEvents[0]?.phase, 'installing')
    assert.equal(progressEvents[0]?.message, 'OpenCode: added 1 package')
  } finally {
    getExecutorMock.mock.restore()
    getSocketMock.mock.restore()
  }
})

test('runtime environment requests reject when the executor is offline', async () => {
  const getSocketMock = test.mock.method(executorRegistry, 'getSocket', () => null)
  const getExecutorMock = test.mock.method(executorRegistry, 'getExecutor', (executorId: string) => (
    executorId === 'exec-1' ? executor({ status: 'offline' }) : null
  ))
  const getPersistedMock = test.mock.method(
    executorRequestRoutingDeps,
    'getPersistedExecutorFresh',
    async () => ({
      executor: executor({ status: 'offline', connectedNodeId: 'node-1' }),
      tokenHash: 'hash',
    }),
  )

  try {
    await assert.rejects(
      executorWsService.requestRuntimeEnvironments('exec-1', 1_000),
      /未在线/,
    )
    await assert.rejects(
      executorWsService.requestRuntimeEnvironmentUpgrade('exec-1', {
        upgradeId: 'upgrade-1',
        environmentId: 'opencode',
      }, 1_000),
      /未在线/,
    )
  } finally {
    getPersistedMock.mock.restore()
    getExecutorMock.mock.restore()
    getSocketMock.mock.restore()
  }
})
