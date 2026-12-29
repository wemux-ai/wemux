import assert from 'node:assert/strict'
import test from 'node:test'
import { createDeepLinkDelivery } from '../src/deep-link-delivery.ts'

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const settle = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

const createHarness = (initialUrl: Promise<string | null>) => {
  const injected: string[][] = []
  const listeners: Array<(url: string) => void> = []
  let initialUrlReads = 0
  let listenerAdds = 0
  const delivery = createDeepLinkDelivery({
    getInitialURL: () => {
      initialUrlReads += 1
      return initialUrl
    },
    addUrlListener: (listener) => {
      listenerAdds += 1
      listeners.push(listener)
      return () => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
    inject: (urls) => {
      injected.push(urls)
    },
  })
  return {
    delivery,
    injected,
    listeners,
    counts: () => ({ initialUrlReads, listenerAdds, activeListeners: listeners.length }),
  }
}

test('cold start queues the initial URL and flushes it once after the WebView is ready', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.resolve('wemux://chat')
  await settle()

  assert.deepEqual(harness.injected, [])
  harness.delivery.setWebReady(true)
  harness.delivery.setWebReady(true)
  harness.delivery.setWebReady(false)
  harness.delivery.setWebReady(true)

  assert.deepEqual(harness.injected, [['wemux://chat']])
  assert.deepEqual(harness.counts(), { initialUrlReads: 1, listenerAdds: 1, activeListeners: 1 })
})

test('cold start delivers once when the initial URL resolves after the WebView is already ready', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  harness.delivery.setWebReady(true)
  initial.resolve('wemux://workspaces')
  await settle()

  assert.deepEqual(harness.injected, [['wemux://workspaces']])
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [['wemux://workspaces']])
})

test('warm opens deliver every repeated same-URL event exactly once', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.resolve(null)
  await settle()
  harness.delivery.setWebReady(true)

  const listener = harness.listeners[0]!
  listener('wemux://chat')
  listener('wemux://chat')
  listener('wemux:///meeting-records')
  listener('wemux:///meeting-records')

  assert.deepEqual(harness.injected, [
    ['wemux://chat'],
    ['wemux://chat'],
    ['wemux:///meeting-records'],
    ['wemux:///meeting-records'],
  ])
})

test('a queued cold-start URL is flushed once and later repeated same-URL opens still deliver', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.resolve('wemux://chat')
  await settle()

  const listener = harness.listeners[0]!
  listener('wemux://chat')
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [['wemux://chat', 'wemux://chat']])

  listener('wemux://chat')
  assert.deepEqual(harness.injected, [['wemux://chat', 'wemux://chat'], ['wemux://chat']])
})

test('a URL opened while the WebView reloads is queued and delivered after the next ready event', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.resolve(null)
  await settle()
  harness.delivery.setWebReady(true)
  harness.delivery.setWebReady(false)

  const listener = harness.listeners[0]!
  listener('wemux:///meeting-records')
  listener('wemux:///meeting-records')
  harness.delivery.setWebReady(true)

  assert.deepEqual(harness.injected, [['wemux:///meeting-records', 'wemux:///meeting-records']])
})

test('start and stop cycle keeps one listener, reads the initial URL once and never redelivers it', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  harness.delivery.start()
  assert.deepEqual(harness.counts(), { initialUrlReads: 1, listenerAdds: 1, activeListeners: 1 })

  harness.delivery.stop()
  assert.equal(harness.counts().activeListeners, 0)
  harness.delivery.start()
  initial.resolve('wemux://chat')
  await settle()
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [['wemux://chat']])
  assert.deepEqual(harness.counts(), { initialUrlReads: 1, listenerAdds: 2, activeListeners: 1 })

  harness.delivery.stop()
  harness.delivery.start()
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [['wemux://chat']])
  assert.deepEqual(harness.counts(), { initialUrlReads: 1, listenerAdds: 3, activeListeners: 1 })
})

test('initial URL resolving while stopped is delivered once after restart', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  harness.delivery.stop()
  initial.resolve('wemux://workspaces')
  await settle()
  assert.deepEqual(harness.injected, [])

  harness.delivery.start()
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [['wemux://workspaces']])
})

test('takePending drains queued URLs so a later ready event does not redeliver them', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.resolve('wemux://chat')
  await settle()

  assert.deepEqual(harness.delivery.takePending(), ['wemux://chat'])
  harness.delivery.setWebReady(true)
  assert.deepEqual(harness.injected, [])
})

test('a rejected initial URL read does not block warm URL events', async () => {
  const initial = createDeferred<string | null>()
  const harness = createHarness(initial.promise)
  harness.delivery.start()
  initial.reject(new Error('linking unavailable'))
  await settle()
  harness.delivery.setWebReady(true)

  harness.listeners[0]!('wemux://chat')
  assert.deepEqual(harness.injected, [['wemux://chat']])
})
