import assert from 'node:assert/strict'
import test from 'node:test'
import type { RuntimeEnvironmentUpgradeProgress } from '@shared/types'
import {
  createRuntimeEnvironmentService,
  type RuntimeEnvironmentServiceDeps,
  type StreamingCommandResult,
} from './runtime-environments'

const createHarness = (overrides?: {
  versions?: Record<string, string>
  executables?: Record<string, string | null>
  piVersion?: string | null
  runStreaming?: RuntimeEnvironmentServiceDeps['runStreamingCommand']
  packagedOpencodePath?: string | null
}) => {
  const executables: Record<string, string | null> = {
    opencode: '/fake/bin/opencode',
    codex: '/fake/bin/codex',
    claude: '/fake/bin/claude',
    npm: '/fake/bin/npm',
    ...overrides?.executables,
  }
  const versions: Record<string, string> = {
    '/fake/bin/opencode': '1.17.3',
    '/fake/bin/codex': '0.50.0',
    '/fake/bin/claude': '2.0.1',
    ...overrides?.versions,
  }
  const streamed: Array<{ command: string; args: string[] }> = []
  const outputLines: string[] = []
  let tick = 0

  const defaultRunStreaming: NonNullable<RuntimeEnvironmentServiceDeps['runStreamingCommand']> = async (params) => {
    streamed.push({ command: params.command, args: [...params.args] })
    for (const line of outputLines) {
      params.onOutput?.(line, 'stdout')
    }
    if (params.args.includes('opencode-ai@latest')) {
      versions['/fake/bin/opencode'] = '2.0.0'
    } else if (params.args.includes('@openai/codex@latest')) {
      versions['/fake/bin/codex'] = '0.99.0'
    } else if (params.args.includes('@anthropic-ai/claude-code@latest')) {
      versions['/fake/bin/claude'] = '2.1.0'
    }
    return { ok: true, code: 0, stdout: 'added 1 package', stderr: '' }
  }

  const service = createRuntimeEnvironmentService({
    platform: 'darwin',
    workspaceRoot: '/tmp/worker-workspace',
    resolveExecutable: (command) => executables[command] ?? null,
    resolveOpencodeExecutable: () => executables.opencode ?? overrides?.packagedOpencodePath ?? null,
    resolvePackagedOpencodeExecutable: () => overrides?.packagedOpencodePath ?? null,
    runCommand: (command, args) => {
      if (args[0] === '--version') {
        const version = versions[command]
        return version
          ? { ok: true, stdout: `${version}\n`, stderr: '' }
          : { ok: false, stdout: '', stderr: 'not found' }
      }
      return { ok: false, stdout: '', stderr: 'unsupported command' }
    },
    runStreamingCommand: overrides?.runStreaming ?? defaultRunStreaming,
    readPiVersion: () => {
      if (overrides?.piVersion === null) return undefined
      return overrides?.piVersion ?? '0.70.6'
    },
    now: () => `2026-12-28T00:00:0${++tick}.000Z`,
    upgradeTimeoutMs: 5_000,
  })

  return {
    service,
    streamed,
    outputLines,
    versions,
    executables,
  }
}

test('runtime environment probe reports actual versions, availability, and honest upgrade support', () => {
  const { service } = createHarness()
  const snapshot = service.probe()
  const byId = Object.fromEntries(snapshot.environments.map((env) => [env.id, env]))

  assert.equal(byId.opencode.available, true)
  assert.equal(byId.opencode.version, '1.17.3')
  assert.equal(byId.opencode.upgradeSupported, true)
  assert.equal(byId.opencode.upgradeAction, 'upgrade')
  assert.equal(byId.codex.version, '0.50.0')
  assert.equal(byId.codex.upgradeSupported, true)
  assert.equal(byId['claude-code'].version, '2.0.1')
  assert.equal(byId['claude-code'].upgradeSupported, true)
  assert.equal(byId.pi.available, true)
  assert.equal(byId.pi.version, '0.70.6')
  assert.equal(byId.pi.upgradeSupported, false)
  assert.equal(byId.pi.upgradeUnsupportedCode, 'bundled_runtime')
})

test('runtime environment probe marks packaged OpenCode as not independently upgradable', () => {
  const { service } = createHarness({
    executables: { opencode: null },
    versions: { '/fake/packaged/opencode': '1.17.3' },
    packagedOpencodePath: '/fake/packaged/opencode',
  })
  const snapshot = service.probe()
  const opencode = snapshot.environments.find((env) => env.id === 'opencode')
  assert.equal(opencode?.available, true)
  assert.equal(opencode?.version, '1.17.3')
  assert.equal(opencode?.upgradeSupported, false)
  assert.equal(opencode?.upgradeUnsupportedCode, 'packaged_opencode')
})

test('runtime environment probe reports missing tools and missing npm honestly', () => {
  const { service } = createHarness({
    executables: { opencode: null, codex: null, claude: null, npm: null },
    piVersion: null,
  })
  const snapshot = service.probe()
  for (const env of snapshot.environments) {
    assert.equal(env.available, false)
    assert.equal(env.upgradeSupported, false)
    assert.ok(env.availability === 'missing' || env.availability === 'error')
  }
  assert.equal(snapshot.environments.find((env) => env.id === 'codex')?.upgradeUnsupportedCode, 'npm_unavailable')
})

test('runtime environment upgrade rejects pi and arbitrary actions without running a command', async () => {
  const { service, streamed } = createHarness()
  const piResult = await service.upgrade({ environmentId: 'pi' })
  assert.equal(piResult.ok, false)
  assert.equal(piResult.code, 'unsupported')
  assert.match(piResult.error ?? '', /Pi/)

  const unknownResult = await service.upgrade({ environmentId: 'shell' as never })
  assert.equal(unknownResult.ok, false)
  assert.equal(unknownResult.code, 'invalid_environment')
  assert.equal(streamed.length, 0)
})

test('runtime environment upgrade streams real progress and returns the refreshed version', async () => {
  const { service, streamed, outputLines } = createHarness()
  outputLines.push('added 1 package in 2s')
  const progress: RuntimeEnvironmentUpgradeProgress[] = []

  const result = await service.upgrade({
    environmentId: 'codex',
    onProgress: (event) => progress.push(event),
  })

  assert.equal(result.ok, true)
  assert.equal(result.previousVersion, '0.50.0')
  assert.equal(result.version, '0.99.0')
  assert.equal(result.environment?.version, '0.99.0')
  assert.deepEqual(streamed, [{
    command: '/fake/bin/npm',
    args: ['install', '-g', '@openai/codex@latest'],
  }])
  assert.deepEqual(progress.map((event) => event.phase), ['preparing', 'installing', 'installing', 'verifying', 'succeeded'])
  assert.ok(progress.some((event) => event.message.includes('added 1 package in 2s')))
  assert.equal(progress.at(-1)?.percent, 100)
  assert.equal(progress.at(-1)?.message, '已升级到 Codex v0.99.0')
})

test('runtime environment upgrade rejects duplicate concurrent clicks and allows retry after failure', async () => {
  const pending: { release?: (result: StreamingCommandResult) => void } = {}
  let upgradeCallCount = 0
  const { service, streamed, versions } = createHarness({
    runStreaming: (params) => {
      streamed.push({ command: params.command, args: [...params.args] })
      upgradeCallCount += 1
      if (upgradeCallCount === 1) {
        return new Promise<StreamingCommandResult>((resolve) => {
          pending.release = resolve
        })
      }
      if (upgradeCallCount === 2) {
        return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: 'npm ERR! permission denied' })
      }
      versions['/fake/bin/codex'] = '0.99.0'
      return Promise.resolve({ ok: true, code: 0, stdout: 'done', stderr: '' })
    },
  })

  const first = service.upgrade({ environmentId: 'opencode' })
  const duplicate = await service.upgrade({ environmentId: 'opencode' })
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.code, 'busy')
  assert.equal(duplicate.progress.length, 0)
  assert.equal(streamed.length, 1)

  versions['/fake/bin/opencode'] = '2.0.0'
  pending.release?.({ ok: true, code: 0, stdout: 'done', stderr: '' })
  const firstResult = await first
  assert.equal(firstResult.ok, true)
  assert.equal(firstResult.version, '2.0.0')

  // After completion the environment is no longer locked; a failure can be retried.
  const failed = await service.upgrade({ environmentId: 'codex' })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'command_failed')
  assert.match(failed.error ?? '', /permission denied/)

  const retry = await service.upgrade({ environmentId: 'codex' })
  assert.equal(retry.ok, true)
  assert.equal(retry.version, '0.99.0')
})

test('runtime environment upgrade reports verification failure when the tool is still unavailable', async () => {
  const { service, executables } = createHarness({
    executables: { codex: null },
    runStreaming: async () => ({ ok: true, code: 0, stdout: 'installed', stderr: '' }),
  })
  const result = await service.upgrade({ environmentId: 'codex' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'verify_failed')
  assert.match(result.error ?? '', /未能验证/)
  assert.equal(executables.codex, null)
})
