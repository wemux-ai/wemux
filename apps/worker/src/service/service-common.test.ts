import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getInstalledWorkerExecutableCandidates,
  pickWorkerServiceHostEnv,
  resolveWorkerBinNamesForPackage,
  resolveWorkerServiceNameForPackage,
} from './service-common'

test('worker service host env excludes ambient worker selection and credentials', () => {
  const env = pickWorkerServiceHostEnv({
    PATH: '/usr/bin',
    LANG: 'en_US.UTF-8',
    SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
    WEMUX_HOST_NATIVE_BINARY: '/Applications/Wemux.app/Contents/Resources/host-native/wemux-host-darwin',
    VIBEMUX_WORKER_HOME: '/tmp/wrong-worker-home',
    VIBEMUX_CLOUD_URL: 'https://wrong.example',
    VIBEMUX_WORKER_RELEASE_CHANNEL: 'preview',
    VIBEMUX_TOKEN: 'secret',
    OPENAI_API_KEY: 'secret',
  })

  assert.equal(env.LANG, 'en_US.UTF-8')
  assert.equal(env.SSH_AUTH_SOCK, '/tmp/ssh-agent.sock')
  assert.equal(env.WEMUX_HOST_NATIVE_BINARY, '/Applications/Wemux.app/Contents/Resources/host-native/wemux-host-darwin')
  assert.equal(env.VIBEMUX_WORKER_HOME, undefined)
  assert.equal(env.VIBEMUX_CLOUD_URL, undefined)
  assert.equal(env.VIBEMUX_WORKER_RELEASE_CHANNEL, undefined)
  assert.equal(env.VIBEMUX_TOKEN, undefined)
  assert.equal(env.OPENAI_API_KEY, undefined)
})

test('wemux-worker keeps the legacy service name but resolves the new executable name', () => {
  assert.equal(resolveWorkerServiceNameForPackage('wemux-worker'), 'vibemux-worker')
  assert.deepEqual(resolveWorkerBinNamesForPackage('wemux-worker'), ['wemux-worker', 'vibemux-worker'])
  assert.equal(resolveWorkerServiceNameForPackage('wemux-worker-preview'), 'wemux-worker-preview')
  assert.deepEqual(
    resolveWorkerBinNamesForPackage('wemux-worker-preview'),
    ['wemux-worker-preview', 'vibemux-worker-preview'],
  )
  assert.equal(resolveWorkerServiceNameForPackage('vibemux-worker'), 'wemux-worker')
  assert.deepEqual(resolveWorkerBinNamesForPackage('vibemux-worker'), ['vibemux-worker', 'wemux-worker'])
})

test('installed executable candidates check the new bin name first and legacy name as fallback', () => {
  assert.deepEqual(
    getInstalledWorkerExecutableCandidates('/opt/wemux', ['wemux-worker', 'vibemux-worker'], 'linux'),
    ['/opt/wemux/bin/wemux-worker', '/opt/wemux/bin/vibemux-worker'],
  )
  assert.deepEqual(
    getInstalledWorkerExecutableCandidates('/opt/wemux', ['wemux-worker', 'vibemux-worker'], 'win32'),
    [
      '/opt/wemux/wemux-worker.cmd',
      '/opt/wemux/bin/wemux-worker.cmd',
      '/opt/wemux/vibemux-worker.cmd',
      '/opt/wemux/bin/vibemux-worker.cmd',
    ],
  )
})
