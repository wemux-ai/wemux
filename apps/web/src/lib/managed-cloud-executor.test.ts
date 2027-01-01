import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExecutorRecord } from '@shared/types'
import type { ManagedCloudRuntimeStatus } from './api'
import {
  buildExecutorOptionsWithManagedCloud,
  createManagedCloudExecutorOption,
  resolveManagedCloudIsolationPlacementLabel,
  resolveManagedCloudLifecycleStateForDisplay,
} from './managed-cloud-executor'

const createExecutor = (overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: 'executor-1',
  machineId: 'machine-1',
  machineName: 'Machine 1',
  name: 'Executor 1',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/workspaces',
  maxConcurrency: 2,
  capabilities: [],
  labels: [],
  createdAt: '2026-05-12T00:00:00.000Z',
  ...overrides,
} as ExecutorRecord)

test('includes offline executors when requested for workspace chat selection', () => {
  const executors = [
    createExecutor({ executorId: 'executor-online', name: 'Online Node', status: 'online' }),
    createExecutor({ executorId: 'executor-offline', name: 'Offline Node', status: 'offline' }),
  ]

  const result = buildExecutorOptionsWithManagedCloud(executors, null, { includeOffline: true })

  assert.deepEqual(result.map((executor) => executor.executorId), ['executor-online', 'executor-offline'])
})

test('keeps offline executors hidden by default', () => {
  const executors = [
    createExecutor({ executorId: 'executor-online', name: 'Online Node', status: 'online' }),
    createExecutor({ executorId: 'executor-offline', name: 'Offline Node', status: 'offline' }),
  ]

  const result = buildExecutorOptionsWithManagedCloud(executors, null)

  assert.deepEqual(result.map((executor) => executor.executorId), ['executor-online'])
})

const createRuntime = (overrides: Partial<ManagedCloudRuntimeStatus> = {}): ManagedCloudRuntimeStatus => ({
  providerName: 'docker-cli',
  isolationMode: 'container',
  hostMode: 'control-plane-host',
  available: true,
  poolSize: 1,
  target: '',
  message: '',
  ...overrides,
})

test('labels current managed cloud runtime providers without stale provider brands', () => {
  assert.equal(
    createManagedCloudExecutorOption(createRuntime()).machineName,
    'Hosted Cloud · Local Docker Runtime',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'ascii-box-sdk',
      hostMode: 'remote-boxlite-host',
    })).machineName,
    'Hosted Cloud · Remote ASCII Box Host',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({ poolSize: 2 })).machineName,
    'Hosted Cloud · Remote Container Pool',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({ isolationMode: 'host-process' })).machineName,
    'Hosted Cloud',
  )
})

test('maps legacy boxlite and cloudflare sandbox host modes to generic remote host labels', () => {
  const legacyBox = createManagedCloudExecutorOption(createRuntime({
    providerName: 'boxlite-cli',
    hostMode: 'remote-boxlite-host',
  }))
  const legacyCloudflare = createManagedCloudExecutorOption(createRuntime({
    providerName: 'cloudflare-sandbox',
    hostMode: 'remote-cloudflare-sandbox',
  }))

  assert.equal(legacyBox.machineName, 'Hosted Cloud · Remote Container Host')
  assert.equal(legacyCloudflare.machineName, 'Hosted Cloud · Remote Container Host')
  assert.doesNotMatch(legacyBox.machineName, /boxlite|cloudflare/i)
  assert.doesNotMatch(legacyCloudflare.machineName, /boxlite|cloudflare|sandbox/i)
})

test('labels OpenSandbox managed cloud runtime without changing legacy provider labels', () => {
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'opensandbox',
      hostMode: 'remote-opensandbox-host',
      poolSize: 0,
    })).machineName,
    'Hosted Cloud · OpenSandbox',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'opensandbox',
      hostMode: 'remote-opensandbox-host',
      poolSize: 0,
    })).name,
    'Hosted Cloud',
  )
  // 旧 provider 标签保持不变
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'ascii-box-cli',
      hostMode: 'remote-boxlite-host',
    })).machineName,
    'Hosted Cloud · Remote ASCII Box Host',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'boxlite-cli',
      hostMode: 'remote-boxlite-host',
    })).machineName,
    'Hosted Cloud · Remote Container Host',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'cloudflare-sandbox',
      hostMode: 'remote-cloudflare-sandbox',
    })).machineName,
    'Hosted Cloud · Remote Container Host',
  )
  assert.equal(
    createManagedCloudExecutorOption(createRuntime({
      providerName: 'docker-cli',
      hostMode: 'control-plane-host',
    })).machineName,
    'Hosted Cloud · Local Docker Runtime',
  )
})

test('isolates placement labels for OpenSandbox and keeps legacy host-mode labels', () => {
  assert.equal(resolveManagedCloudIsolationPlacementLabel('remote-opensandbox-host', 'zh'), 'OpenSandbox 运行宿主')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('remote-opensandbox-host', 'en'), 'OpenSandbox runtime host')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('remote-docker-host', 'zh'), '远程运行宿主')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('remote-boxlite-host', 'en'), 'Remote runtime host')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('remote-cloudflare-sandbox', 'zh'), '远程运行宿主')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('control-plane-host', 'zh'), '控制面宿主机')
  assert.equal(resolveManagedCloudIsolationPlacementLabel('none', 'en'), '-')
  assert.equal(resolveManagedCloudIsolationPlacementLabel(null, 'zh'), '-')
})

test('P0-3 online managed cloud executors are not displayed as stopped', () => {
  assert.equal(resolveManagedCloudLifecycleStateForDisplay({
    status: 'online',
    managedCloudLifecycle: { state: 'stopped' },
  }), 'active')
  assert.equal(resolveManagedCloudLifecycleStateForDisplay({
    status: 'offline',
    managedCloudLifecycle: { state: 'auto-stopped' },
  }), 'auto-stopped')
})
