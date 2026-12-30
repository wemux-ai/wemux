import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isDesktopAuthCallbackUrl,
  parseDesktopAuthCallbackUrl,
} from './desktop-auth-callback'
import {
  completeDesktopSystemGoogleLogin,
  startDesktopSystemGoogleLogin,
} from './desktop-system-auth'

const FLOW_ID = 'a'.repeat(43)
const VERIFIER = 'b'.repeat(43)
const CODE = 'c'.repeat(43)

const installDesktopAuthWindow = () => {
  const globals = globalThis as Record<string, unknown>
  const previousWindow = globals.window
  const previousLocalStorage = globals.localStorage
  const storage = new Map<string, string>()
  const assigned: string[] = []
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  }
  globals.window = {
    location: {
      origin: 'wemux-app://local',
      hostname: 'local',
      protocol: 'wemux-app:',
      assign: (url: string) => { assigned.push(url) },
    },
    localStorage,
    __WEMUX_DESKTOP__: {
      platform: 'linux',
      invoke: async () => null,
      onDeepLink: () => () => {},
      onUpdate: () => () => {},
    },
  }
  globals.localStorage = localStorage
  return {
    assigned,
    storage,
    restore: () => {
      if (previousWindow === undefined) delete globals.window
      else globals.window = previousWindow
      if (previousLocalStorage === undefined) delete globals.localStorage
      else globals.localStorage = previousLocalStorage
    },
  }
}

test('desktop auth callback URLs accept only wemux://auth/callback with state and code', () => {
  assert.equal(isDesktopAuthCallbackUrl(`wemux://auth/callback?state=${FLOW_ID}&code=${CODE}`), true)
  assert.equal(isDesktopAuthCallbackUrl('wemux://chat'), false)
  assert.deepEqual(
    parseDesktopAuthCallbackUrl(`wemux://auth/callback?state=${FLOW_ID}&code=${CODE}`),
    { kind: 'code', state: FLOW_ID, code: CODE },
  )
  assert.equal(parseDesktopAuthCallbackUrl(`wemux://auth/callback?state=${FLOW_ID}&code=short`), null)
})

test('startDesktopSystemGoogleLogin opens the handoff authorize URL instead of Google directly', async () => {
  const browser = installDesktopAuthWindow()
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (input) => {
    assert.equal(String(input), 'https://wemux.ai/api/auth/mobile/handoff/init')
    return new Response(JSON.stringify({
      flowId: FLOW_ID,
      verifier: VERIFIER,
      authorizePath: `/api/auth/mobile/handoff/authorize?flow=${FLOW_ID}`,
    }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  try {
    await startDesktopSystemGoogleLogin()
    assert.deepEqual(browser.assigned, [
      `https://wemux.ai/api/auth/mobile/handoff/authorize?flow=${FLOW_ID}`,
    ])
    assert.equal(browser.storage.get('wemux.desktopGoogleAuthPending')?.includes(FLOW_ID), true)
  } finally {
    globalThis.fetch = previousFetch
    browser.restore()
  }
})

test('completeDesktopSystemGoogleLogin exchanges the one-time callback code', async () => {
  const browser = installDesktopAuthWindow()
  browser.storage.set('wemux.desktopGoogleAuthPending', JSON.stringify({
    flowId: FLOW_ID,
    verifier: VERIFIER,
  }))
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (input, init) => {
    assert.equal(String(input), 'https://wemux.ai/api/auth/mobile/handoff/exchange')
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), {
      flowId: FLOW_ID,
      code: CODE,
      verifier: VERIFIER,
    })
    return new Response(JSON.stringify({
      user: { id: 'user-1', email: 'desktop@example.com' },
      token: 'session-token',
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  try {
    const result = await completeDesktopSystemGoogleLogin(
      `wemux://auth/callback?state=${FLOW_ID}&code=${CODE}`,
    )
    assert.equal(result.token, 'session-token')
    assert.equal(result.user?.email, 'desktop@example.com')
    assert.equal(browser.storage.has('wemux.desktopGoogleAuthPending'), false)
  } finally {
    globalThis.fetch = previousFetch
    browser.restore()
  }
})
