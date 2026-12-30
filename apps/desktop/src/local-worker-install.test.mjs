import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  DESKTOP_CONTROL_PLANE_URL_ENV,
  buildMainBoundInstallRequest,
  installLocalWorker,
  isOfficialWorkerInstallScript,
  resolveDesktopControlPlaneOrigin,
  resolveWorkerInstallScriptUrl,
} from './local-worker.mjs'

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
  '    -h|--help) echo "Usage:"; exit 0 ;;',
  '  esac',
  'done',
  'MANIFEST_URL="$SERVER_URL/install/worker/manifest.json"',
  '"$WORKER_WRAPPER" connect --pairing-code "$PAIRING_CODE" --server-url "$SERVER_URL" --no-start',
].join('\n')

const BOOTSTRAP_GUIDE_SCRIPT = [
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'TMP_SCRIPT="$(mktemp "${TMPDIR:-/tmp}/wemux-worker-install.XXXXXX")"',
  'trap \'rm -f "$TMP_SCRIPT"\' EXIT',
  'curl -fsSL "https://wemux.ai/install/worker.sh" -o "$TMP_SCRIPT"',
  'exec bash "$TMP_SCRIPT" "$@"',
].join('\n')

const WINDOWS_INSTALLER_FIXTURE = [
  'param(',
  '  [Parameter(Mandatory = $true)]',
  '  [string]$PairingCode,',
  '  [string]$WorkerName = "",',
  '  [string]$ServerUrl = "https://wemux.ai"',
  ')',
  '$manifestUrl = "$ServerUrl/install/worker/manifest.json"',
  '& $workerBin connect --pairing-code $PairingCode --server-url $ServerUrl --no-start',
  '& $workerBin service install --name $ServiceName --worker-path $workerBin',
].join('\n')

const createMockChild = ({ exitCode = 0, stderr = '', stdout = '', error = null, hang = false } = {}) => {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killCalls = 0
  child.kill = () => {
    child.killCalls += 1
  }
  if (!hang) {
    setImmediate(() => {
      if (stdout) child.stdout.emit('data', stdout)
      if (stderr) child.stderr.emit('data', stderr)
      if (error) child.emit('error', error)
      else child.emit('exit', exitCode, null)
    })
  }
  return child
}

const scriptResponse = (body = UNIX_INSTALLER_FIXTURE) => new Response(body, {
  status: 200,
  headers: { 'content-type': 'text/x-shellscript; charset=utf-8' },
})

const PRODUCTION_MANIFEST = {
  packageName: 'wemux-worker',
  packageVersion: '0.3.135',
  binName: 'wemux-worker',
  fileName: 'wemux-worker-0.3.135.tgz',
}

const manifestResponse = (manifest = PRODUCTION_MANIFEST) => new Response(JSON.stringify(manifest), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

const withManifestFetch = (fetchImpl) => async (url, init) => {
  if (String(url).includes('/install/worker/manifest.json')) {
    return manifestResponse()
  }
  return fetchImpl(url, init)
}

test('installer script URL selects /install/worker.sh on macOS/Linux and /install.ps1 on Windows', () => {
  assert.equal(resolveWorkerInstallScriptUrl('https://wemux.ai', 'darwin'), 'https://wemux.ai/install/worker.sh')
  assert.equal(resolveWorkerInstallScriptUrl('https://wemux.ai/', 'linux'), 'https://wemux.ai/install/worker.sh')
  assert.equal(resolveWorkerInstallScriptUrl('https://wemux.ai', 'win32'), 'https://wemux.ai/install.ps1')
  assert.equal(resolveWorkerInstallScriptUrl('http://127.0.0.1:8989', 'darwin'), 'http://127.0.0.1:8989/install/worker.sh')
  assert.equal(resolveWorkerInstallScriptUrl('http://example.com', 'darwin'), null)
  assert.equal(resolveWorkerInstallScriptUrl('file:///tmp/install.sh', 'darwin'), null)
})

test('official installer validation accepts full scripts and rejects the /install bootstrap guide and lookalikes', () => {
  assert.equal(isOfficialWorkerInstallScript(UNIX_INSTALLER_FIXTURE, { platform: 'darwin' }), true)
  assert.equal(isOfficialWorkerInstallScript(UNIX_INSTALLER_FIXTURE, { platform: 'linux' }), true)
  assert.equal(isOfficialWorkerInstallScript(WINDOWS_INSTALLER_FIXTURE, { platform: 'win32' }), true)
  assert.equal(isOfficialWorkerInstallScript(BOOTSTRAP_GUIDE_SCRIPT, { platform: 'darwin' }), false)
  assert.equal(isOfficialWorkerInstallScript(BOOTSTRAP_GUIDE_SCRIPT, { platform: 'win32' }), false)
  assert.equal(isOfficialWorkerInstallScript('<!doctype html><html>--pairing-code worker</html>', { platform: 'darwin' }), false)
  assert.equal(isOfficialWorkerInstallScript('#!/bin/sh\necho "worker --pairing-code"\n', { platform: 'darwin' }), false)
  assert.equal(isOfficialWorkerInstallScript(UNIX_INSTALLER_FIXTURE.replace('connect --pairing-code', 'echo'), { platform: 'darwin' }), false)
  assert.equal(isOfficialWorkerInstallScript('', { platform: 'darwin' }), false)
  assert.equal(isOfficialWorkerInstallScript(null, { platform: 'darwin' }), false)
})

test('installLocalWorker rejects a preview manifest when the desktop channel is production', async () => {
  const spawnCalls = []
  const result = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    platform: 'darwin',
    expectedChannel: 'production',
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return manifestResponse({
          packageName: 'wemux-worker-preview',
          packageVersion: '0.3.135-preview.test',
          binName: 'wemux-worker-preview',
          fileName: 'wemux-worker-preview.tgz',
        })
      }
      return scriptResponse()
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args)
      return createMockChild()
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'installer_channel_mismatch')
  assert.equal(result.expectedChannel, 'production')
  assert.equal(result.actualChannel, 'preview')
  assert.deepEqual(spawnCalls, [])
})

test('installLocalWorker rejects the bootstrap /install guide script without spawning', async () => {
  const spawnCalls = []
  const result = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    platform: 'darwin',
    fetchImpl: withManifestFetch(async (url) => {
      assert.equal(url, 'https://wemux.ai/install/worker.sh')
      return scriptResponse(BOOTSTRAP_GUIDE_SCRIPT)
    }),
    spawnImpl: (...args) => {
      spawnCalls.push(args)
      return createMockChild()
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'installer_script_invalid')
  assert.deepEqual(spawnCalls, [])
})

test('installLocalWorker rejects redirects, opaque redirects, final-origin drift, and non-text responses without spawning', async () => {
  const spawnCalls = []
  const cases = [
    {
      name: '302',
      response: new Response('', { status: 302, headers: { location: 'https://evil.example/install.sh' } }),
      error: 'installer_redirect_rejected',
    },
    {
      name: '301',
      response: new Response('', { status: 301, headers: { location: 'http://127.0.0.1:8989/install/worker.sh' } }),
      error: 'installer_redirect_rejected',
    },
    {
      name: 'opaqueredirect',
      response: { type: 'opaqueredirect', status: 0, ok: false, redirected: false, headers: new Headers(), text: async () => UNIX_INSTALLER_FIXTURE },
      error: 'installer_redirect_rejected',
    },
    {
      name: 'redirected flag',
      response: { type: 'basic', status: 200, ok: true, redirected: true, url: 'https://wemux.ai/install/worker.sh', headers: new Headers(), text: async () => UNIX_INSTALLER_FIXTURE },
      error: 'installer_redirect_rejected',
    },
    {
      name: 'final URL origin drift',
      response: { type: 'basic', status: 200, ok: true, redirected: false, url: 'https://evil.example/install/worker.sh', headers: new Headers(), text: async () => UNIX_INSTALLER_FIXTURE },
      error: 'installer_redirect_rejected',
    },
    {
      name: 'http error',
      response: new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } }),
      error: 'installer_http_error',
    },
    {
      name: 'html page',
      response: new Response('<!doctype html><html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      error: 'installer_script_invalid',
    },
    {
      name: 'json error',
      response: new Response('{"message":"login required"}', { status: 200, headers: { 'content-type': 'application/json' } }),
      error: 'installer_script_invalid',
    },
    {
      name: 'oversized script',
      response: scriptResponse(`${UNIX_INSTALLER_FIXTURE}\n# ${'x'.repeat(2_000_001)}`),
      error: 'installer_script_invalid',
    },
  ]
  for (const entry of cases) {
    const result = await installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      platform: 'darwin',
      fetchImpl: withManifestFetch(async (url, init) => {
        assert.equal(url, 'https://wemux.ai/install/worker.sh')
        assert.equal(init.redirect, 'manual', entry.name)
        return entry.response
      }),
      spawnImpl: (...args) => {
        spawnCalls.push(args)
        return createMockChild()
      },
    })
    assert.equal(result.ok, false, entry.name)
    assert.equal(result.error, entry.error, entry.name)
  }
  assert.deepEqual(spawnCalls, [])
})

test('installLocalWorker offline, timeout, and fetch failures return sanitized codes without spawning', async () => {
  const spawnCalls = []
  const offline = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    platform: 'darwin',
    fetchImpl: async () => {
      throw new TypeError('fetch failed: getaddrinfo ENOTFOUND internal.example token=SECRET123')
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args)
      return createMockChild()
    },
  })
  assert.deepEqual(offline, {
    ok: false,
    error: 'installer_download_failed',
    scriptUrl: 'https://wemux.ai/install/worker.sh',
  })
  assert.equal(JSON.stringify(offline).includes('SECRET123'), false)
  assert.equal(JSON.stringify(offline).includes('internal.example'), false)

  const timedOut = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    platform: 'darwin',
    fetchImpl: async () => {
      const error = new Error('The operation was aborted due to timeout')
      error.name = 'TimeoutError'
      throw error
    },
    spawnImpl: (...args) => {
      spawnCalls.push(args)
      return createMockChild()
    },
  })
  assert.equal(timedOut.ok, false)
  assert.equal(timedOut.error, 'installer_download_timeout')
  assert.deepEqual(spawnCalls, [])
})

test('installLocalWorker sanitizes installer stderr/stdout, spawn errors, and timeouts and cleans temp dirs on failure', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-installer-failure-'))
  try {
    let scriptPathSeen = ''
    const failed = await installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      name: 'mac',
      platform: 'darwin',
      tmpdir: tempRoot,
      fetchImpl: withManifestFetch(async () => scriptResponse()),
      spawnImpl: (command, args) => {
        scriptPathSeen = args[0]
        assert.equal(command, '/bin/bash')
        assert.equal(readFileSync(scriptPathSeen, 'utf8'), UNIX_INSTALLER_FIXTURE)
        return createMockChild({
          exitCode: 7,
          stderr: 'pairing code ABCD1234 rejected; token=SUPERSECRET; /Users/private/path\n',
          stdout: 'Authorization: Bearer LEAKED\n',
        })
      },
    })
    assert.deepEqual(failed, {
      ok: false,
      error: 'installer_exit_nonzero',
      exitCode: 7,
      scriptUrl: 'https://wemux.ai/install/worker.sh',
    })
    const serialized = JSON.stringify(failed)
    for (const secret of ['ABCD1234', 'SUPERSECRET', 'LEAKED', '/Users/private/path']) {
      assert.equal(serialized.includes(secret), false, secret)
    }
    assert.equal(existsSync(path.dirname(scriptPathSeen)), false)
    assert.deepEqual(readdirSync(tempRoot), [])

    const spawnError = await installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      platform: 'darwin',
      tmpdir: tempRoot,
      fetchImpl: withManifestFetch(async () => scriptResponse()),
      spawnImpl: () => createMockChild({ error: new Error('spawn /bin/bash ENOENT') }),
    })
    assert.equal(spawnError.ok, false)
    assert.equal(spawnError.error, 'installer_spawn_failed')
    assert.equal(JSON.stringify(spawnError).includes('ENOENT'), false)

    let hangChild = null
    const timeoutsBefore = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length
    const timedOut = await installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      platform: 'darwin',
      tmpdir: tempRoot,
      timeoutMs: 15,
      fetchImpl: withManifestFetch(async () => scriptResponse()),
      spawnImpl: () => {
        hangChild = createMockChild({ hang: true })
        return hangChild
      },
    })
    assert.equal(timedOut.ok, false)
    assert.equal(timedOut.error, 'installer_timeout')
    assert.equal(hangChild.killCalls, 1)
    assert.deepEqual(readdirSync(tempRoot), [])
    const timeoutsAfter = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length
    assert.equal(timeoutsAfter, timeoutsBefore, 'installer timeout timer must be cleared')
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('resolveDesktopControlPlaneOrigin binds the installer source to main-owned config and fails closed', () => {
  assert.equal(resolveDesktopControlPlaneOrigin({ env: {}, isPackaged: true }), 'https://wemux.ai')
  assert.equal(resolveDesktopControlPlaneOrigin({ env: {}, isPackaged: false }), 'http://127.0.0.1:8989')
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { [DESKTOP_CONTROL_PLANE_URL_ENV]: ' https://selfhosted.example/ ' },
    isPackaged: true,
  }), 'https://selfhosted.example')
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: {},
    isPackaged: false,
    remoteOrigin: 'https://wemux.xyz',
  }), 'https://wemux.xyz')
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { [DESKTOP_CONTROL_PLANE_URL_ENV]: 'http://evil.example' },
    isPackaged: true,
  }), null)
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: {},
    isPackaged: false,
    remoteOrigin: 'http://wemux.ai',
  }), null)
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { [DESKTOP_CONTROL_PLANE_URL_ENV]: 'https://configured.example', WEMUX_CLOUD_URL: 'https://other.example' },
    isPackaged: false,
  }), 'https://configured.example')
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { WEMUX_CLOUD_URL: 'http://127.0.0.1:18989' },
    isPackaged: false,
  }), 'http://127.0.0.1:18989')
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { WEMUX_CLOUD_URL: 'http://evil.example' },
    isPackaged: false,
  }), null)
  assert.equal(resolveDesktopControlPlaneOrigin({
    env: { [DESKTOP_CONTROL_PLANE_URL_ENV]: 'file:///tmp/install.sh' },
    isPackaged: false,
    remoteOrigin: 'https://wemux.ai',
  }), null)
})

test('buildMainBoundInstallRequest rejects any renderer-supplied serverUrl and uses only the main origin', () => {
  assert.deepEqual(
    buildMainBoundInstallRequest({
      rendererArgs: { pairingCode: ' ABCD1234 ' },
      controlPlaneOrigin: 'https://wemux.ai',
    }),
    { ok: true, serverUrl: 'https://wemux.ai', pairingCode: 'ABCD1234' },
  )
  for (const serverUrl of ['https://evil.example', 'https://wemux.ai', 'http://127.0.0.1:8989', '', undefined]) {
    assert.deepEqual(
      buildMainBoundInstallRequest({
        rendererArgs: { pairingCode: 'ABCD1234', serverUrl },
        controlPlaneOrigin: 'https://wemux.ai',
      }),
      { ok: false, error: 'install_source_main_bound' },
    )
  }
  assert.deepEqual(
    buildMainBoundInstallRequest({
      rendererArgs: { pairingCode: 'bad code; rm -rf /' },
      controlPlaneOrigin: 'https://wemux.ai',
    }),
    { ok: false, error: 'invalid pairing code' },
  )
  assert.deepEqual(
    buildMainBoundInstallRequest({
      rendererArgs: { pairingCode: 'ABCD1234' },
      controlPlaneOrigin: 'http://evil.example',
    }),
    { ok: false, error: 'control_plane_not_configured' },
  )
})

// Opt-in Mac/live network check: downloads the real official script through the
// same fetch/validation/temp-file path but mocks spawn, so it never installs or
// touches launchd, the user's worker, or running desktop client.
test('live official installer contract (opt-in, mock spawn, no host install)', {
  skip: process.env.WEMUX_LIVE_INSTALL_CONTRACT !== '1',
}, async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-live-install-contract-'))
  try {
    let captured = null
    const result = await installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      name: 'mac-contract-test',
      platform: 'darwin',
      tmpdir: tempRoot,
      spawnImpl: (command, args) => {
        captured = {
          command,
          args,
          script: readFileSync(args[0], 'utf8'),
        }
        return createMockChild({ exitCode: 0 })
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.scriptUrl, 'https://wemux.ai/install/worker.sh')
    assert.ok(captured)
    assert.equal(captured.command, '/bin/bash')
    assert.equal(captured.args[0].startsWith(tempRoot), true)
    assert.equal(captured.args.slice(1, 5).join(' '), '--pairing-code ABCD1234 --server-url https://wemux.ai')
    assert.equal(captured.args[5], '--name')
    assert.equal(captured.args[6], 'mac-contract-test')
    assert.equal(isOfficialWorkerInstallScript(captured.script, { platform: 'darwin' }), true)
    assert.ok(captured.script.length > 5_000)
    assert.equal(existsSync(path.dirname(captured.args[0])), false)
    assert.deepEqual(readdirSync(tempRoot), [])

    const bootstrapResponse = await fetch('https://wemux.ai/install')
    assert.equal(bootstrapResponse.status, 200)
    const bootstrap = await bootstrapResponse.text()
    assert.equal(bootstrap.includes('--pairing-code'), false)
    assert.equal(isOfficialWorkerInstallScript(bootstrap, { platform: 'darwin' }), false)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
