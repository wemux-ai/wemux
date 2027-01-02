import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  HOST_NATIVE_BINARY_ENV,
  ensureLocalWorker,
  installLocalWorker,
  parseMacosServicePlistEnv,
  patchMacosServicePlistEnv,
  repairRunningMacosWorkerHostEnv,
  startLocalWorkerService,
  syncMacosServiceHostNativeEnv,
} from './local-worker.mjs'

const PACKAGED_SIDECAR = '/Applications/Wemux.app/Contents/Resources/host-native/wemux-host-darwin'

const SAMPLE_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.wemux.wemux-worker</string>
    <key>ProgramArguments</key>
    <array>
        <string>/Users/demo/.wemux-worker/bin/wemux-worker-node-wrapper</string>
        <string>daemon</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>HOME</key>
        <string>/Users/demo</string>
        <key>WEMUX_WORKER_HOME</key>
        <string>/Users/demo/.wemux</string>
        <key>WEMUX_WORKER_PORT_PROFILE</key>
        <string>production</string>
    </dict>
</dict>
</plist>
`

const UNIX_INSTALLER_FIXTURE = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'PAIRING_CODE=""',
  'WORKER_WRAPPER="$INSTALL_DIR/bin/$BIN_NAME-node-wrapper"',
  'while [[ $# -gt 0 ]]; do',
  '  case "$1" in',
  '    --pairing-code) PAIRING_CODE="${2:-}"; shift 2 ;;',
  '    --name) WORKER_NAME="${2:-}"; shift 2 ;;',
  '    --server-url) SERVER_URL="${2:-}"; shift 2 ;;',
  '    -h|--help) echo "Usage:"; echo "  install-worker.sh --pairing-code <CODE>"; exit 0 ;;',
  '  esac',
  'done',
  'MANIFEST_URL="$SERVER_URL/install/worker/manifest.json"',
  '"$WORKER_WRAPPER" connect --pairing-code "$PAIRING_CODE" --server-url "$SERVER_URL" --no-start',
].join('\n')

const withTempPlist = (text = SAMPLE_PLIST) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'wemux-plist-test-'))
  const envPath = path.join(dir, 'com.wemux.wemux-worker.plist')
  writeFileSync(envPath, text, 'utf8')
  return { envPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const createExitChild = (code) => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  setImmediate(() => child.emit('exit', code, null))
  return child
}

test('patchMacosServicePlistEnv adds the sidecar path without touching existing env or keys', () => {
  const patched = patchMacosServicePlistEnv(SAMPLE_PLIST, { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR })
  assert.equal(patched.changed, true)
  assert.match(patched.text, /<string>com\.wemux\.wemux-worker<\/string>/)
  assert.match(patched.text, /<string>\/Users\/demo\/\.wemux-worker\/bin\/wemux-worker-node-wrapper<\/string>/)
  assert.match(patched.text, /<key>HOME<\/key>\s*<string>\/Users\/demo<\/string>/)
  assert.deepEqual(parseMacosServicePlistEnv(patched.text), {
    WEMUX_WORKER_HOME: '/Users/demo/.wemux',
    WEMUX_WORKER_PORT_PROFILE: 'production',
    [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR,
  })
  // The new key lands inside EnvironmentVariables, before its closing dict.
  assert.match(patched.text, /<key>WEMUX_WORKER_PORT_PROFILE<\/key>\s*<string>production<\/string>\s*<key>WEMUX_HOST_NATIVE_BINARY<\/key>\s*<string>\/Applications\/Wemux\.app\/Contents\/Resources\/host-native\/wemux-host-darwin<\/string>\s*<\/dict>\s*<\/dict>/)

  const idempotent = patchMacosServicePlistEnv(patched.text, { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR })
  assert.equal(idempotent.changed, false)
  assert.equal(idempotent.text, patched.text)

  assert.equal(patchMacosServicePlistEnv('<plist><dict><key>Label</key><string>x</string></dict></plist>', { A: 'b' }), null)
})

test('patchMacosServicePlistEnv updates a stale sidecar path in place', () => {
  const stale = patchMacosServicePlistEnv(SAMPLE_PLIST, { [HOST_NATIVE_BINARY_ENV]: '/Applications/Old.app/Contents/Resources/host-native/wemux-host-darwin' }).text
  const patched = patchMacosServicePlistEnv(stale, { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR })
  assert.equal(patched.changed, true)
  assert.equal(patched.text.match(/WEMUX_HOST_NATIVE_BINARY/g)?.length, 1)
  assert.equal(parseMacosServicePlistEnv(patched.text)[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
})

test('syncMacosServiceHostNativeEnv writes only when the installed plist differs', () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    assert.deepEqual(syncMacosServiceHostNativeEnv({ envPath, binaryPath: PACKAGED_SIDECAR, platform: 'win32' }), { changed: false })
    assert.deepEqual(syncMacosServiceHostNativeEnv({ envPath, binaryPath: '', platform: 'darwin' }), { changed: false })
    assert.deepEqual(syncMacosServiceHostNativeEnv({ envPath: `${envPath}.missing`, binaryPath: PACKAGED_SIDECAR, platform: 'darwin' }), { changed: false })

    assert.deepEqual(syncMacosServiceHostNativeEnv({ envPath, binaryPath: PACKAGED_SIDECAR, platform: 'darwin' }), { changed: true })
    assert.equal(parseMacosServicePlistEnv(readFileSync(envPath, 'utf8'))[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
    assert.deepEqual(syncMacosServiceHostNativeEnv({ envPath, binaryPath: PACKAGED_SIDECAR, platform: 'darwin' }), { changed: false })
  } finally {
    cleanup()
  }
})

test('installLocalWorker passes the packaged sidecar env to the official installer so service install persists it', async () => {
  const spawns = []
  const result = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    name: 'test-mac',
    platform: 'darwin',
    env: { ...process.env, PATH: '/sentinel/bin' },
    workerEnv: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify({ packageName: 'wemux-worker', packageVersion: '0.3.136' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      assert.equal(url, 'https://wemux.ai/install/worker.sh')
      return new Response(UNIX_INSTALLER_FIXTURE, { status: 200, headers: { 'content-type': 'text/x-shellscript' } })
    },
    spawnImpl: (command, args, options) => {
      spawns.push({ command, args, env: options.env })
      return createExitChild(0)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0].command, '/bin/bash')
  assert.equal(spawns[0].env[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
  assert.equal(spawns[0].env.PATH, '/sentinel/bin')
})

test('startLocalWorkerService persists the sidecar env and reloads a loaded launchd job', async () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    const commands = []
    const result = await startLocalWorkerService({
      platform: 'darwin',
      environment: 'production',
      env: { ...process.env, [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      installation: {
        cliPath: null,
        paired: true,
        devWorker: null,
        serviceInstalls: [{
          serviceName: 'wemux-worker',
          format: 'plist',
          label: 'com.wemux.wemux-worker',
          envPath,
          workerPath: '',
          args: [],
          env: { WEMUX_WORKER_HOME: '/Users/demo/.wemux' },
        }],
      },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(0)
      },
    })
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    assert.deepEqual(result, { started: true, method: 'launchd', serviceName: 'wemux-worker' })
    assert.deepEqual(commands, [
      ['launchctl', 'print', `gui/${uid}/com.wemux.wemux-worker`],
      ['launchctl', 'bootout', `gui/${uid}/com.wemux.wemux-worker`],
      ['launchctl', 'bootstrap', `gui/${uid}`, envPath],
      ['launchctl', 'kickstart', '-k', `gui/${uid}/com.wemux.wemux-worker`],
    ])
    assert.equal(parseMacosServicePlistEnv(readFileSync(envPath, 'utf8'))[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
  } finally {
    cleanup()
  }
})

test('startLocalWorkerService does not reload a loaded job whose sidecar env is already current', async () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    syncMacosServiceHostNativeEnv({ envPath, binaryPath: PACKAGED_SIDECAR, platform: 'darwin' })
    const before = readFileSync(envPath, 'utf8')
    const commands = []
    const result = await startLocalWorkerService({
      platform: 'darwin',
      environment: 'production',
      env: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      installation: {
        cliPath: null,
        paired: true,
        devWorker: null,
        serviceInstalls: [{
          serviceName: 'wemux-worker',
          format: 'plist',
          label: 'com.wemux.wemux-worker',
          envPath,
          workerPath: '',
          args: [],
          env: { WEMUX_WORKER_HOME: '/Users/demo/.wemux' },
        }],
      },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(0)
      },
    })
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    assert.deepEqual(result, { started: true, method: 'launchd', serviceName: 'wemux-worker' })
    assert.deepEqual(commands, [
      ['launchctl', 'print', `gui/${uid}/com.wemux.wemux-worker`],
      ['launchctl', 'kickstart', '-k', `gui/${uid}/com.wemux.wemux-worker`],
    ])
    assert.equal(readFileSync(envPath, 'utf8'), before)
  } finally {
    cleanup()
  }
})

test('repairRunningMacosWorkerHostEnv persists the sidecar env and reloads the worker once', async () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    const commands = []
    const installation = {
      serviceInstalls: [{
        serviceName: 'wemux-worker',
        format: 'plist',
        label: 'com.wemux.wemux-worker',
        envPath,
        env: {},
      }],
    }
    const options = {
      installation,
      environment: 'production',
      platform: 'darwin',
      env: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      workerEnv: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(0)
      },
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    assert.deepEqual(await repairRunningMacosWorkerHostEnv(options), { changed: true, restarted: true })
    assert.deepEqual(commands, [
      ['launchctl', 'print', `gui/${uid}/com.wemux.wemux-worker`],
      ['launchctl', 'bootout', `gui/${uid}/com.wemux.wemux-worker`],
      ['launchctl', 'bootstrap', `gui/${uid}`, envPath],
      ['launchctl', 'kickstart', '-k', `gui/${uid}/com.wemux.wemux-worker`],
    ])
    assert.equal(parseMacosServicePlistEnv(readFileSync(envPath, 'utf8'))[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)

    commands.length = 0
    assert.deepEqual(await repairRunningMacosWorkerHostEnv(options), { changed: false, restarted: false })
    assert.deepEqual(commands, [])
  } finally {
    cleanup()
  }
})

test('repairRunningMacosWorkerHostEnv only prepares the plist when the job is not loaded', async () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    const commands = []
    const result = await repairRunningMacosWorkerHostEnv({
      installation: {
        serviceInstalls: [{
          serviceName: 'wemux-worker',
          format: 'plist',
          label: 'com.wemux.wemux-worker',
          envPath,
          env: {},
        }],
      },
      environment: 'production',
      platform: 'darwin',
      env: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      workerEnv: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(args[0] === 'print' ? 113 : 0)
      },
    })
    assert.deepEqual(result, { changed: true, restarted: false })
    assert.equal(commands.length, 1)
    assert.equal(commands[0][1], 'print')
    assert.equal(parseMacosServicePlistEnv(readFileSync(envPath, 'utf8'))[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
  } finally {
    cleanup()
  }
})

test('ensureLocalWorker repairs a running macOS launchd worker whose plist lacks the sidecar env', async () => {
  const { envPath, cleanup } = withTempPlist()
  try {
    const commands = []
    const status = await ensureLocalWorker({
      environment: 'production',
      platform: 'darwin',
      probe: async () => ({ running: true, host: '127.0.0.1', port: 48100, environment: 'production' }),
      installationLoader: () => ({
        cliPath: '/Users/demo/.wemux-worker/bin/wemux-worker',
        paired: true,
        devWorker: null,
        serviceInstalls: [{
          serviceName: 'wemux-worker',
          format: 'plist',
          label: 'com.wemux.wemux-worker',
          envPath,
          env: { WEMUX_WORKER_HOME: '/Users/demo/.wemux' },
        }],
      }),
      workerEnv: { [HOST_NATIVE_BINARY_ENV]: PACKAGED_SIDECAR },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(0)
      },
      intervalMs: 0,
      sleepImpl: async () => {},
    })
    assert.equal(status.running, true)
    assert.equal(status.reason, 'already_running')
    assert.deepEqual(status.hostEnvRepair, { changed: true, restarted: true })
    assert.equal(parseMacosServicePlistEnv(readFileSync(envPath, 'utf8'))[HOST_NATIVE_BINARY_ENV], PACKAGED_SIDECAR)
    assert.equal(commands.some((entry) => entry[1] === 'bootout'), true)
    assert.equal(commands.some((entry) => entry[1] === 'kickstart'), true)
  } finally {
    cleanup()
  }
})
