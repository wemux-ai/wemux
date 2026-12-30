import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getApiBaseUrl,
  normalizeBetterAuthBaseUrl,
  resolveApiUrl,
  resolveAppUrl,
  resolveBetterAuthUrl,
  resolveCanonicalLoopbackUrlForConfig,
  resolveNativeApiBaseUrl,
  resolvePreviewEnvironment,
  resolveProductionEnvironment,
  resolveReviewCenterEnvironment,
  shouldUseCurrentOriginForLoopbackConfig,
} from './runtime-config'

const getProcessEnv = () => (
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
)

const withBetterAuthUrl = (value: string, run: () => void) => {
  const env = getProcessEnv()
  if (!env) throw new Error('process.env is required for auth URL tests')
  const previous = env.VITE_BETTER_AUTH_URL
  env.VITE_BETTER_AUTH_URL = value
  try {
    run()
  } finally {
    if (previous === undefined) delete env.VITE_BETTER_AUTH_URL
    else env.VITE_BETTER_AUTH_URL = previous
  }
}

const installDesktopWindow = (params: {
  origin: string
  hostname: string
  protocol: string
  port?: string
  customServerUrl?: string
}) => {
  const globals = globalThis as Record<string, unknown>
  const previousWindow = globals.window
  const previousLocalStorage = globals.localStorage
  const storage = new Map<string, string>()
  if (params.customServerUrl) {
    storage.set('wemux.serverUrl', params.customServerUrl)
  }
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  }
  const location = {
    origin: params.origin,
    hostname: params.hostname,
    protocol: params.protocol,
    port: params.port ?? '',
    pathname: '/login',
    href: `${params.origin}/login`,
  }
  globals.window = {
    location,
    localStorage,
    __WEMUX_DESKTOP__: {
      platform: 'win32',
      invoke: async () => null,
      onDeepLink: () => () => {},
      onUpdate: () => () => {},
    },
  }
  globals.localStorage = localStorage
  return {
    storage,
    restore: () => {
      if (previousWindow === undefined) delete globals.window
      else globals.window = previousWindow
      if (previousLocalStorage === undefined) delete globals.localStorage
      else globals.localStorage = previousLocalStorage
    },
  }
}

test('resolveNativeApiBaseUrl keeps HTTP desktop pages same-origin despite stale preferences', () => {
  assert.equal(resolveNativeApiBaseUrl({
    currentOrigin: 'http://127.0.0.1:8989',
    customServerUrl: 'https://self-hosted.example.com/',
  }), '')
})

test('resolveNativeApiBaseUrl uses same-origin requests for an HTTP desktop page', () => {
  assert.equal(resolveNativeApiBaseUrl({
    currentOrigin: 'http://127.0.0.1:8989',
  }), '')
})

test('resolveNativeApiBaseUrl defaults bundled desktop pages to hosted Wemux', () => {
  assert.equal(resolveNativeApiBaseUrl({
    currentOrigin: 'wemux-app://local',
  }), 'https://wemux.ai')
})

test('resolveNativeApiBaseUrl uses the saved server from a bundled desktop page', () => {
  assert.equal(resolveNativeApiBaseUrl({
    currentOrigin: 'wemux-app://local',
    customServerUrl: 'http://127.0.0.1:8989/',
  }), 'http://127.0.0.1:8989')
})

test('getApiBaseUrl keeps native requests on the hosted default when location.origin is missing', () => {
  const browser = installDesktopWindow({
    origin: 'wemux-app://local',
    hostname: 'local',
    protocol: 'wemux-app:',
  })
  try {
    const location = (globalThis as { window: { location: { origin?: string } } }).window.location
    delete location.origin
    assert.equal(getApiBaseUrl(), 'https://wemux.ai')
  } finally {
    browser.restore()
  }
})

test('desktop self-host login keeps API, auth redirects, and cookies on the same origin', () => {
  const browser = installDesktopWindow({
    origin: 'http://127.0.0.1:8989',
    hostname: '127.0.0.1',
    protocol: 'http:',
    port: '8989',
    customServerUrl: 'https://wemux.ai',
  })
  try {
    assert.equal(getApiBaseUrl(), '')
    assert.equal(resolveApiUrl('/api/auth/google/bridge'), '/api/auth/google/bridge')
    assert.equal(resolveBetterAuthUrl('/sign-in/social'), 'http://127.0.0.1:8989/api/identity/sign-in/social')
    assert.equal(resolveAppUrl('/login'), 'http://127.0.0.1:8989/login')
  } finally {
    browser.restore()
  }
})

test('desktop self-host HTTPS login keeps OAuth callbacks on the configured origin', () => {
  const browser = installDesktopWindow({
    origin: 'https://selfhosted.example.com',
    hostname: 'selfhosted.example.com',
    protocol: 'https:',
    customServerUrl: 'https://wemux.ai',
  })
  try {
    assert.equal(resolveApiUrl('/api/auth/password/bridge'), '/api/auth/password/bridge')
    assert.equal(resolveBetterAuthUrl('/sign-in/email'), 'https://selfhosted.example.com/api/identity/sign-in/email')
    assert.equal(resolveAppUrl('/login'), 'https://selfhosted.example.com/login')
  } finally {
    browser.restore()
  }
})

test('bundled desktop shell still honors a saved custom server before switching to remote mode', () => {
  const browser = installDesktopWindow({
    origin: 'wemux-app://local',
    hostname: 'local',
    protocol: 'wemux-app:',
    customServerUrl: 'http://127.0.0.1:8989',
  })
  try {
    assert.equal(resolveApiUrl('/api/bootstrap'), 'http://127.0.0.1:8989/api/bootstrap')
    assert.equal(resolveBetterAuthUrl('/sign-in/email'), 'http://127.0.0.1:8989/api/identity/sign-in/email')
  } finally {
    browser.restore()
  }
})

test('bare VITE_BETTER_AUTH_URL origins resolve social sign-in under /api/identity', () => {
  withBetterAuthUrl('https://wemux.ai', () => {
    assert.equal(resolveBetterAuthUrl('/sign-in/social'), 'https://wemux.ai/api/identity/sign-in/social')
  })
})

test('trailing-slash VITE_BETTER_AUTH_URL origins resolve social sign-in under /api/identity', () => {
  withBetterAuthUrl('https://wemux.ai/', () => {
    assert.equal(resolveBetterAuthUrl('/sign-in/social'), 'https://wemux.ai/api/identity/sign-in/social')
  })
})

test('explicit VITE_BETTER_AUTH_URL auth paths are not prefixed twice', () => {
  withBetterAuthUrl('https://wemux.ai/api/identity', () => {
    assert.equal(resolveBetterAuthUrl('/sign-in/social'), 'https://wemux.ai/api/identity/sign-in/social')
  })
  assert.equal(
    normalizeBetterAuthBaseUrl('https://auth.example.com/custom-auth'),
    'https://auth.example.com/custom-auth',
  )
})

test('bundled desktop shell normalizes a hosted bare auth origin before social sign-in', () => {
  const browser = installDesktopWindow({
    origin: 'wemux-app://local',
    hostname: 'local',
    protocol: 'wemux-app:',
  })
  try {
    withBetterAuthUrl('https://wemux.ai', () => {
      assert.equal(resolveBetterAuthUrl('/sign-in/social'), 'https://wemux.ai/api/identity/sign-in/social')
    })
  } finally {
    browser.restore()
  }
})

test('resolvePreviewEnvironment enables preview for preview hosts', () => {
  assert.equal(resolvePreviewEnvironment({
    currentHostname: 'wemux.xyz',
    appBaseUrl: 'https://app.wemux.ai',
  }), true)

  assert.equal(resolvePreviewEnvironment({
    currentHostname: 'desktop-preview--abc.wemux.xyz',
    appBaseUrl: 'https://app.wemux.ai',
  }), true)
})

test('resolvePreviewEnvironment enables preview when app base url is the preview site', () => {
  assert.equal(resolvePreviewEnvironment({
    appBaseUrl: 'https://wemux.xyz',
  }), true)
})

test('resolvePreviewEnvironment keeps production hidden even if api/auth use preview domains', () => {
  assert.equal(resolvePreviewEnvironment({
    currentHostname: 'app.wemux.ai',
    appBaseUrl: 'https://app.wemux.ai',
  }), false)
})

test('resolveProductionEnvironment detects production hosts', () => {
  assert.equal(resolveProductionEnvironment({
    currentHostname: 'app.wemux.ai',
    appBaseUrl: 'https://wemux.xyz',
  }), true)

  assert.equal(resolveProductionEnvironment({
    appBaseUrl: 'https://wemux.ai',
  }), true)
})

test('resolveProductionEnvironment excludes preview hosts', () => {
  assert.equal(resolveProductionEnvironment({
    currentHostname: 'wemux.xyz',
    appBaseUrl: 'https://wemux.xyz',
  }), false)
})

test('resolveReviewCenterEnvironment only enables dev and preview environments', () => {
  assert.equal(resolveReviewCenterEnvironment({
    dev: true,
    currentHostname: 'app.wemux.ai',
    appBaseUrl: 'https://app.wemux.ai',
  }), true)

  assert.equal(resolveReviewCenterEnvironment({
    currentHostname: 'desktop-preview--abc.wemux.xyz',
    appBaseUrl: 'https://app.wemux.ai',
  }), true)

  assert.equal(resolveReviewCenterEnvironment({
    currentHostname: 'app.wemux.ai',
    appBaseUrl: 'https://app.wemux.ai',
  }), false)
})

test('shouldUseCurrentOriginForLoopbackConfig detects external tunnel over loopback config', () => {
  assert.equal(shouldUseCurrentOriginForLoopbackConfig({
    currentHostname: 'limitation-phones-bbs-thus.trycloudflare.com',
    configuredUrl: 'http://127.0.0.1:18989',
  }), true)
})

test('shouldUseCurrentOriginForLoopbackConfig keeps loopback hybrid hosts canonical', () => {
  assert.equal(shouldUseCurrentOriginForLoopbackConfig({
    currentHostname: '127.0.0.1',
    configuredUrl: 'http://127.0.0.1:18989',
  }), false)

  assert.equal(shouldUseCurrentOriginForLoopbackConfig({
    currentHostname: 'localhost',
    configuredUrl: 'http://127.0.0.1:18989',
  }), false)
})

test('resolveCanonicalLoopbackUrl keeps loopback hybrid pages on loopback when localtest config is stale', () => {
  assert.equal(
    resolveCanonicalLoopbackUrlForConfig({
      currentUrl: 'http://127.0.0.1:15173/login?next=%2Fworkspace',
      configuredBaseUrl: 'http://app.wemux.localtest.me:15173/api/identity',
    }),
    '',
  )
})
