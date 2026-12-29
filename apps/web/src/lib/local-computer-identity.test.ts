import assert from 'node:assert/strict'
import test from 'node:test'
import { isCurrentComputerExecutorId } from '@shared/local-computer-identity'
import {
  readTrustedLocalComputerIdentities,
  shouldProbeLocalWorkerIdentity,
} from './local-computer-identity'

test('trusted local identities combine desktop bridge and loopback worker ids with provenance', async () => {
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: true,
    readDesktopStatus: async () => ({ executorId: ' exec-local ' }),
    probeLoopbackWorker: async () => ({ executorId: 'exec-local' }),
  })

  assert.deepEqual(identities, [
    { source: 'desktop_bridge', executorId: 'exec-local' },
    { source: 'loopback_worker', executorId: 'exec-local' },
  ])
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-local', trustedIdentities: identities }), true)
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-remote', trustedIdentities: identities }), false)
})

test('browser clients can identify the local worker through loopback without desktop bridge', async () => {
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: false,
    readDesktopStatus: async () => ({ executorId: 'must-not-be-called' }),
    probeLoopbackWorker: async () => ({ executorId: 'exec-browser-local' }),
  })

  assert.deepEqual(identities, [{ source: 'loopback_worker', executorId: 'exec-browser-local' }])
  assert.equal(identities.some((identity) => identity.executorId === 'must-not-be-called'), false)
})

test('unavailable or failing local identity sources degrade to no current-computer marker', async () => {
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: true,
    readDesktopStatus: async () => {
      throw new Error('ipc unavailable')
    },
    probeLoopbackWorker: async () => {
      throw new Error('permission denied')
    },
  })

  assert.deepEqual(identities, [])
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-remote', trustedIdentities: identities }), false)
})

test('empty desktop identity still falls back to loopback identity and avoids marking unknown ids', async () => {
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: true,
    readDesktopStatus: async () => ({ executorId: null }),
    probeLoopbackWorker: async () => ({ executorId: 'exec-loopback' }),
  })

  assert.deepEqual(identities, [{ source: 'loopback_worker', executorId: 'exec-loopback' }])
  assert.equal(isCurrentComputerExecutorId({ executorId: 'execulator-loopback-other', trustedIdentities: identities }), false)
})

test('mobile WebView shells skip local worker identity polling and never touch loopback or desktop bridges', async () => {
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: true }), false)
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: false }), true)
  // Node test runs without a window/document, so the default stays browser/desktop enabled.
  assert.equal(shouldProbeLocalWorkerIdentity(), true)

  let desktopReads = 0
  let loopbackProbes = 0
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: true,
    isMobileShell: true,
    readDesktopStatus: async () => {
      desktopReads += 1
      return { executorId: 'exec-desktop' }
    },
    probeLoopbackWorker: async () => {
      loopbackProbes += 1
      return { executorId: 'exec-loopback' }
    },
  })

  assert.deepEqual(identities, [])
  assert.equal(desktopReads, 0)
  assert.equal(loopbackProbes, 0)
})

test('ordinary mobile browsers skip local worker identity polling while desktop browsers stay enabled', async () => {
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: false, isMobileBrowser: true }), false)
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: true, isMobileBrowser: true }), false)
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: true, isMobileBrowser: false }), false)
  assert.equal(shouldProbeLocalWorkerIdentity({ isMobileShell: false, isMobileBrowser: false }), true)

  let desktopReads = 0
  let loopbackProbes = 0
  const identities = await readTrustedLocalComputerIdentities({
    isDesktop: true,
    isMobileShell: false,
    isMobileBrowser: true,
    readDesktopStatus: async () => {
      desktopReads += 1
      return { executorId: 'exec-desktop' }
    },
    probeLoopbackWorker: async () => {
      loopbackProbes += 1
      return { executorId: 'exec-loopback' }
    },
  })

  assert.deepEqual(identities, [])
  assert.equal(desktopReads, 0)
  assert.equal(loopbackProbes, 0)
})
