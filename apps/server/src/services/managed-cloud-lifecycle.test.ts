// [INPUT]: Fake managed-cloud gate implementations for concurrency, reconnect, and stop-failure cases.
// [OUTPUT]: Public lifecycle coordinator regression coverage for the three hosted-cloud P0s.
// [POS]: Server unit tests for managed-cloud-lifecycle.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getManagedCloudGate,
  openSourceManagedCloudGate,
  registerManagedCloudGate,
  type ManagedCloudGate,
} from './gate/managed-cloud-gate'
import {
  ensureManagedCloudExecutor,
  ManagedCloudStopError,
  normalizeManagedCloudLifecycleForDisplay,
  resetManagedCloudLifecycleLocksForTests,
  resolveManagedCloudReconnectAction,
  startManagedCloudExecutor,
  stopManagedCloudExecutor,
} from './managed-cloud-lifecycle'

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const withGate = async (overrides: Partial<ManagedCloudGate>, run: () => Promise<void>) => {
  const original = getManagedCloudGate()
  registerManagedCloudGate({
    ...openSourceManagedCloudGate,
    ...overrides,
  })
  resetManagedCloudLifecycleLocksForTests()
  try {
    await run()
  } finally {
    registerManagedCloudGate(original)
    resetManagedCloudLifecycleLocksForTests()
  }
}

test('P0-1 concurrent ensure for the same user creates only one managed executor', async () => {
  let ensureCalls = 0
  await withGate({
    async ensureExecutor() {
      ensureCalls += 1
      await delay(40)
      return { executor: { executorId: 'cloud-exec-1' }, created: ensureCalls === 1 }
    },
  }, async () => {
    const [first, second, third] = await Promise.all([
      ensureManagedCloudExecutor({ ownerUserId: 'user-a' }),
      ensureManagedCloudExecutor({ ownerUserId: 'user-a' }),
      ensureManagedCloudExecutor({ ownerUserId: 'user-a' }),
    ])

    assert.equal(ensureCalls, 1)
    assert.equal(first.executor.executorId, 'cloud-exec-1')
    assert.equal(second.executor.executorId, 'cloud-exec-1')
    assert.equal(third.executor.executorId, 'cloud-exec-1')
  })
})

test('P0-1 concurrent start for the same user shares one in-flight start', async () => {
  let startCalls = 0
  await withGate({
    async startExecutor() {
      startCalls += 1
      await delay(40)
      return { executorId: 'cloud-exec-1', status: 'online' }
    },
  }, async () => {
    const results = await Promise.all([
      startManagedCloudExecutor({ ownerUserId: 'user-a', executorId: 'cloud-exec-1' }),
      startManagedCloudExecutor({ ownerUserId: 'user-a', executorId: 'cloud-exec-1' }),
    ])

    assert.equal(startCalls, 1)
    assert.equal(results[0]?.status, 'online')
    assert.equal(results[1]?.status, 'online')
  })
})

test('P0-1 concurrent ensure for different users stays independent', async () => {
  const owners: string[] = []
  await withGate({
    async ensureExecutor(params) {
      owners.push(String(params.ownerUserId))
      await delay(20)
      return { executor: { executorId: `cloud-${params.ownerUserId}` } }
    },
  }, async () => {
    const [first, second] = await Promise.all([
      ensureManagedCloudExecutor({ ownerUserId: 'user-a' }),
      ensureManagedCloudExecutor({ ownerUserId: 'user-b' }),
    ])

    assert.deepEqual(owners.sort(), ['user-a', 'user-b'])
    assert.equal(first.executor.executorId, 'cloud-user-a')
    assert.equal(second.executor.executorId, 'cloud-user-b')
  })
})

test('P0-2 reconnect keeps a running managed cloud container', () => {
  assert.equal(resolveManagedCloudReconnectAction({
    executorStatus: 'online',
    lifecycleState: 'active',
  }), 'keep')
  assert.equal(resolveManagedCloudReconnectAction({
    executorStatus: 'offline',
    lifecycleState: 'active',
  }), 'keep')
})

test('P0-3 stop failure is fail-closed and does not report recycled', async () => {
  await withGate({
    async stopExecutor() {
      return { ok: false, deleted: false, message: 'docker rm failed' }
    },
  }, async () => {
    await assert.rejects(
      () => stopManagedCloudExecutor({ executorId: 'cloud-exec-1', cleanup: true }),
      (error: unknown) => {
        assert.ok(error instanceof ManagedCloudStopError)
        assert.equal(error.statusCode, 409)
        assert.match(error.message, /docker rm failed/)
        return true
      },
    )
  })
})

test('P0-3 successful stop and open-source no-op stop remain allowed', async () => {
  await withGate({
    async stopExecutor() {
      return { ok: true, deleted: true }
    },
  }, async () => {
    assert.deepEqual(await stopManagedCloudExecutor({ executorId: 'cloud-exec-1' }), {
      ok: true,
      deleted: true,
    })
  })

  resetManagedCloudLifecycleLocksForTests()
  assert.equal(await stopManagedCloudExecutor({ executorId: 'cloud-exec-1' }), null)
})

test('P0-3 online executors are not displayed as stopped or recycled', () => {
  const normalized = normalizeManagedCloudLifecycleForDisplay({
    status: 'online',
    managedCloudLifecycle: {
      state: 'stopped',
      stoppedAt: '2026-12-29T00:00:00.000Z',
      stopReason: 'delete failed',
    },
  })

  assert.equal(normalized.managedCloudLifecycle?.state, 'active')
  assert.equal(normalized.managedCloudLifecycle?.stoppedAt, undefined)
  assert.equal(normalized.managedCloudLifecycle?.stopReason, undefined)
})
