// [INPUT]: Worker config (host computer id/driver/version), P1.3 host runtime driver, and Computer messages.
// [OUTPUT]: Singleton host-computer controller per worker process plus test reset helper.
// [POS]: Worker runtime wiring boundary for executor.computer.* handling; reuses P1.3 sidecar driver via adapter.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { WorkerConfig } from '@shared/types'
import { getWorkerVersion } from '../../core/app-root'
import { buildHostCapabilities } from '../host-capabilities'
import { getHostRuntime } from '../host-manager'
import {
  createDefaultHostComputerDriver,
  createHostComputerController,
  type HostComputerController,
} from './controller'
import { createHostDriverComputerToolAdapter } from './host-driver-adapter'

type CachedRuntime = {
  computerId: string
  driverKey: string
  controller: HostComputerController
}

let cached: CachedRuntime | null = null

const resolveDriverKey = (config?: WorkerConfig, override?: string) => (
  `${(override ?? process.env.WEMUX_HOST_DRIVER ?? '').trim().toLowerCase()}|${config?.hostComputer?.computerId ?? ''}`
)

export const getHostComputerController = (
  config: WorkerConfig,
  options: { computerId?: string; driver?: string } = {},
): HostComputerController => {
  const computerId = options.computerId ?? config.hostComputer?.computerId ?? config.executorId ?? 'unknown-computer'
  const driverKey = `${resolveDriverKey(config, options.driver)}|${config.hostComputer?.capabilities?.screen.available ? 'screen' : 'noscreen'}`
  if (cached && cached.computerId === computerId && cached.driverKey === driverKey) {
    return cached.controller
  }
  const configuredDriver = (options.driver ?? process.env.WEMUX_HOST_DRIVER ?? '').trim().toLowerCase()
  let driver = configuredDriver === 'fake'
    ? createDefaultHostComputerDriver({ driver: 'fake', hostVersion: getWorkerVersion(), capabilities: config.hostComputer?.capabilities })
    : null
  if (!driver) {
    const hostRuntime = getHostRuntime()
    const hostDriver = hostRuntime.getDriver()
    const capabilities = config.hostComputer?.capabilities
      ?? hostRuntime.getCapabilitiesSnapshot()
      ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
    if (hostDriver && hostDriver.isAvailable() && hostDriver.name === 'darwin') {
      driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
    } else if (hostDriver && hostDriver.isAvailable() && hostDriver.name === 'fake') {
      driver = createDefaultHostComputerDriver({ driver: 'fake', hostVersion: getWorkerVersion(), capabilities })
    } else {
      driver = createDefaultHostComputerDriver({ hostVersion: getWorkerVersion() })
    }
  }
  const controller = createHostComputerController({
    driver,
    computerId,
  })
  cached = { computerId, driverKey, controller }
  return controller
}

export const getActiveHostComputerController = (config?: WorkerConfig) => {
  if (!cached) {
    return null
  }
  if (config?.hostComputer?.computerId && cached.computerId !== config.hostComputer.computerId) {
    return null
  }
  return cached.controller
}

export const clearHostComputerRuntime = () => {
  if (cached) {
    cached.controller.reset()
    cached = null
  }
}

export const resetHostComputerRuntimeForTests = () => {
  clearHostComputerRuntime()
}

export const getHostComputerRuntimeDriverKey = (config?: WorkerConfig) => resolveDriverKey(config)
