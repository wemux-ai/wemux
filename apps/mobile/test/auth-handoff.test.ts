import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isMobileAuthCallbackUrl,
  parseMobileAuthCallbackUrl,
  parseMobileAuthInitResponse,
  resolveMobileAuthApiBaseUrl,
} from '../src/auth-handoff.ts'

const STATE = 'a'.repeat(43)
const CODE = 'b'.repeat(43)
const VERIFIER = 'c'.repeat(43)

test('parses the fixed wemux auth callback with state and one-time code', () => {
  const parsed = parseMobileAuthCallbackUrl(`wemux://auth/callback?state=${STATE}&code=${CODE}`)
  assert.deepEqual(parsed, { kind: 'code', state: STATE, code: CODE })
})

test('parses normalized auth errors without accepting arbitrary text', () => {
  const parsed = parseMobileAuthCallbackUrl(`wemux://auth/callback?state=${STATE}&error=${encodeURIComponent('<script>')}`)
  assert.deepEqual(parsed, { kind: 'error', state: STATE, error: 'auth_failed' })
})

test('rejects non-auth schemes, paths, or missing/short state and code', () => {
  assert.equal(parseMobileAuthCallbackUrl('wemux://chat'), null)
  assert.equal(parseMobileAuthCallbackUrl('https://wemux.ai/auth/callback?state=x&code=y'), null)
  assert.equal(parseMobileAuthCallbackUrl(`wemux://auth/other?state=${STATE}&code=${CODE}`), null)
  assert.equal(parseMobileAuthCallbackUrl(`wemux://auth/callback?code=${CODE}`), null)
  assert.equal(parseMobileAuthCallbackUrl(`wemux://auth/callback?state=${STATE}&code=short`), null)
  assert.equal(parseMobileAuthCallbackUrl(`wemux://auth/callback?state=short&code=${CODE}`), null)
})

test('classifies auth callback URLs separately from ordinary deep links', () => {
  assert.equal(isMobileAuthCallbackUrl(`wemux://auth/callback?state=${STATE}&code=${CODE}`), true)
  assert.equal(isMobileAuthCallbackUrl('wemux://auth/callback/'), true)
  assert.equal(isMobileAuthCallbackUrl('wemux://chat'), false)
  assert.equal(isMobileAuthCallbackUrl('https://wemux.ai/auth/callback'), false)
  assert.equal(parseMobileAuthCallbackUrl(`wemux://auth/callback/?state=${STATE}&code=${CODE}`)?.kind, 'code')
  assert.equal(parseMobileAuthCallbackUrl('wemux://auth/callback?state=short'), null)
})

test('accepts only relative authorizePath at the fixed endpoint with matching flow', () => {
  const parsed = parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
  })
  assert.equal(parsed?.flowId, STATE)
  assert.equal(parsed?.verifier, VERIFIER)

  assert.equal(parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `/api/auth/mobile/handoff/authorize?flow=${'d'.repeat(43)}`,
  }), null)
  assert.equal(parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `https://evil.example/api/auth/mobile/handoff/authorize?flow=${STATE}`,
  }), null)
  assert.equal(parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `//evil.example/api/auth/mobile/handoff/authorize?flow=${STATE}`,
  }), null)
  assert.equal(parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}&redirect=https://evil.example`,
  }), null)
})

test('requires HTTPS and same app origin outside development', () => {
  assert.equal(resolveMobileAuthApiBaseUrl('https://wemux.ai/', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }), 'https://wemux.ai')
  assert.throws(() => resolveMobileAuthApiBaseUrl('http://wemux.ai', {
    dev: false,
    appUrl: 'http://wemux.ai/chat',
  }))
  assert.throws(() => resolveMobileAuthApiBaseUrl('https://other.example', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
  assert.throws(() => resolveMobileAuthApiBaseUrl('https://user:pass@wemux.ai', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
  assert.throws(() => resolveMobileAuthApiBaseUrl('https://wemux.ai/path', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
  assert.equal(resolveMobileAuthApiBaseUrl('http://10.0.2.2:18989', {
    dev: true,
    appUrl: 'http://10.0.2.2:15173/chat',
  }), 'http://10.0.2.2:18989')
  assert.throws(() => resolveMobileAuthApiBaseUrl('', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
  assert.throws(() => resolveMobileAuthApiBaseUrl('https://wemux.ai/?x=1', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
  assert.throws(() => resolveMobileAuthApiBaseUrl('https://wemux.ai/#hash', {
    dev: false,
    appUrl: 'https://wemux.ai/chat',
  }))
})

test('rejects init payloads with hash fragments or missing tokens', () => {
  assert.equal(parseMobileAuthInitResponse(null), null)
  assert.equal(parseMobileAuthInitResponse({
    flowId: STATE,
    verifier: VERIFIER,
    authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}#steal`,
  }), null)
  assert.equal(parseMobileAuthInitResponse({
    flowId: 'short',
    verifier: VERIFIER,
    authorizePath: `/api/auth/mobile/handoff/authorize?flow=short`,
  }), null)
})
