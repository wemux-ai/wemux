import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildWorkerInstallBootstrapScript,
  buildWorkerInstallPowerShellScript,
  buildWorkerInstallScript,
} from './worker-install-routes'

type InstallResult = {
  ok: boolean
  error?: string
  exitCode?: number | null
  scriptUrl?: string
}

type DesktopLocalWorkerModule = {
  installLocalWorker: (options: {
    serverUrl: string
    pairingCode: string
    name?: string
    platform?: string
    tmpdir?: string
    timeoutMs?: number
    fetchImpl?: (url: string, init: { redirect?: string }) => Promise<Response>
    spawnImpl?: (command: string, args: string[]) => unknown
  }) => Promise<InstallResult>
  isOfficialWorkerInstallScript: (script: unknown, options?: { platform?: string }) => boolean
  resolveDesktopControlPlaneOrigin: (options: {
    env?: Record<string, string | undefined>
    isPackaged?: boolean
    remoteOrigin?: string
  }) => string | null
  buildMainBoundInstallRequest: (options: {
    rendererArgs?: Record<string, unknown>
    controlPlaneOrigin?: string | null
  }) => { ok: boolean; serverUrl?: string; pairingCode?: string; error?: string }
}

const localWorker = await import(new URL('../../../desktop/src/local-worker.mjs', import.meta.url).href) as DesktopLocalWorkerModule

const manifest = {
  packageName: 'wemux-worker',
  packageVersion: '0.3.133',
  binName: 'wemux-worker',
  fileName: 'wemux-worker-0.3.133.tgz',
  builtAt: '2026-12-29T00:00:00.000Z',
  commitSha: 'abc12345',
}

const createMockChild = (exitCode = 0) => {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    kill: () => void
  }
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  setImmediate(() => child.emit('exit', exitCode, null))
  return child
}

test('real server worker.sh is accepted by the Mac installer and spawned with its actual argv contract', async () => {
  const realScript = buildWorkerInstallScript('https://wemux.ai', manifest)
  assert.equal(localWorker.isOfficialWorkerInstallScript(realScript, { platform: 'darwin' }), true)
  assert.equal(localWorker.isOfficialWorkerInstallScript(realScript, { platform: 'linux' }), true)

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-mac-contract-'))
  try {
    const spawns: Array<{ command: string; args: string[]; script: string }> = []
    let fetchedUrl = ''
    let redirectMode = ''
    const result = await localWorker.installLocalWorker({
      serverUrl: 'https://wemux.ai',
      pairingCode: 'ABCD1234',
      name: 'test-mac',
      platform: 'darwin',
      tmpdir: tempRoot,
      fetchImpl: async (url, init) => {
        if (String(url).includes('/install/worker/manifest.json')) {
          return new Response(JSON.stringify(manifest), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        fetchedUrl = url
        redirectMode = String(init.redirect)
        return new Response(realScript, {
          status: 200,
          headers: { 'content-type': 'text/x-shellscript; charset=utf-8' },
        })
      },
      spawnImpl: (command, args) => {
        spawns.push({ command, args, script: readFileSync(args[0], 'utf8') })
        return createMockChild(0)
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.scriptUrl, 'https://wemux.ai/install/worker.sh')
    assert.equal(fetchedUrl, 'https://wemux.ai/install/worker.sh')
    assert.equal(redirectMode, 'manual')
    assert.equal(spawns.length, 1)
    assert.equal(spawns[0].command, '/bin/bash')
    assert.deepEqual(spawns[0].args.slice(1), [
      '--pairing-code', 'ABCD1234',
      '--server-url', 'https://wemux.ai',
      '--name', 'test-mac',
    ])
    assert.equal(spawns[0].script, realScript)
    assert.equal(existsSync(path.dirname(spawns[0].args[0])), false)
    assert.deepEqual(readdirSync(tempRoot), [])
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('real server PowerShell installer is accepted for Windows with named parameters', async () => {
  const realScript = buildWorkerInstallPowerShellScript('https://wemux.ai', manifest)
  assert.equal(localWorker.isOfficialWorkerInstallScript(realScript, { platform: 'win32' }), true)
  assert.equal(localWorker.isOfficialWorkerInstallScript(realScript, { platform: 'darwin' }), false)

  const spawns: Array<{ command: string; args: string[] }> = []
  const result = await localWorker.installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    name: 'win-box',
    platform: 'win32',
    fetchImpl: async (url, init) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      assert.equal(url, 'https://wemux.ai/install.ps1')
      assert.equal(init.redirect, 'manual')
      return new Response(realScript, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    },
    spawnImpl: (command, args) => {
      spawns.push({ command, args })
      return createMockChild(0)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0].command, 'powershell.exe')
  assert.deepEqual(spawns[0].args.slice(5), [
    '-File', spawns[0].args[6],
    '-PairingCode', 'ABCD1234',
    '-ServerUrl', 'https://wemux.ai',
    '-WorkerName', 'win-box',
  ])
})

test('real server /install bootstrap guide is rejected rather than executed as the Mac installer', async () => {
  const bootstrap = buildWorkerInstallBootstrapScript('https://wemux.ai', manifest)
  assert.equal(bootstrap.includes('--pairing-code'), false)
  assert.equal(localWorker.isOfficialWorkerInstallScript(bootstrap, { platform: 'darwin' }), false)

  let spawnCalls = 0
  const result = await localWorker.installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    platform: 'darwin',
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      assert.equal(url, 'https://wemux.ai/install/worker.sh')
      return new Response(bootstrap, { status: 200, headers: { 'content-type': 'text/x-shellscript; charset=utf-8' } })
    },
    spawnImpl: () => {
      spawnCalls += 1
      return createMockChild(0)
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'installer_script_invalid')
  assert.equal(spawnCalls, 0)
})

test('real server worker.sh parses the exact argv contract and stays syntax-valid without installing', () => {
  const realScript = buildWorkerInstallScript('https://wemux.ai', manifest)
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-shell-contract-'))
  try {
    const scriptPath = path.join(tempRoot, 'install-worker.sh')
    writeFileSync(scriptPath, realScript, 'utf8')
    const syntax = spawnSync('/bin/bash', ['-n', scriptPath], { encoding: 'utf8', timeout: 15_000 })
    assert.equal(syntax.status, 0, syntax.stderr)
    assert.equal(localWorker.isOfficialWorkerInstallScript(readFileSync(scriptPath, 'utf8'), { platform: 'darwin' }), true)

    const help = spawnSync('/bin/bash', [scriptPath, '--help'], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, HOME: tempRoot, TMPDIR: tempRoot, NO_COLOR: '1' },
    })
    assert.equal(help.status, 0, help.stderr)
    assert.match(`${help.stdout}\n${help.stderr}`, /install-worker\.sh --pairing-code <CODE>/)
    for (const flag of ['--name <NAME>', '--server-url <URL>', '--install-dir <DIR>']) {
      assert.match(`${help.stdout}\n${help.stderr}`, new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    }
    assert.deepEqual(readdirSync(tempRoot), ['install-worker.sh'])
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('main-bound control plane resolution rejects renderer-selected installer origins', () => {
  const origin = localWorker.resolveDesktopControlPlaneOrigin({
    env: {},
    isPackaged: true,
  })
  assert.equal(origin, 'https://wemux.ai')

  const rejected = localWorker.buildMainBoundInstallRequest({
    rendererArgs: { pairingCode: 'ABCD1234', serverUrl: 'https://evil.example' },
    controlPlaneOrigin: origin,
  })
  assert.deepEqual(rejected, { ok: false, error: 'install_source_main_bound' })

  const accepted = localWorker.buildMainBoundInstallRequest({
    rendererArgs: { pairingCode: 'ABCD1234' },
    controlPlaneOrigin: origin,
  })
  assert.deepEqual(accepted, { ok: true, serverUrl: 'https://wemux.ai', pairingCode: 'ABCD1234' })
})
