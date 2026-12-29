import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExecutorRecord } from '@shared/types'
import { assertFileTransferAccess, isLanDirectEligible } from './file-transfer-access'

const executor = (patch: Partial<ExecutorRecord>): ExecutorRecord => ({
  executorId: 'exec-1',
  machineId: 'machine-1',
  machineName: 'node',
  name: 'node',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/ws',
  maxConcurrency: 1,
  capabilities: [],
  labels: [],
  createdAt: new Date().toISOString(),
  ...patch,
})

test('assertFileTransferAccess allows same owner and rejects cross-org nodes', () => {
  const source = executor({ executorId: 'a', ownerUserId: 'user-1' })
  const sameOwner = executor({ executorId: 'b', ownerUserId: 'user-1' })
  const stranger = executor({ executorId: 'c', ownerUserId: 'user-2', visibility: 'private' })
  assert.equal(assertFileTransferAccess({ userId: 'user-1', source, target: sameOwner }).ok, true)
  assert.equal(assertFileTransferAccess({ userId: 'user-1', source, target: stranger }).ok, false)
})

test('isLanDirectEligible skips managed cloud nodes', () => {
  assert.equal(isLanDirectEligible(executor({ transferListenPort: 4123 })), true)
  assert.equal(isLanDirectEligible(executor({
    transferListenPort: 4123,
    executorSource: 'managed-cloud',
    runtimeClass: 'managed-worker',
  })), false)
})
