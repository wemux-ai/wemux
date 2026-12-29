import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isGoogleLoginButtonDisabled,
  shouldEnforceLoginTurnstile,
  shouldRenderLoginTurnstile,
  shouldRequireLoginTurnstileToken,
  shouldSkipLoginTurnstile,
} from './login-turnstile'

test('Google login stays clickable while Turnstile is loading, failed, or unfinished', () => {
  assert.equal(isGoogleLoginButtonDisabled({
    loading: false,
    googleConfigured: true,
  }), false)
})

test('Google login is disabled only while a request is in flight or Google is unconfigured', () => {
  assert.equal(isGoogleLoginButtonDisabled({
    loading: true,
    googleConfigured: true,
  }), true)
  assert.equal(isGoogleLoginButtonDisabled({
    loading: false,
    googleConfigured: false,
  }), true)
})

test('https login pages still render Turnstile when it is enabled', () => {
  assert.equal(shouldRenderLoginTurnstile({
    turnstileEnabled: true,
    origin: 'https://wemux.ai',
  }), true)
  assert.equal(shouldRequireLoginTurnstileToken({
    turnstileEnabled: true,
    origin: 'https://wemux.ai',
    token: '',
  }), true)
  assert.equal(shouldRequireLoginTurnstileToken({
    turnstileEnabled: true,
    origin: 'https://wemux.ai',
    token: 'ok-token',
  }), false)
})

test('bundled desktop wemux-app origin skips Turnstile rendering and token checks', () => {
  assert.equal(shouldSkipLoginTurnstile('wemux-app://local'), true)
  assert.equal(shouldSkipLoginTurnstile('wemux-app://local/'), true)
  assert.equal(shouldRenderLoginTurnstile({
    turnstileEnabled: true,
    origin: 'wemux-app://local',
  }), false)
  assert.equal(shouldRequireLoginTurnstileToken({
    turnstileEnabled: true,
    origin: 'wemux-app://local',
    token: '',
  }), false)
})

test('forged non-http(s) login origins cannot skip Turnstile token checks', () => {
  for (const origin of ['foo://bar', 'file://', 'null', '']) {
    assert.equal(shouldSkipLoginTurnstile(origin), false, origin)
    assert.equal(shouldRenderLoginTurnstile({
      turnstileEnabled: true,
      origin,
    }), false, origin)
    assert.equal(shouldEnforceLoginTurnstile({
      turnstileEnabled: true,
      origin,
    }), true, origin)
    assert.equal(shouldRequireLoginTurnstileToken({
      turnstileEnabled: true,
      origin,
      token: '',
    }), true, origin)
  }
})
