import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isManagedCloudClientEnabled,
  isDesktopSandboxDevOnlyEnabled,
  resolveManagedCloudClientEnabled,
} from './runtime-config'
import {
  loadManagedCloudRuntimeForClient,
  loadManagedCloudRuntimeStatus,
  MANAGED_CLOUD_DISABLED_RUNTIME,
} from './managed-cloud-runtime'
import type { ManagedCloudRuntimeStatus } from './api'

const availableRuntime = (overrides: Partial<ManagedCloudRuntimeStatus> = {}): ManagedCloudRuntimeStatus => ({
  providerName: 'docker-cli',
  isolationMode: 'container',
  hostMode: 'control-plane-host',
  available: true,
  poolSize: 1,
  target: '',
  message: '',
  ...overrides,
})

const installWindow = (params: {
  origin: string
  hostname: string
  protocol: string
  desktop?: boolean
}) => {
  const globals = globalThis as Record<string, unknown>
  const previousWindow = globals.window
  globals.window = {
    location: {
      origin: params.origin,
      hostname: params.hostname,
      protocol: params.protocol,
      port: '',
      pathname: '/execution',
      href: `${params.origin}/execution`,
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    ...(params.desktop
      ? {
          __WEMUX_DESKTOP__: {
            platform: 'darwin',
            invoke: async () => null,
            onDeepLink: () => () => {},
            onUpdate: () => () => {},
          },
        }
      : {}),
  }
  return {
    restore: () => {
      if (previousWindow === undefined) delete globals.window
      else globals.window = previousWindow
    },
  }
}

test('production host wemux.ai enables managed-cloud runtime probing', () => {
  assert.equal(resolveManagedCloudClientEnabled({
    dev: false,
    currentHostname: 'wemux.ai',
    currentProtocol: 'https:',
    appBaseUrl: 'https://wemux.ai',
  }), true)
  assert.equal(resolveManagedCloudClientEnabled({
    dev: false,
    currentHostname: 'app.wemux.ai',
    currentProtocol: 'https:',
    appBaseUrl: 'https://wemux.ai',
  }), true)
})

test('packaged desktop wemux-app://local enables managed-cloud runtime probing', () => {
  assert.equal(resolveManagedCloudClientEnabled({
    dev: false,
    currentHostname: 'local',
    currentProtocol: 'wemux-app:',
    nativeClient: true,
  }), true)
})

test('production and packaged desktop still keep desktop sandbox gated to dev/preview', () => {
  const production = installWindow({
    origin: 'https://wemux.ai',
    hostname: 'wemux.ai',
    protocol: 'https:',
  })
  try {
    assert.equal(isManagedCloudClientEnabled(), true)
    assert.equal(isDesktopSandboxDevOnlyEnabled(), false)
  } finally {
    production.restore()
  }

  const desktop = installWindow({
    origin: 'wemux-app://local',
    hostname: 'local',
    protocol: 'wemux-app:',
    desktop: true,
  })
  try {
    assert.equal(isManagedCloudClientEnabled(), true)
    assert.equal(isDesktopSandboxDevOnlyEnabled(), false)
  } finally {
    desktop.restore()
  }
})

test('production host fetches managed-cloud runtime instead of short-circuiting to null', async () => {
  const production = installWindow({
    origin: 'https://wemux.ai',
    hostname: 'wemux.ai',
    protocol: 'https:',
  })
  let fetchCount = 0
  try {
    const runtime = await loadManagedCloudRuntimeForClient({
      enabled: isManagedCloudClientEnabled(),
      fetchRuntime: async () => {
        fetchCount += 1
        return { runtime: availableRuntime() }
      },
    })
    assert.equal(fetchCount, 1)
    assert.equal(runtime?.available, true)
  } finally {
    production.restore()
  }
})

test('packaged desktop fetches managed-cloud runtime from the connected production backend', async () => {
  const desktop = installWindow({
    origin: 'wemux-app://local',
    hostname: 'local',
    protocol: 'wemux-app:',
    desktop: true,
  })
  let fetchCount = 0
  try {
    const runtime = await loadManagedCloudRuntimeForClient({
      enabled: isManagedCloudClientEnabled(),
      fetchRuntime: async () => {
        fetchCount += 1
        return { runtime: availableRuntime() }
      },
    })
    assert.equal(fetchCount, 1)
    assert.equal(runtime?.available, true)
  } finally {
    desktop.restore()
  }
})

test('OSS 404 disables managed cloud cleanly instead of throwing', async () => {
  const error = Object.assign(new Error('managed cloud is not available in the open-source edition'), { status: 404 })
  const runtime = await loadManagedCloudRuntimeStatus(async () => {
    throw error
  })
  assert.deepEqual(runtime, MANAGED_CLOUD_DISABLED_RUNTIME)
  assert.equal(runtime.available, false)
})

test('non-404 runtime failures still surface as errors', async () => {
  const error = Object.assign(new Error('upstream unavailable'), { status: 503 })
  await assert.rejects(
    () => loadManagedCloudRuntimeStatus(async () => {
      throw error
    }),
    /upstream unavailable/,
  )
})
