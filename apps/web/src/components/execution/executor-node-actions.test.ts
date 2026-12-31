import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerDto, ExecutorRecord } from '@shared/types'
import type { CollaborationWorkspace } from '../../lib/api'
import {
  filterExecutorNodeList,
  filterUnifiedExecutorList,
  findLinkedComputer,
  resolveExecutorQuickActions,
  resolveManagedCloudLifecycleBadge,
} from './executor-node-actions'

const makeExecutor = (overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: 'executor-1',
  machineId: 'machine-1',
  machineName: 'Machine 1',
  name: 'Machine 1',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '~/.wemux',
  maxConcurrency: 1,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const makeComputer = (overrides: Partial<ComputerDto> = {}): ComputerDto => ({
  id: 'computer-1',
  executorId: 'executor-1',
  ownerUserId: 'user-1',
  name: 'Computer 1',
  platform: 'darwin',
  os: 'macOS',
  approvalStatus: 'approved',
  accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
  capabilities: { task: [] },
  online: true,
  controllable: true,
  boundBots: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const makeWorkspace = (overrides: Partial<CollaborationWorkspace> = {}): CollaborationWorkspace => ({
  id: 'workspace-1',
  name: 'Workspace 1',
  ownerUserId: 'user-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

test('unified executor filtering keeps user computers and official cloud nodes', () => {
  const userExecutor = makeExecutor({ executorId: 'user-executor', executorSource: 'customer-worker' })
  const cloudExecutor = makeExecutor({
    executorId: 'managed-cloud:auto',
    executorSource: 'managed-cloud',
    managedBy: 'vibemux',
  })
  const executors = [userExecutor, cloudExecutor]

  assert.deepEqual(
    filterUnifiedExecutorList({ executors, workspaces: [] }),
    executors,
  )
  assert.deepEqual(
    filterExecutorNodeList({ executors, workspaces: [] }),
    executors,
  )

  const cloudByLegacyManagedBy = makeExecutor({
    executorId: 'cloud-legacy',
    executorSource: 'customer-worker',
    managedBy: 'vibemux',
  })
  assert.ok(
    filterExecutorNodeList({
      executors: [cloudByLegacyManagedBy],
      workspaces: [],
    }).some((executor) => executor.executorId === 'cloud-legacy'),
  )
})

test('unified executor filtering narrows to the workspace active executor', () => {
  const activeExecutor = makeExecutor({ executorId: 'executor-active' })
  const otherExecutor = makeExecutor({ executorId: 'executor-other' })
  const cloudExecutor = makeExecutor({
    executorId: 'managed-cloud:auto',
    executorSource: 'managed-cloud',
    managedBy: 'vibemux',
  })
  const executors = [activeExecutor, otherExecutor, cloudExecutor]
  const workspaces = [
    makeWorkspace({ id: 'workspace-1', activeExecutorNodeId: 'executor-active' }),
    makeWorkspace({ id: 'workspace-empty' }),
  ]

  assert.deepEqual(
    filterExecutorNodeList({
      executors,
      filterWorkspaceId: 'workspace-1',
      workspaces,
    }),
    [activeExecutor],
  )
  assert.deepEqual(
    filterExecutorNodeList({
      executors,
      filterWorkspaceId: 'workspace-empty',
      workspaces,
    }),
    [],
  )
  assert.deepEqual(
    filterExecutorNodeList({
      executors,
      filterWorkspaceId: 'workspace-missing',
      workspaces,
    }),
    [],
  )
})

test('quick actions enable terminals for online user and cloud nodes and wake for stopped cloud', () => {
  const onlineUser = resolveExecutorQuickActions({
    executor: makeExecutor({
      executorId: 'user-executor',
      status: 'online',
      executorSource: 'customer-worker',
    }),
  })
  assert.equal(onlineUser.isManagedCloud, false)
  assert.equal(onlineUser.canOpenTerminal, true)
  assert.equal(onlineUser.canWakeManagedCloud, false)

  const onlineCloud = resolveExecutorQuickActions({
    executor: makeExecutor({
      executorId: 'managed-cloud:auto',
      status: 'online',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
    }),
  })
  assert.equal(onlineCloud.isManagedCloud, true)
  assert.equal(onlineCloud.canOpenTerminal, true)
  assert.equal(onlineCloud.canWakeManagedCloud, false)

  const stoppedCloud = resolveExecutorQuickActions({
    executor: makeExecutor({
      executorId: 'managed-cloud:auto',
      status: 'offline',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
    }),
    canStartManagedCloud: true,
  })
  assert.equal(stoppedCloud.isOnline, false)
  assert.equal(stoppedCloud.canOpenTerminal, false)
  assert.equal(stoppedCloud.canWakeManagedCloud, true)

  const stoppedCloudWithoutCapability = resolveExecutorQuickActions({
    executor: makeExecutor({
      executorId: 'managed-cloud:auto',
      status: 'offline',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
    }),
    canStartManagedCloud: false,
  })
  assert.equal(stoppedCloudWithoutCapability.canWakeManagedCloud, false)
})

test('quick actions expose remote desktop only for approved and allowed linked computers', () => {
  const linkedComputer = makeComputer({
    id: 'computer-1',
    executorId: 'executor-1',
    approvalStatus: 'approved',
    online: true,
    accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
  })
  const actions = resolveExecutorQuickActions({
    executor: makeExecutor({ executorId: 'executor-1', status: 'online' }),
    linkedComputer,
  })
  assert.equal(actions.showRemoteDesktop, true)
  assert.equal(actions.canOpenRemoteDesktop, true)
  assert.equal(actions.remoteDesktopComputerId, 'computer-1')

  const pendingComputer = makeComputer({ approvalStatus: 'pending_approval', online: true })
  const pendingActions = resolveExecutorQuickActions({
    executor: makeExecutor({ executorId: 'executor-1', status: 'online' }),
    linkedComputer: pendingComputer,
  })
  assert.equal(pendingActions.showRemoteDesktop, false)
  assert.equal(pendingActions.canOpenRemoteDesktop, false)

  const disallowedComputer = makeComputer({
    approvalStatus: 'approved',
    online: true,
    accessPolicy: { allowRemoteDesktop: false, allowAgentControl: false },
  })
  const disallowedActions = resolveExecutorQuickActions({
    executor: makeExecutor({ executorId: 'executor-1', status: 'online' }),
    linkedComputer: disallowedComputer,
  })
  assert.equal(disallowedActions.showRemoteDesktop, true)
  assert.equal(disallowedActions.canOpenRemoteDesktop, false)

  const offlineComputer = makeComputer({ approvalStatus: 'approved', online: false })
  const offlineActions = resolveExecutorQuickActions({
    executor: makeExecutor({ executorId: 'executor-1', status: 'online' }),
    linkedComputer: offlineComputer,
  })
  assert.equal(offlineActions.showRemoteDesktop, true)
  assert.equal(offlineActions.canOpenRemoteDesktop, false)
})

test('findLinkedComputer matches by computer executorId or computer id', () => {
  const byExecutor = makeComputer({ id: 'computer-1', executorId: 'executor-1' })
  const byId = makeComputer({ id: 'computers/computer-2', executorId: 'executor-2' })
  const computers = [byExecutor, byId]

  assert.equal(findLinkedComputer(computers, 'executor-1'), byExecutor)
  assert.equal(findLinkedComputer(computers, 'computer-1'), byExecutor)
  assert.equal(findLinkedComputer(computers, 'computers/computer-2'), byId)
  assert.equal(findLinkedComputer(computers, 'executor-2'), byId)
  assert.equal(findLinkedComputer(computers, 'missing'), null)
  assert.equal(findLinkedComputer([], 'executor-1'), null)
})

test('managed cloud lifecycle badge maps active, auto-stopped, and stopped states', () => {
  assert.deepEqual(
    resolveManagedCloudLifecycleBadge({
      status: 'online',
      managedCloudLifecycle: { state: 'active' },
    }),
    { state: 'active', zh: '运行中', en: 'Active' },
  )
  assert.deepEqual(
    resolveManagedCloudLifecycleBadge({
      status: 'offline',
      managedCloudLifecycle: { state: 'auto-stopped' },
    }),
    { state: 'auto-stopped', zh: '自动停止', en: 'Auto-stopped' },
  )
  assert.deepEqual(
    resolveManagedCloudLifecycleBadge({
      status: 'offline',
      managedCloudLifecycle: { state: 'stopped' },
    }),
    { state: 'stopped', zh: '已停止', en: 'Stopped' },
  )

  // An online node is always displayed as active even if a stale lifecycle says stopped.
  assert.deepEqual(
    resolveManagedCloudLifecycleBadge({
      status: 'online',
      managedCloudLifecycle: { state: 'stopped' },
    }),
    { state: 'active', zh: '运行中', en: 'Active' },
  )
  assert.equal(
    resolveManagedCloudLifecycleBadge({ status: 'online' }),
    null,
  )
})
