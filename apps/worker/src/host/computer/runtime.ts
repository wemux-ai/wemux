// [INPUT]: Worker config (host computer id/driver/version), P1.3 host runtime driver, and Computer messages.
// [OUTPUT]: Singleton host-computer controller per worker process plus test reset helper.
// [POS]: Worker runtime wiring boundary for executor.computer.* handling; reuses P1.3 sidecar driver via adapter.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { WorkerConfig } from '@shared/types'
import { getWorkerVersion } from '../../core/app-root'
import { buildHostCapabilities } from '../host-capabilities'
import { getHostRuntime, isSupportedComputerToolHostDriver } from '../host-manager'
import {
  createDefaultHostComputerDriver,
  createHostComputerController,
  type HostComputerController,
} from './controller'
import { createHostDriverComputerToolAdapter } from './host-driver-adapter'
import { hostComputerLocalActionHub } from './local-action-events'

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
  let authoritative = configuredDriver !== 'fake'
  let driver = configuredDriver === 'fake'
    ? createDefaultHostComputerDriver({ driver: 'fake', hostVersion: getWorkerVersion(), capabilities: config.hostComputer?.capabilities })
    : null
  if (!driver) {
    const hostRuntime = getHostRuntime()
    const hostDriver = hostRuntime.getDriver()
    const capabilities = config.hostComputer?.capabilities
      ?? hostRuntime.getCapabilitiesSnapshot()
      ?? buildHostCapabilities({ hostVersion: getWorkerVersion() })
    if (hostDriver && isSupportedComputerToolHostDriver(hostDriver) && hostDriver.name !== 'fake') {
      // Real macOS sidecar: legacy pointer/keyboard tools stay foreground (global CGEvent),
      // while read_window/act_window use the sidecar's AX window-scoped commands.
      driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
    } else if (hostDriver && isSupportedComputerToolHostDriver(hostDriver)) {
      authoritative = false
      driver = createDefaultHostComputerDriver({ driver: 'fake', hostVersion: getWorkerVersion(), capabilities })
    } else {
      authoritative = false
      driver = createDefaultHostComputerDriver({ hostVersion: getWorkerVersion() })
    }
  }
  const controller = createHostComputerController({
    driver,
    computerId,
    authoritative,
    onLocalActionEvent: (event) => {
      hostComputerLocalActionHub.publish(event)
    },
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

export const clearHostComputerRuntime = (reason = 'reset') => {
  if (cached) {
    // Abort in-flight actions, release inputs, drop window snapshots, and announce the stop reason.
    cached.controller.reset(reason)
    cached = null
  }
}

export const resetHostComputerRuntimeForTests = () => {
  clearHostComputerRuntime()
}

export const getHostComputerRuntimeDriverKey = (config?: WorkerConfig) => resolveDriverKey(config)
