import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveManagedCloudConfigFromEnv } from './managed-cloud-env-config'

const withEnv = (values: Record<string, string | undefined>, run: () => void) => {
  const previous = new Map<string, string | undefined>()
  const managedCloudPrefixes = ['WEMUX_MANAGED_CLOUD_', 'VIBEMUX_MANAGED_CLOUD_']
  for (const key of Object.keys(process.env)) {
    if (managedCloudPrefixes.some((prefix) => key.startsWith(prefix))) {
      previous.set(key, process.env[key])
      delete process.env[key]
    }
  }
  for (const [key, value] of Object.entries(values)) {
    if (!previous.has(key)) {
      previous.set(key, process.env[key])
    }
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  try {
    run()
  } finally {
    for (const key of Object.keys(process.env)) {
      if (managedCloudPrefixes.some((prefix) => key.startsWith(prefix))) {
        delete process.env[key]
      }
    }
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test('keeps legacy VIBEMUX_ Cloudflare Sandbox env config readable for compatibility', () => {
  withEnv({
    VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'cloudflare-sandbox',
    VIBEMUX_MANAGED_CLOUD_ALLOW_LOCAL_DOCKER: '1',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_GATEWAY_URL: ' https://sandbox.example ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_API_KEY: ' local-placeholder ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_INSTANCE_TYPE: ' large-1 ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_WORKSPACE_HOME: ' /srv/worker ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_KEEP_ALIVE_SECONDS: ' 1200 ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_MOUNT_DRIVE: 'true',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_DRIVE_MOUNT_PATH: ' /drive ',
    VIBEMUX_MANAGED_CLOUD_CF_SANDBOX_BOOTSTRAP_COMMAND: ' wemux-worker daemon ',
  }, () => {
    const config = resolveManagedCloudConfigFromEnv()

    assert.equal(config.runtimeProvider, 'cloudflare-sandbox')
    assert.equal(config.allowLocalDocker, true)
    assert.equal(config.allowLocalControlPlaneRuntime, true)
    assert.deepEqual(config.cfSandbox, {
      gatewayUrl: 'https://sandbox.example',
      apiKey: 'local-placeholder',
      instanceType: 'large-1',
      workspaceHome: '/srv/worker',
      keepAliveSeconds: '1200',
      mountDrive: true,
      driveMountPath: '/drive',
      bootstrapCommand: 'wemux-worker daemon',
    })
  })
})

test('WEMUX_ ASCII Box env aliases take precedence over legacy VIBEMUX_ values', () => {
  withEnv({
    WEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'ascii-box-cli',
    VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'disabled',
    WEMUX_MANAGED_CLOUD_ASCII_BOX_URL: ' https://box.ascii.dev/runtime ',
    WEMUX_MANAGED_CLOUD_ASCII_BOX_POOL: JSON.stringify([
      { id: ' box-a ', url: ' http://box-a:8100 ', egressMode: 'default' },
      { id: 'box-b', home: ' /srv/box-b ' },
    ]),
    WEMUX_MANAGED_CLOUD_ASCII_BOX_EGRESS_MODE: 'none',
  }, () => {
    const config = resolveManagedCloudConfigFromEnv()

    assert.equal(config.runtimeProvider, 'ascii-box-cli')
    assert.equal(config.boxliteUrl, 'https://box.ascii.dev/runtime')
    assert.equal(config.dockerEgressMode, 'none')
    assert.deepEqual(config.boxlitePool.map((target) => target.id), ['box-a', 'box-b'])
    assert.equal(config.boxlitePool[0]?.url, 'http://box-a:8100')
  })
})

test('resolveManagedCloudConfigFromEnv keeps opensandbox from WEMUX and legacy VIBEMUX env', () => {
  withEnv({ WEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'opensandbox' }, () => {
    assert.equal(resolveManagedCloudConfigFromEnv().runtimeProvider, 'opensandbox')
  })
  withEnv({ VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'opensandbox' }, () => {
    assert.equal(resolveManagedCloudConfigFromEnv().runtimeProvider, 'opensandbox')
  })
  withEnv({
    WEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'docker-cli',
    VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'opensandbox',
  }, () => {
    // WEMUX_ 优先
    assert.equal(resolveManagedCloudConfigFromEnv().runtimeProvider, 'docker-cli')
  })
})

test('resolveManagedCloudConfigFromEnv preserves every legacy provider value', () => {
  for (const provider of ['disabled', 'unsafe-local-process', 'docker-cli', 'boxlite-cli', 'ascii-box-cli', 'ascii-box-sdk', 'cloudflare-sandbox'] as const) {
    withEnv({ WEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: provider }, () => {
      assert.equal(resolveManagedCloudConfigFromEnv().runtimeProvider, provider)
    })
  }
})

test('resolveManagedCloudConfigFromEnv falls back to disabled for unknown provider values', () => {
  withEnv({ WEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER: 'not-a-provider' }, () => {
    assert.equal(resolveManagedCloudConfigFromEnv().runtimeProvider, 'disabled')
  })
})
