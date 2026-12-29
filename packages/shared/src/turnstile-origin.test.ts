import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ELECTRON_APP_ORIGIN,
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

test('desktop custom-protocol origins skip Turnstile enforcement', () => {
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: ELECTRON_APP_ORIGIN,
  }), false)
})

test('missing origin fails closed while Turnstile is enabled', () => {
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: true,
    origin: '',
  }), true)
  assert.equal(shouldEnforceTurnstileForClientOrigin({
    turnstileEnabled: false,
    origin: 'https://wemux.ai',
  }), false)
})

test('referer origin is used when Origin is absent', () => {
  assert.equal(resolveTurnstileClientOrigin({
    origin: '',
    referer: 'wemux-app://local/login',
  }), ELECTRON_APP_ORIGIN)
  assert.equal(resolveTurnstileClientOrigin({
    origin: 'https://wemux.ai',
    referer: 'wemux-app://local/login',
  }), 'https://wemux.ai')
})
