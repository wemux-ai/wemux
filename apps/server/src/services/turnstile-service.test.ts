import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createTurnstileLoginCookieValue,
  hasValidTurnstileLoginCookie,
  isTurnstileLoginEnabled,
  shouldEnforceTurnstileForRequest,
  verifyTurnstileToken,
} from './turnstile-service'

const originalEnv = {
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
  VITE_TURNSTILE_SITE_KEY: process.env.VITE_TURNSTILE_SITE_KEY,
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
  TURNSTILE_COOKIE_SECRET: process.env.TURNSTILE_COOKIE_SECRET,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  TOKEN_SECRET: process.env.TOKEN_SECRET,
}

const restoreEnv = () => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

const enableTurnstile = () => {
  process.env.TURNSTILE_SITE_KEY = 'site-key'
  process.env.TURNSTILE_SECRET_KEY = 'secret-key'
  process.env.TURNSTILE_COOKIE_SECRET = 'cookie-secret'
}

test.afterEach(() => {
  restoreEnv()
})

test('Turnstile stays disabled until site key, secret, and cookie secret are all set', () => {
  delete process.env.TURNSTILE_SITE_KEY
  delete process.env.VITE_TURNSTILE_SITE_KEY
  delete process.env.TURNSTILE_SECRET_KEY
  delete process.env.TURNSTILE_COOKIE_SECRET
  delete process.env.BETTER_AUTH_SECRET
  delete process.env.TOKEN_SECRET
  assert.equal(isTurnstileLoginEnabled(), false)
})

test('https web requests still enforce Turnstile when it is enabled', () => {
  enableTurnstile()
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'https://wemux.ai' }), true)
})

test('bundled desktop custom-protocol requests skip Turnstile enforcement', () => {
  enableTurnstile()
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'wemux-app://local' }), false)
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'wemux-app://local/' }), false)
})

test('forged or missing origins cannot skip Turnstile enforcement', () => {
  enableTurnstile()
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'https://wemux.ai' }), true)
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'foo://bar' }), true)
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'file://' }), true)
  assert.equal(shouldEnforceTurnstileForRequest({ origin: 'null' }), true)
  assert.equal(shouldEnforceTurnstileForRequest({ origin: '' }), true)
  assert.equal(shouldEnforceTurnstileForRequest({
    origin: '',
    referer: 'wemux-app://local/login',
  }), true)
})

test('https requests cannot skip Turnstile by omitting a token', async () => {
  enableTurnstile()
  const result = await verifyTurnstileToken('')
  assert.equal(result.ok, false)
})

test('Turnstile siteverify success is accepted and failure is rejected', async () => {
  enableTurnstile()
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async () => new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as typeof fetch

  try {
    assert.deepEqual(await verifyTurnstileToken('valid-token'), { ok: true })
  } finally {
    globalThis.fetch = originalFetch
  }

  globalThis.fetch = (async () => new Response(JSON.stringify({
    success: false,
    'error-codes': ['invalid-input-response'],
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })) as typeof fetch

  try {
    const result = await verifyTurnstileToken('bad-token')
    assert.equal(result.ok, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Turnstile login cookies remain valid only when signed and unexpired', () => {
  enableTurnstile()
  const cookie = createTurnstileLoginCookieValue()
  assert.equal(hasValidTurnstileLoginCookie(cookie), true)
  assert.equal(hasValidTurnstileLoginCookie(''), false)
  assert.equal(hasValidTurnstileLoginCookie('1.deadbeef'), false)
})
