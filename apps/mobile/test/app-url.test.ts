import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANDROID_EMULATOR_DEV_APP_URL,
  IOS_SIMULATOR_DEV_APP_URL,
  PRODUCTION_MOBILE_APP_URL,
  resolveMobileAppUrl,
} from '../src/app-url.ts'
import { buildInjectedNativeBridge } from '../src/injected-bridge.ts'

test('debug Android defaults to the emulator host bridge URL', () => {
  assert.equal(
    resolveMobileAppUrl({ platform: 'android', dev: true }),
    ANDROID_EMULATOR_DEV_APP_URL,
  )
})

test('debug iOS defaults to the loopback dev server URL', () => {
  assert.equal(
    resolveMobileAppUrl({ platform: 'ios', dev: true }),
    IOS_SIMULATOR_DEV_APP_URL,
  )
})

test('production defaults to the official HTTPS shell URL', () => {
  assert.equal(resolveMobileAppUrl({ platform: 'android', dev: false }), PRODUCTION_MOBILE_APP_URL)
  assert.equal(resolveMobileAppUrl({ platform: 'ios', dev: false }), PRODUCTION_MOBILE_APP_URL)
})

test('EXPO_PUBLIC_WEMUX_APP_URL overrides every platform default', () => {
  assert.equal(
    resolveMobileAppUrl({
      platform: 'android',
      dev: true,
      configuredUrl: '  http://192.168.1.20:15173/chat  ',
    }),
    'http://192.168.1.20:15173/chat',
  )
  assert.equal(
    resolveMobileAppUrl({
      platform: 'android',
      dev: false,
      configuredUrl: 'https://staging.example.test/chat',
    }),
    'https://staging.example.test/chat',
  )
  assert.equal(
    resolveMobileAppUrl({ platform: 'android', dev: true, configuredUrl: '   ' }),
    ANDROID_EMULATOR_DEV_APP_URL,
  )
})

test('injected bridge exposes the narrow message contract used by the web shell', () => {
  const script = buildInjectedNativeBridge('android')
  assert.match(script, /window\.__WEMUX_MOBILE__ = Object\.freeze/)
  assert.match(script, /platform: "android"/)
  assert.match(script, /window\.ReactNativeWebView\.postMessage/)
  assert.doesNotThrow(() => new Function(script))
})
