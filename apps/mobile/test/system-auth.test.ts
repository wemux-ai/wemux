import assert from 'node:assert/strict'
import test from 'node:test'
import { createSystemBrowserAuth } from '../src/system-auth.ts'

const STATE = 'a'.repeat(43)
const CODE = 'b'.repeat(43)
const VERIFIER = 'c'.repeat(43)
const APP_URL = 'https://wemux.ai/chat'
const API_BASE = 'https://wemux.ai'

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

test('starts system-browser auth by opening the same-origin authorize URL', async () => {
  const opened: string[] = []
  const auth = createSystemBrowserAuth({
    fetch: async (input) => {
      assert.equal(String(input), `${API_BASE}/api/auth/mobile/handoff/init`)
      return jsonResponse(201, {
        flowId: STATE,
        verifier: VERIFIER,
        authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
      })
    },
    openUrl: async (url) => {
      opened.push(url)
    },
  })

  const result = await auth.startSystemBrowserAuth({
    apiBaseUrl: `${API_BASE}/`,
    turnstileToken: 'turnstile-token',
    dev: false,
    appUrl: APP_URL,
  })
  assert.deepEqual(result, { opened: true })
  assert.deepEqual(opened, [`${API_BASE}/api/auth/mobile/handoff/authorize?flow=${STATE}`])
})

test('clears pending auth when the system browser cannot be opened', async () => {
  const auth = createSystemBrowserAuth({
    fetch: async () => jsonResponse(201, {
      flowId: STATE,
      verifier: VERIFIER,
      authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
    }),
    openUrl: async () => {
      throw new Error('no browser')
    },
  })

  await assert.rejects(() => auth.startSystemBrowserAuth({
    apiBaseUrl: API_BASE,
    dev: false,
    appUrl: APP_URL,
  }))
  assert.deepEqual(
    await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`),
    { status: 'pending_missing' },
  )
})

test('ignores ordinary deep links and rejects malformed auth callbacks', async () => {
  const auth = createSystemBrowserAuth({
    fetch: async () => jsonResponse(500, {}),
    openUrl: async () => undefined,
  })
  assert.deepEqual(await auth.completeSystemBrowserAuth('wemux://chat'), { status: 'ignored' })
  assert.deepEqual(
    await auth.completeSystemBrowserAuth('wemux://auth/callback?state=short'),
    { status: 'failed', reason: 'invalid_callback' },
  )
})

test('keeps pending auth when callback state does not match', async () => {
  const auth = createSystemBrowserAuth({
    fetch: async (input, init) => {
      if (String(input).endsWith('/exchange')) {
        const body = JSON.parse(String(init?.body)) as { verifier?: string }
        assert.equal(body.verifier, VERIFIER)
        return jsonResponse(200, { user: { id: 'user-1' }, token: 'session-token' })
      }
      return jsonResponse(201, {
        flowId: STATE,
        verifier: VERIFIER,
        authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
      })
    },
    openUrl: async () => undefined,
  })

  await auth.startSystemBrowserAuth({ apiBaseUrl: API_BASE, dev: false, appUrl: APP_URL })
  assert.deepEqual(
    await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${'d'.repeat(43)}&code=${CODE}`),
    { status: 'state_mismatch' },
  )
  const result = await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`)
  assert.equal(result.status, 'completed')
})

test('exchanges a matching callback once and restores pending auth after network errors', async () => {
  let exchangeCalls = 0
  const auth = createSystemBrowserAuth({
    fetch: async (input) => {
      if (String(input).endsWith('/init')) {
        return jsonResponse(201, {
          flowId: STATE,
          verifier: VERIFIER,
          authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
        })
      }
      exchangeCalls += 1
      if (exchangeCalls === 1) {
        throw new Error('offline')
      }
      return jsonResponse(200, {
        user: { id: 'user-1', onboardingCompletedAt: '2026-01-01T00:00:00.000Z' },
        token: 'session-token',
      })
    },
    openUrl: async () => undefined,
  })

  await auth.startSystemBrowserAuth({ apiBaseUrl: API_BASE, dev: false, appUrl: APP_URL })
  assert.deepEqual(
    await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`),
    { status: 'failed', reason: 'network_error' },
  )
  const completed = await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`)
  assert.equal(completed.status, 'completed')
  if (completed.status === 'completed') {
    assert.equal(completed.session.token, 'session-token')
    assert.equal(completed.session.user.id, 'user-1')
  }
  assert.deepEqual(
    await auth.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`),
    { status: 'pending_missing' },
  )
})

test('surfaces provider errors and invalid exchange payloads', async () => {
  const failing = createSystemBrowserAuth({
    fetch: async (input) => {
      if (String(input).endsWith('/init')) {
        return jsonResponse(201, {
          flowId: STATE,
          verifier: VERIFIER,
          authorizePath: `/api/auth/mobile/handoff/authorize?flow=${STATE}`,
        })
      }
      return jsonResponse(200, { user: { id: 1 }, token: '' })
    },
    openUrl: async () => undefined,
  })
  await failing.startSystemBrowserAuth({ apiBaseUrl: API_BASE, dev: false, appUrl: APP_URL })
  assert.deepEqual(
    await failing.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&error=oauth_failed`),
    { status: 'failed', reason: 'oauth_failed' },
  )

  await failing.startSystemBrowserAuth({ apiBaseUrl: API_BASE, dev: false, appUrl: APP_URL })
  assert.deepEqual(
    await failing.completeSystemBrowserAuth(`wemux://auth/callback?state=${STATE}&code=${CODE}`),
    { status: 'failed', reason: 'invalid_exchange_response' },
  )
})
