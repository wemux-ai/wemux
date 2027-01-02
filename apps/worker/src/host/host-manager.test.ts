import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ComputerEnrollExchangeResponse } from '@shared/types'
import { defaultExecutorFeatureFlags } from '@shared/user-experimental-settings'
import { loadWorkerConfig, saveWorkerConfig } from '../core/config'
import { updateWorkerRuntimeState } from '../core/runtime-state'
import {
  applyHostApprovalUpdated,
  applyHostEnrollment,
  applyRotatedApprovalCode,
  buildHostReportCapabilities,
  buildHostStatus,
  emergencyStopHostLocally,
  enableHostLocally,
  isHostReportingActive,
} from './host-manager'

const enrollResponse: ComputerEnrollExchangeResponse = {
  executorId: 'executor-1',
  executorToken: 'executor-token',
  executor: {
    executorId: 'executor-1',
    machineId: 'machine-1',
    machineName: 'mac-mini',
    name: 'My Mac',
    ownerUserId: 'user-a',
    visibility: 'private',
    status: 'paired',
    workspaceRoot: '/tmp/wemux',
    maxConcurrency: 5,
    capabilities: ['code-execution'],
    labels: [],
    createdAt: '2026-12-18T00:00:00.000Z',
  },
  computer: {
    id: 'executor-1',
    ownerUserId: 'user-a',
    name: 'My Mac',
    platform: 'macos',
    os: 'macos',
    approvalStatus: 'pending_approval',
    accessPolicy: { allowRemoteDesktop: false, allowAgentControl: false },
    capabilities: {
      host: undefined,
      task: ['code-execution'],
    },
    online: false,
    controllable: false,
    boundBots: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  approvalCode: 'ABCD2345',
  approvalCodeExpiresAt: '2026-12-18T00:10:00.000Z',
}

const withTempWorkerHome = async (run: () => Promise<void> | void) => {
  const previousHome = process.env.WEMUX_WORKER_HOME
  const previousDriver = process.env.WEMUX_HOST_DRIVER
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wemux-host-manager-test-'))
  process.env.WEMUX_WORKER_HOME = tmp
  process.env.WEMUX_HOST_DRIVER = 'fake'
  updateWorkerRuntimeState({ config: undefined, featureFlags: undefined, paired: false, connected: false, executorId: undefined })
  try {
    await run()
  } finally {
    if (previousHome === undefined) {
      delete process.env.WEMUX_WORKER_HOME
    } else {
      process.env.WEMUX_WORKER_HOME = previousHome
    }
    if (previousDriver === undefined) {
      delete process.env.WEMUX_HOST_DRIVER
    } else {
      process.env.WEMUX_HOST_DRIVER = previousDriver
    }
    await rm(tmp, { recursive: true, force: true })
  }
}

test('host reporting requires both feature flag and local opt-in', async () => {
  await withTempWorkerHome(() => {
    applyHostEnrollment(enrollResponse)
    assert.equal(isHostReportingActive(loadWorkerConfig()), false)
    assert.equal(buildHostReportCapabilities(loadWorkerConfig()), undefined)
    assert.equal(loadWorkerConfig().hostComputer?.approvalStatus, 'approved')
    assert.equal(loadWorkerConfig().hostComputer?.approvalCode, undefined)

    enableHostLocally()
    const localEnabled = loadWorkerConfig()
    assert.equal(localEnabled.hostComputer?.enabled, true)
    assert.equal(isHostReportingActive(localEnabled), false)

    saveWorkerConfig({
      ...localEnabled,
      featureFlags: {
        ...defaultExecutorFeatureFlags(),
        hostComputer: true,
      },
    })
    updateWorkerRuntimeState({ config: loadWorkerConfig() })
    assert.equal(isHostReportingActive(loadWorkerConfig()), true)
    const capabilities = buildHostReportCapabilities(loadWorkerConfig())
    assert.equal(capabilities?.screen.permission, 'granted')
    assert.equal(buildHostStatus(loadWorkerConfig()).reportingActive, true)
  })
})

test('approval updates, rotation, emergency stop, and local opt-in state mirror correctly', async () => {
  await withTempWorkerHome(() => {
    saveWorkerConfig({
      ...loadWorkerConfig(),
      featureFlags: { ...defaultExecutorFeatureFlags(), hostComputer: true },
      executorId: 'executor-1',
      executorToken: 'executor-token',
    })
    applyHostEnrollment(enrollResponse)
    enableHostLocally()
    updateWorkerRuntimeState({ config: loadWorkerConfig() })

    applyRotatedApprovalCode('WXYZ6789', '2026-12-18T00:20:00.000Z')
    let config = loadWorkerConfig()
    assert.equal(config.hostComputer?.approvalCode, 'WXYZ6789')
    assert.equal(config.hostComputer?.approvalCodeExpiresAt, '2026-12-18T00:20:00.000Z')

    applyHostApprovalUpdated('pending_approval', { allowRemoteDesktop: false, allowAgentControl: false })
    config = loadWorkerConfig()
    assert.equal(config.hostComputer?.approvalStatus, 'approved')
    assert.equal(config.hostComputer?.approvalCode, undefined)

    applyHostApprovalUpdated('approved', { allowRemoteDesktop: true, allowAgentControl: false })
    updateWorkerRuntimeState({ config: loadWorkerConfig() })
    config = loadWorkerConfig()
    assert.equal(config.hostComputer?.approvalStatus, 'approved')
    assert.equal(config.hostComputer?.approvalCode, undefined)
    assert.equal(config.hostComputer?.enabled, true)
    assert.equal(isHostReportingActive(config), true)

    emergencyStopHostLocally()
    updateWorkerRuntimeState({ config: loadWorkerConfig() })
    config = loadWorkerConfig()
    assert.equal(config.hostComputer?.enabled, false)
    assert.ok(config.hostComputer?.emergencyStoppedAt)
    assert.equal(isHostReportingActive(config), false)

    enableHostLocally()
    updateWorkerRuntimeState({ config: loadWorkerConfig() })
    config = loadWorkerConfig()
    assert.equal(config.hostComputer?.enabled, true)
    assert.equal(config.hostComputer?.emergencyStoppedAt, undefined)
    assert.equal(isHostReportingActive(config), true)

    applyHostApprovalUpdated('revoked')
    updateWorkerRuntimeState({ config: loadWorkerConfig() })
    config = loadWorkerConfig()
    assert.equal(config.hostComputer?.approvalStatus, 'revoked')
    assert.equal(config.hostComputer?.enabled, false)
  })
})

test('isSupportedComputerToolHostDriver accepts fake, darwin, and the darwin-sidecar driver name', async () => {
  const { isSupportedComputerToolHostDriver } = await import('./host-manager')
  const make = (name: string, available: boolean) => ({
    name,
    isAvailable: () => available,
  }) as unknown as Parameters<typeof isSupportedComputerToolHostDriver>[0]
  assert.equal(isSupportedComputerToolHostDriver(make('fake', true)), true)
  assert.equal(isSupportedComputerToolHostDriver(make('darwin', true)), true)
  assert.equal(isSupportedComputerToolHostDriver(make('darwin-sidecar', true)), true)
  assert.equal(isSupportedComputerToolHostDriver(make('darwin-sidecar', false)), false)
  assert.equal(isSupportedComputerToolHostDriver(make('win32', true)), false)
  assert.equal(isSupportedComputerToolHostDriver(null), false)
  assert.equal(isSupportedComputerToolHostDriver(undefined), false)
})
