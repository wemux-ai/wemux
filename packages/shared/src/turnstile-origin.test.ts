import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ELECTRON_APP_ORIGIN,
  isDesktopTurnstileBypassOrigin,
  isTurnstileSupportedOrigin,
  isTurnstileUnsupportedOrigin,
  resolveTurnstileClientOrigin,
  shouldEnforceTurnstileForClientOrigin,
} from './turnstile-origin'

test('Turnstile is supported on http(s) origins with a hostname', () => {
  assert.equal(isTurnstileSupportedOrigin('https://wemux.ai'), true)
  assert.equal(isTurnstileSupportedOrigin('http://127.0.0.1:3000'), true)
  assert.equal(isTurnstileSupportedOrigin('https://app.wemux.localtest.me:15173'), true)
})

test('Turnstile is unsupported on the bundled Electron custom protocol', () => {
  assert.equal(isTurnstileSupportedOrigin(ELECTRON_APP_ORIGIN), false)
  assert.equal(isTurnstileUnsupportedOrigin('wemux-app://local'), true)
  assert.equal(isTurnstileUnsupportedOrigin('wemux-app://local/login'), true)
  assert.equal(isTurnstileSupportedOrigin('file:///tmp/index.html'), false)
})

test('desktop bypass origin canonicalizes trailing slash and path variants', () => {
  assert.equal(isDesktopTurnstileBypassOrigin('wemux-app://local'), true)
  assert.equal(isDesktopTurnstileBypassOrigin('wemux-app://local/'), true)
  assert.equal(isDesktopTurnstileBypassOrigin('wemux-app://local/login'), true)
  assert.equal(isDesktopTurnstileBypassOrigin('wemux-app://LOCAL'), true)
  assert.equal(isDesktopTurnstileBypassOrigin('wemux-app://local:443'), false)
  assert.equal(isDesktopTurnstileBypassOrigin('https://wemux.ai'), false)
})

test('web https origins still enforce Turnstile when it is enabled', () => {
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: 'https://wemux.ai',
  }), true)
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: 'http://localhost:3000',
  }), true)
})

test('only the bundled desktop origin skips Turnstile enforcement', () => {
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: ELECTRON_APP_ORIGIN,
  }), false)
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: 'wemux-app://local/',
  }), false)
})

test('forged non-http(s) origins still enforce Turnstile when it is enabled', () => {
  for (const origin of ['foo://bar', 'file://', 'file:///tmp/index.html', 'file://localhost', 'null', 'custom://evil']) {
    assert.equal(shouldEnforceTurnstileForClientOrigin({
      turnstileEnabled: true,
      origin,
    }), true, origin)
  }
})

test('missing origin fails closed while Turnstile is enabled', () => {
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: '',
  }), true)
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: null,
  }), true)
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: false,
    origin: 'https://wemux.ai',
  }), false)
})

test('canonical origin prefers Origin and can still parse a desktop Referer', () => {
  assert.equal(resolveTurnstileClientOrigin({
    origin: '',
    referer: 'wemux-app://local/login',
  }), ELECTRON_APP_ORIGIN)
  assert.equal(resolveTurnstileClientOrigin({
    origin: 'https://wemux.ai',
    referer: 'wemux-app://local/login',
  }), 'https://wemux.ai')
})
