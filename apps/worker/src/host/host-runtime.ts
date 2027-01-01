// [INPUT]: Worker config double opt-in, platform driver selection, control-plane session open/close/config messages, and tunnel settings.
// [OUTPUT]: Active host session lifecycle, capabilities/permission snapshots, driver/tunnel ownership, and local status for /api/host/status.
// [POS]: Worker-side Computer host runtime orchestration (P1.2/P1.3): one active desktop session per host, fail-closed input gate, outbound tunnel.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerHostCapabilities,
  ControlPlaneToExecutorMessage,
  DesktopSessionConfig,
  WorkerConfig,
} from '@shared/types'
import { resolveComputerDesktopTunnelWsUrl } from '../control-plane/cloud-url'
import { getWorkerVersion } from '../core/app-root'
import { loadWorkerConfig } from '../core/config'
import { createDarwinSidecarDriver, buildFailClosedDarwinCapabilities } from './drivers/darwin-sidecar-driver'
import { FakeHostDriver } from './drivers/fake-driver'
import type { HostDriver, HostPermissionName, HostPermissionSnapshot } from './drivers/types'
import { createHostInputGate } from './host-input-gate'
import {
  createHostTunnelClient,
  type HostTunnelClient,
  type HostTunnelClientOptions,
  type HostTunnelSocket,
} from './host-tunnel-client'

export type HostSessionOpenMessage = Extract<ControlPlaneToExecutorMessage, { type: 'computer.desktop.session.open' }>

export interface HostRuntimeStatus {
  driver: string
  sidecarAvailable: boolean
  driverDetail?: string
  activeSessionId?: string
  remoteControlActive: boolean
  state: 'idle' | 'connecting' | 'open' | 'error'
  lastError?: string
  permissions?: HostPermissionSnapshot
  capabilities?: ComputerHostCapabilities
  tunnel?: ReturnType<HostTunnelClient['getState']>
}

export interface HostSessionStatusSender {
  (status: 'connecting' | 'open' | 'closed' | 'error', message?: string): void
}

export interface HostRuntimeOptions {
  getConfig?: () => WorkerConfig
  getVersion?: () => string
  driverFactory?: (config: WorkerConfig) => HostDriver | null
  tunnelFactory?: (options: HostTunnelClientOptions) => HostTunnelClient
  tunnelOverrides?: Partial<Pick<
    HostTunnelClientOptions,
    'socketFactory' | 'reconnectDelaysMs' | 'maxBufferedBytes' | 'setTimeoutImpl' | 'clearTimeoutImpl' | 'now'
  >>
  onCapabilities?: (capabilities: ComputerHostCapabilities) => void
  onLog?: (message: string, details?: Record<string, unknown>) => void
}

interface ActiveSession {
  sessionId: string
  computerId: string
  tunnelUrl: string
  tunnelToken: string
  config: DesktopSessionConfig
  tunnel: HostTunnelClient
  sendStatus?: HostSessionStatusSender
  lastSentStatus?: 'connecting' | 'open' | 'closed' | 'error'
  lastSentMessage?: string
}

export const resolveHostDriverKind = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
) => {
  const configured = env.WEMUX_HOST_DRIVER?.trim().toLowerCase()
  if (configured === 'fake') {
    return 'fake'
  }
  if (configured === 'darwin') {
    return 'darwin'
  }
  if (configured === 'win32') {
    return 'win32'
  }
  if (platform === 'darwin') {
    return 'darwin'
  }
  if (platform === 'win32') {
    return 'win32'
  }
  return 'none'
}

export const createDefaultHostDriver = (
  config: WorkerConfig,
  params: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; onLog?: HostRuntimeOptions['onLog'] } = {},
): HostDriver | null => {
  const kind = resolveHostDriverKind(params.env, params.platform)
  if (kind === 'fake') {
    return new FakeHostDriver()
  }
  if (kind === 'darwin') {
    return createDarwinSidecarDriver({
      env: params.env,
      platform: params.platform,
      onLog: params.onLog,
    })
  }
  // Windows native sidecar is P1.4; fail closed without pretending capture support.
  void config
  return null
}

export const isHostSessionAllowedByConfig = (config: WorkerConfig) => {
  return config.featureFlags?.hostComputer === true
    && config.hostComputer?.enabled === true
    && !config.hostComputer?.emergencyStoppedAt
    && Boolean(config.hostComputer?.computerId)
    && Boolean(config.executorId && config.executorToken)
    && config.hostComputer?.approvalStatus === 'approved'
}

const buildFallbackCapabilities = (config: WorkerConfig, version: string): ComputerHostCapabilities => {
  return config.hostComputer?.capabilities
    ?? buildFailClosedDarwinCapabilities({ hostVersion: version })
}

const pickTunnelOverrides = (
  overrides: HostRuntimeOptions['tunnelOverrides'],
): Partial<HostTunnelClientOptions> => {
  if (!overrides) {
    return {}
  }
  const picked: Partial<HostTunnelClientOptions> = {}
  if (overrides.socketFactory) picked.socketFactory = overrides.socketFactory as (url: string) => HostTunnelSocket
  if (overrides.reconnectDelaysMs) picked.reconnectDelaysMs = overrides.reconnectDelaysMs
  if (overrides.maxBufferedBytes !== undefined) picked.maxBufferedBytes = overrides.maxBufferedBytes
  if (overrides.setTimeoutImpl) picked.setTimeoutImpl = overrides.setTimeoutImpl
  if (overrides.clearTimeoutImpl) picked.clearTimeoutImpl = overrides.clearTimeoutImpl
  if (overrides.now) picked.now = overrides.now
  return picked
}

export class HostRuntime {
  private readonly options: HostRuntimeOptions
  private driver: HostDriver | null | undefined
  private active: ActiveSession | null = null
  private state: HostRuntimeStatus['state'] = 'idle'
  private lastError: string | undefined
  private lastCapabilities: ComputerHostCapabilities | undefined
  private lastPermissions: HostPermissionSnapshot | undefined
  private disposed = false

  constructor(options: HostRuntimeOptions = {}) {
    this.options = options
  }

  private getConfig() {
    return this.options.getConfig?.() ?? loadWorkerConfig()
  }

  private getVersion() {
    return this.options.getVersion?.() ?? getWorkerVersion()
  }

  private log(message: string, details?: Record<string, unknown>) {
    if (this.options.onLog) {
      this.options.onLog(message, details)
    }
  }

  private getOrCreateDriver(): HostDriver | null {
    if (this.driver !== undefined) {
      return this.driver
    }
    const config = this.getConfig()
    this.driver = this.options.driverFactory
      ? this.options.driverFactory(config)
      : createDefaultHostDriver(config, { onLog: this.options.onLog })
    return this.driver
  }

  getDriver(): HostDriver | null {
    return this.getOrCreateDriver()
  }

  getCapabilitiesSnapshot(): ComputerHostCapabilities | undefined {
    return this.lastCapabilities
  }

  getStatus(): HostRuntimeStatus {
    const driver = this.getOrCreateDriver()
    const detail = driver?.getDetail?.()
    return {
      driver: driver?.name ?? 'none',
      sidecarAvailable: driver ? driver.isAvailable() : false,
      ...(detail ? { driverDetail: detail } : {}),
      ...(this.active ? { activeSessionId: this.active.sessionId } : {}),
      remoteControlActive: Boolean(this.active),
      state: this.state,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastPermissions ? { permissions: { ...this.lastPermissions } } : {}),
      ...(this.lastCapabilities ? { capabilities: this.lastCapabilities } : {}),
      ...(this.active?.tunnel ? { tunnel: this.active.tunnel.getState() } : {}),
    }
  }

  async probeCapabilities(params: { persist?: boolean } = {}) {
    const driver = this.getOrCreateDriver()
    const version = this.getVersion()
    const config = this.getConfig()
    let capabilities: ComputerHostCapabilities
    if (!driver) {
      capabilities = buildFallbackCapabilities(config, version)
    } else {
      try {
        capabilities = await driver.getCapabilities({ hostVersion: version })
      } catch (error) {
        this.log('host capability probe failed', {
          error: error instanceof Error ? error.message : String(error),
        })
        capabilities = buildFallbackCapabilities(config, version)
      }
    }
    this.lastCapabilities = capabilities
    this.lastPermissions = {
      screenRecording: capabilities.screen.permission,
      accessibility: capabilities.input.permission,
    }
    if (params.persist !== false) {
      this.options.onCapabilities?.(capabilities)
    }
    return capabilities
  }

  async refreshPermissions(): Promise<HostPermissionSnapshot | undefined> {
    const driver = this.getOrCreateDriver()
    if (!driver) {
      return this.lastPermissions
    }
    try {
      const permissions = await driver.probePermissions()
      this.lastPermissions = permissions
    } catch (error) {
      this.log('host permission refresh failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
    await this.probeCapabilities({ persist: true })
    return this.lastPermissions
  }

  async promptPermission(permission: HostPermissionName): Promise<HostPermissionSnapshot | undefined> {
    const driver = this.getOrCreateDriver()
    if (!driver) {
      return this.lastPermissions
    }
    if (!driver.promptPermission) {
      return this.refreshPermissions()
    }
    try {
      const permissions = await driver.promptPermission(permission)
      this.lastPermissions = permissions
    } catch (error) {
      this.log('host permission prompt failed', {
        permission,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    await this.probeCapabilities({ persist: true })
    return this.lastPermissions
  }

  getActiveControlHolder() {
    const lease = this.active?.tunnel.getInputGate().getState().lease
    if (!lease || lease.status !== 'controlled' || !lease.holder) {
      return undefined
    }
    return { ...lease.holder }
  }

  private notifySessionStatus(session: ActiveSession, status: 'connecting' | 'open' | 'closed' | 'error', message?: string) {
    if (!session.sendStatus) {
      return
    }
    if (session.lastSentStatus === status && session.lastSentMessage === message) {
      return
    }
    session.lastSentStatus = status
    session.lastSentMessage = message
    session.sendStatus(status, message)
  }

  private async closeActiveInternal(options_: {
    notify: boolean
    reason: string
    status?: 'closed' | 'error'
  }) {
    const current = this.active
    if (!current) {
      return
    }
    this.active = null
    try {
      await current.tunnel.close()
    } catch (error) {
      this.log('failed to close host tunnel', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (options_.notify) {
      this.notifySessionStatus(current, options_.status ?? 'closed', options_.reason)
    }
    this.state = 'idle'
  }

  async openSession(
    message: HostSessionOpenMessage,
    params: { sendStatus?: HostSessionStatusSender } = {},
  ): Promise<boolean> {
    const config = this.getConfig()
    const version = this.getVersion()
    const reportError = (code: string) => {
      params.sendStatus?.('error', code)
      this.state = 'error'
      this.lastError = code
      return false
    }
    if (this.disposed) {
      return reportError('host_runtime_disposed')
    }
    if (!isHostSessionAllowedByConfig(config)) {
      return reportError(
        config.hostComputer?.approvalStatus && config.hostComputer.approvalStatus !== 'approved'
          ? 'computer_not_approved'
          : 'host_disabled',
      )
    }
    if (config.hostComputer?.computerId && config.hostComputer.computerId !== message.computerId) {
      return reportError('computer_mismatch')
    }
    const driver = this.getOrCreateDriver()
    if (!driver || !driver.isAvailable()) {
      return reportError(driver?.getDetail?.() ?? 'host_driver_unavailable')
    }

    const existing = this.active
    if (existing && existing.sessionId === message.sessionId) {
      existing.tunnelUrl = message.tunnelUrl
      existing.tunnelToken = message.tunnelToken
      existing.config = { ...message.config }
      if (params.sendStatus) {
        existing.sendStatus = params.sendStatus
      }
      this.state = 'connecting'
      this.lastError = undefined
      this.notifySessionStatus(existing, 'connecting')
      existing.tunnel.updateToken({
        tunnelToken: message.tunnelToken,
        tunnelUrl: resolveComputerDesktopTunnelWsUrl({
          cloudUrl: config.cloudUrl,
          tunnelUrl: message.tunnelUrl,
        }),
        config: message.config,
      })
      return true
    }
    if (existing) {
      await this.closeActiveInternal({
        notify: true,
        reason: 'superseded',
        status: 'closed',
      })
    }

    let capabilities: ComputerHostCapabilities
    try {
      capabilities = await driver.getCapabilities({ hostVersion: version })
    } catch (error) {
      this.log('host capability probe before session failed', {
        error: error instanceof Error ? error.message : String(error),
      })
      capabilities = buildFallbackCapabilities(config, version)
    }
    this.lastCapabilities = capabilities
    this.lastPermissions = {
      screenRecording: capabilities.screen.permission,
      accessibility: capabilities.input.permission,
    }
    this.options.onCapabilities?.(capabilities)

    const inputGate = createHostInputGate({
      onReleaseInputs: () => driver.releaseAllInput(),
      onError: (error) => this.log('failed to release inputs', {
        error: error instanceof Error ? error.message : String(error),
      }),
    })
    const executorId = config.executorId ?? ''
    const tunnelUrl = resolveComputerDesktopTunnelWsUrl({
      cloudUrl: config.cloudUrl,
      tunnelUrl: message.tunnelUrl,
    })
    const tunnelOptions: HostTunnelClientOptions = {
      sessionId: message.sessionId,
      executorId,
      tunnelUrl,
      tunnelToken: message.tunnelToken,
      capabilities,
      config: message.config,
      driver,
      inputGate,
      ...pickTunnelOverrides(this.options.tunnelOverrides),
      onStatus: (status, detail) => {
        const current = this.active
        if (!current || current.sessionId !== message.sessionId) {
          return
        }
        if (status === 'open') {
          this.state = 'open'
          this.lastError = undefined
          this.notifySessionStatus(current, 'open')
          return
        }
        if (status === 'error') {
          this.state = 'error'
          this.lastError = detail
          this.notifySessionStatus(current, 'error', detail)
          return
        }
        if (status === 'connecting') {
          this.state = 'connecting'
          this.notifySessionStatus(current, 'connecting', detail)
        }
      },
      onLog: this.options.onLog,
    }
    const tunnel = (this.options.tunnelFactory ?? createHostTunnelClient)(tunnelOptions)
    const active: ActiveSession = {
      sessionId: message.sessionId,
      computerId: message.computerId,
      tunnelUrl,
      tunnelToken: message.tunnelToken,
      config: { ...message.config },
      tunnel,
      sendStatus: params.sendStatus,
      lastSentStatus: 'connecting',
    }
    this.active = active
    this.state = 'connecting'
    this.lastError = undefined
    params.sendStatus?.('connecting')
    tunnel.connect()
    return true
  }

  async closeSession(sessionId: string, options_: { notify?: boolean; reason?: string; status?: 'closed' | 'error' } = {}) {
    if (!this.active || this.active.sessionId !== sessionId) {
      return false
    }
    await this.closeActiveInternal({
      notify: options_.notify === true,
      reason: options_.reason ?? 'closed',
      status: options_.status ?? 'closed',
    })
    return true
  }

  async stopAll(reason: string, options_: { notify?: boolean; status?: 'closed' | 'error' } = {}) {
    if (this.active) {
      await this.closeActiveInternal({
        notify: options_.notify !== false,
        reason,
        status: options_.status ?? 'closed',
      })
    } else {
      this.state = 'idle'
    }
  }

  async dispose() {
    if (this.disposed) {
      return
    }
    await this.stopAll('worker_shutdown', { notify: false })
    this.disposed = true
    const driver = this.driver
    this.driver = undefined
    if (driver) {
      try {
        await driver.dispose()
      } catch (error) {
        this.log('failed to dispose host driver', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}
