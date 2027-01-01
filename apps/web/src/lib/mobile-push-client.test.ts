import assert from 'node:assert/strict'
import test from 'node:test'
import { syncMobilePushRegistration, unregisterMobilePush, type MobilePushRegisterResult } from './mobile-push-client'

const withGlobals = async (setup: () => void, run: () => Promise<void>) => {
  const previousWindow = (globalThis as { window?: unknown }).window
  const previousDocument = (globalThis as { document?: unknown }).document
  setup()
  try {
    await run()
  } finally {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previousWindow
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
  }
}

test('syncMobilePushRegistration is a no-op outside the React Native mobile shell', async () => {
  let calls = 0
  await withGlobals(() => {
    ;(globalThis as { window?: unknown }).window = {
      location: { origin: 'https://wemux.ai' },
      invokeNativeShell: () => { calls += 1 },
    }
  }, async () => {
    assert.equal(await syncMobilePushRegistration('token-1'), null)
    await unregisterMobilePush()
  })
  assert.equal(calls, 0)
})

test('syncMobilePushRegistration forwards origin and auth token to the mobile bridge', async () => {
  const invocations: Array<{ command: string; args?: Record<string, unknown> }> = []
  await withGlobals(() => {
    ;(globalThis as { window?: unknown }).window = {
      location: { origin: 'https://wemux.ai' },
      __WEMUX_MOBILE__: {
        platform: 'ios',
        onDeepLink: () => () => {},
        onUpdate: () => () => {},
        invoke: async (command: string, args?: Record<string, unknown>) => {
          invocations.push({ command, args })
          return { registered: true, id: 'dt-1' } satisfies MobilePushRegisterResult
        },
      },
    }
  }, async () => {
    const result = await syncMobilePushRegistration('session-token-1')
    assert.deepEqual(result, { registered: true, id: 'dt-1' })
    await syncMobilePushRegistration(null)
    await syncMobilePushRegistration('   ')
    await unregisterMobilePush()
  })
  assert.deepEqual(invocations, [
    { command: 'push_register', args: { apiBaseUrl: 'https://wemux.ai', accessToken: 'session-token-1' } },
    { command: 'push_unregister', args: undefined },
    { command: 'push_unregister', args: undefined },
    { command: 'push_unregister', args: undefined },
  ])
})

test('syncMobilePushRegistration swallows bridge errors and never throws', async () => {
  await withGlobals(() => {
    ;(globalThis as { window?: unknown }).window = {
      location: { origin: 'https://wemux.ai' },
      __WEMUX_MOBILE__: {
        platform: 'android',
        onDeepLink: () => () => {},
        onUpdate: () => () => {},
        invoke: async () => { throw new Error('native unavailable') },
      },
    }
  }, async () => {
    assert.equal(await syncMobilePushRegistration('session-token-1'), null)
    await unregisterMobilePush()
  })
})
