import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildHostNativeWorkerEnv,
  resolveDesktopHostNativeBinary,
  buildWorkerCliCandidates,
  buildWorkerConfigCandidates,
  buildWorkerConsolePortCandidates,
  buildEnvironmentWorkerPortCandidates,
  buildWorkerPortProbeCandidates,
  ensureLocalWorker,
  inspectLocalWorkerInstallation,
  installLocalWorker,
  isValidPairingCode,
  pairLocalWorkerWithCode,
  planLocalWorkerEnsure,
  probeWorker,
  probeWorkerPort,
  readWorkerPairingState,
  resolveDesktopWorkerEnvironment,
  resolveDevWorkerLauncher,
  resolveManagedServiceInstall,
  startLocalWorkerService,
  validateWorkerInstallServerUrl,
  stopLocalWorkerService,
} from './local-worker.mjs'

test('buildWorkerConfigCandidates honors an explicit worker home', () => {
  const root = path.parse(process.cwd()).root
  const explicitHome = path.join(root, 'custom', 'worker-home')
  const homedir = path.join(root, 'Users', 'demo')
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome, homedir }),
    [path.join(explicitHome, 'node', 'config.json')],
  )
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome: '~/worker-home', homedir }),
    [path.join(homedir, 'worker-home', 'node', 'config.json')],
  )
})

test('readWorkerPairingState keeps scanning past an unpaired profile', () => {
  const files = new Map([
    ['C:\\home\\.wemux\\node\\config.json', JSON.stringify({ executorId: 'exec-1' })],
    ['C:\\home\\.wemux-dev\\node\\config.json', JSON.stringify({ executorId: 'exec-2', executorToken: 'token-2' })],
  ])
  const pairing = readWorkerPairingState({
    configPaths: [...files.keys()],
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(pairing.paired, true)
  assert.equal(pairing.executorId, 'exec-2')
  assert.equal(pairing.configPath, 'C:\\home\\.wemux-dev\\node\\config.json')
})

test('resolveDesktopWorkerEnvironment prefers explicit profile then packaging', () => {
  assert.equal(resolveDesktopWorkerEnvironment({ explicitEnvironment: 'preview', isPackaged: true }), 'preview')
  assert.equal(resolveDesktopWorkerEnvironment({ isPackaged: true }), 'production')
  assert.equal(resolveDesktopWorkerEnvironment({ isPackaged: false }), 'development')
  assert.equal(resolveDesktopWorkerEnvironment({ isPackaged: true, nodeEnv: 'development' }), 'production')
})

test('port candidates start with every environment base before fallback ranges', () => {
  const candidates = buildWorkerPortProbeCandidates({ environment: 'production' })
  assert.deepEqual(candidates.slice(0, 3), [
    { environment: 'production', port: 48100 },
    { environment: 'development', port: 48121 },
    { environment: 'preview', port: 48123 },
  ])
  assert.equal(new Set(candidates.map((candidate) => candidate.port)).size, candidates.length)
  assert.ok(candidates.some((candidate) => candidate.environment === 'development' && candidate.port === 48143))

  const developmentFirst = buildWorkerPortProbeCandidates({ environment: 'development' })
  assert.deepEqual(developmentFirst[0], { environment: 'development', port: 48121 })
})

test('buildWorkerConsolePortCandidates mirrors the shared fallback ranges', () => {
  assert.deepEqual(buildWorkerConsolePortCandidates({ environment: 'production', rangeSize: 3 }), [48100, 48101, 48102])
  assert.deepEqual(buildWorkerConsolePortCandidates({ environment: 'preview', rangeSize: 2 }), [48123, 48124])
  assert.deepEqual(buildWorkerConsolePortCandidates({ environment: 'development', rangeSize: 3 }), [48121, 48143, 48144])
})

test('probeWorker returns the real port and environment that answered', async () => {
  const candidates = buildWorkerPortProbeCandidates({ environment: 'production' })
  const probedPorts = []
  const result = await probeWorker({
    candidates,
    probePort: async ({ port }) => {
      probedPorts.push(port)
      return port === 48123
    },
  })

  assert.equal(result.running, true)
  assert.equal(result.port, 48123)
  assert.equal(result.environment, 'preview')
  assert.deepEqual(probedPorts, [48100, 48121, 48123])
})

test('probeWorker reports offline with the first candidate when nothing answers', async () => {
  const result = await probeWorker({
    candidates: [{ environment: 'production', port: 48100 }],
    probePort: async () => false,
  })
  assert.deepEqual(
    { running: result.running, port: result.port, environment: result.environment },
    { running: false, port: 48100, environment: 'production' },
  )
})

test('probeWorker reaches a real listening TCP port', async () => {
  const server = net.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  try {
    const result = await probeWorker({
      candidates: [{ environment: 'production', port }],
      timeoutMs: 1000,
    })
    assert.equal(result.running, true)
    assert.equal(result.port, port)
    assert.equal(result.environment, 'production')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('probeWorkerPort rejects invalid ports and maps socket events to online/offline', async () => {
  assert.equal(await probeWorkerPort({ port: 0 }), false)

  const makeSocket = () => {
    const socket = new EventEmitter()
    socket.setTimeout = () => {}
    socket.destroy = () => {}
    return socket
  }

  const online = makeSocket()
  const onlineResult = probeWorkerPort({
    port: 48100,
    createConnection: () => {
      queueMicrotask(() => online.emit('connect'))
      return online
    },
  })
  assert.equal(await onlineResult, true)

  const offline = makeSocket()
  const offlineResult = probeWorkerPort({
    port: 48100,
    createConnection: () => {
      queueMicrotask(() => offline.emit('error', new Error('ECONNREFUSED')))
      return offline
    },
  })
  assert.equal(await offlineResult, false)
})

test('ensure planner never starts a running worker and reports stable offline reasons', () => {
  assert.deepEqual(
    planLocalWorkerEnsure({ running: true, paired: true, cliAvailable: true, serviceInstalled: true }),
    { action: 'none', reason: 'already_running' },
  )
  assert.deepEqual(
    planLocalWorkerEnsure({ running: false, paired: false, cliAvailable: false, serviceInstalled: false }),
    { action: 'none', reason: 'not_installed' },
  )
  assert.deepEqual(
    planLocalWorkerEnsure({ running: false, paired: false, cliAvailable: true, serviceInstalled: false }),
    { action: 'start', reason: 'pairing_required' },
  )
  assert.deepEqual(
    planLocalWorkerEnsure({ running: false, paired: false, cliAvailable: false, serviceInstalled: true }),
    { action: 'start', reason: 'pairing_required' },
  )
  assert.deepEqual(
    planLocalWorkerEnsure({ running: false, paired: true, cliAvailable: false, serviceInstalled: true }),
    { action: 'start', reason: null },
  )
})

const onlineProbe = { running: true, host: '127.0.0.1', port: 48100, environment: 'production' }
const offlineProbe = { running: false, host: '127.0.0.1', port: 48100, environment: 'production' }
const installedAndPaired = {
  cliPath: 'C:\\Users\\demo\\AppData\\Roaming\\npm\\wemux.cmd',
  serviceInstalls: [],
  paired: true,
  pairedConfigPath: 'C:\\Users\\demo\\.wemux\\node\\config.json',
  executorId: 'exec-1',
}

test('ensureLocalWorker does not restart an already-running worker', async () => {
  let startCalls = 0
  const status = await ensureLocalWorker({
    probe: async () => onlineProbe,
    installationLoader: () => installedAndPaired,
    start: async () => {
      startCalls += 1
      return { started: true, method: 'supervisor' }
    },
    attempts: 2,
    intervalMs: 0,
    sleepImpl: async () => {},
  })

  assert.equal(status.reason, 'already_running')
  assert.equal(status.running, true)
  assert.equal(status.port, 48100)
  assert.equal(startCalls, 0)
})

test('ensureLocalWorker treats a preview-only install as not_installed for production', async () => {
  let startCalls = 0
  const status = await ensureLocalWorker({
    environment: 'production',
    probe: async () => offlineProbe,
    installationLoader: () => inspectLocalWorkerInstallation({
      platform: 'darwin',
      env: {},
      homedir: '/Users/demo',
      environment: 'production',
      exists: (filePath) => filePath.includes('preview'),
      readText: () => '{}',
      allowDevWorker: false,
    }),
    start: async () => {
      startCalls += 1
      return { started: true, method: 'supervisor' }
    },
    attempts: 2,
    intervalMs: 0,
    sleepImpl: async () => {},
  })
  assert.equal(status.reason, 'not_installed')
  assert.equal(startCalls, 0)
})

test('ensureLocalWorker reports not_installed without calling start', async () => {
  let startCalls = 0
  const status = await ensureLocalWorker({
    probe: async () => offlineProbe,
    installationLoader: () => ({ cliPath: null, serviceInstalls: [], paired: false }),
    start: async () => {
      startCalls += 1
      return { started: true, method: 'supervisor' }
    },
    attempts: 2,
    intervalMs: 0,
    sleepImpl: async () => {},
  })

  assert.equal(status.reason, 'not_installed')
  assert.equal(status.running, false)
  assert.equal(startCalls, 0)
})

test('ensureLocalWorker starts an installed unpaired worker so the desktop shell can pair it', async () => {
  let startCalls = 0
  let probeCalls = 0
  const status = await ensureLocalWorker({
    probe: async () => {
      probeCalls += 1
      return probeCalls >= 2 ? onlineProbe : offlineProbe
    },
    installationLoader: () => ({ ...installedAndPaired, paired: false, executorId: null }),
    start: async () => {
      startCalls += 1
      return { started: true, method: 'supervisor' }
    },
    attempts: 2,
    intervalMs: 0,
    sleepImpl: async () => {},
  })

  assert.equal(status.reason, 'started')
  assert.equal(status.running, true)
  assert.equal(status.paired, false)
  assert.equal(startCalls, 1)
})

test('ensureLocalWorker starts once and waits for the worker to answer', async () => {
  let probeCalls = 0
  let startCalls = 0
  const status = await ensureLocalWorker({
    probe: async () => {
      probeCalls += 1
      return probeCalls >= 3 ? onlineProbe : offlineProbe
    },
    installationLoader: () => installedAndPaired,
    start: async () => {
      startCalls += 1
      return { started: true, method: 'scheduled_task' }
    },
    attempts: 5,
    intervalMs: 0,
    sleepImpl: async () => {},
  })

  assert.equal(status.reason, 'started')
  assert.equal(status.startedBy, 'scheduled_task')
  assert.equal(startCalls, 1)
  assert.equal(probeCalls, 3)
})

test('ensureLocalWorker reports start_failed when the launch fails or times out', async () => {
  const failed = await ensureLocalWorker({
    probe: async () => offlineProbe,
    installationLoader: () => installedAndPaired,
    start: async () => ({ started: false, error: 'boom' }),
    attempts: 1,
    intervalMs: 0,
    sleepImpl: async () => {},
  })
  assert.equal(failed.reason, 'start_failed')
  assert.equal(failed.error, 'boom')

  const timedOut = await ensureLocalWorker({
    probe: async () => offlineProbe,
    installationLoader: () => installedAndPaired,
    start: async () => ({ started: true, method: 'supervisor' }),
    attempts: 2,
    intervalMs: 0,
    sleepImpl: async () => {},
  })
  assert.equal(timedOut.reason, 'start_failed')
  assert.equal(timedOut.startedBy, 'supervisor')
  assert.match(timedOut.error, /did not become reachable/)
})

test('inspectLocalWorkerInstallation detects CLI, service config, and pairing', () => {
  const envPath = 'C:\\Users\\demo\\AppData\\Local\\Wemux\\services\\vibemux-worker\\service-env.json'
  const configPath = 'C:\\Users\\demo\\.wemux\\node\\config.json'
  const files = new Map([
    ['C:\\tools\\wemux.cmd', ''],
    [envPath, JSON.stringify({ workerPath: 'C:\\node\\node.exe', args: ['C:\\worker\\cli.mjs', 'daemon'], env: {} })],
    [configPath, JSON.stringify({ executorId: 'exec-1', executorToken: 'token-1' })],
  ])

  const installation = inspectLocalWorkerInstallation({
    platform: 'win32',
    cliCandidates: ['C:\\tools\\wemux.cmd'],
    serviceCandidates: [{ serviceName: 'vibemux-worker', envPath, scheduledTaskName: '\\Wemux\\vibemux-worker' }],
    configPaths: [configPath],
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })

  assert.equal(installation.cliPath, 'C:\\tools\\wemux.cmd')
  assert.equal(installation.serviceInstalls.length, 1)
  assert.equal(installation.serviceInstalls[0].workerPath, 'C:\\node\\node.exe')
  assert.equal(installation.paired, true)
  assert.equal(installation.executorId, 'exec-1')
})

const createExitChild = (code = 0) => {
  const child = new EventEmitter()
  child.unref = () => {}
  queueMicrotask(() => child.emit('exit', code))
  return child
}

test('startLocalWorkerService prefers an installed Windows scheduled task', async () => {
  const commands = []
  const result = await startLocalWorkerService({
    platform: 'win32',
    installation: {
      cliPath: 'C:\\tools\\wemux.cmd',
      serviceInstalls: [{
        serviceName: 'vibemux-worker',
        envPath: 'C:\\service-env.json',
        scheduledTaskName: '\\Wemux\\vibemux-worker',
        workerPath: '',
        args: [],
        env: {},
      }],
      paired: true,
    },
    spawnImpl: (command, args) => {
      commands.push([command, ...args])
      return createExitChild(0)
    },
  })

  assert.deepEqual(result, { started: true, method: 'scheduled_task', serviceName: 'vibemux-worker' })
  assert.deepEqual(commands, [
    ['schtasks.exe', '/query', '/tn', '\\Wemux\\vibemux-worker'],
    ['schtasks.exe', '/run', '/tn', '\\Wemux\\vibemux-worker'],
  ])
})

const createDetachedChild = () => {
  const child = new EventEmitter()
  child.unref = () => {}
  return child
}

const createWindowsServiceInstall = (serviceName, env = {}) => ({
  serviceName,
  envPath: `C:\\missing\\${serviceName}\\service-env.json`,
  scheduledTaskName: `\\Wemux\\${serviceName}`,
  workerPath: '',
  args: [],
  env,
})

test('startLocalWorkerService copies service-env.json to the vibemux CLI service root before spawning supervisor', async () => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), 'wemux-desktop-service-env-'))
  try {
    const serviceName = 'vibemux-worker-preview'
    const sourceEnvPath = path.join(tempHome, 'AppData', 'Local', 'Wemux', 'services', serviceName, 'service-env.json')
    const expectedEnvPath = path.join(tempHome, 'AppData', 'Local', 'Vibemux', 'services', serviceName, 'service-env.json')
    const workerPath = path.join(tempHome, 'node.exe')
    const cliPath = path.join(tempHome, 'node_modules', 'vibemux-worker-preview', 'bin', 'cli.mjs')
    mkdirSync(path.dirname(sourceEnvPath), { recursive: true })
    mkdirSync(path.dirname(cliPath), { recursive: true })
    writeFileSync(workerPath, '')
    writeFileSync(cliPath, '')
    const serviceEnv = JSON.stringify({
      workerPath,
      args: [cliPath],
      env: { WEMUX_WORKER_HOME: path.join(tempHome, '.wemux-preview') },
    })
    writeFileSync(sourceEnvPath, serviceEnv)
    assert.equal(existsSync(expectedEnvPath), false)

    const commands = []
    const result = await startLocalWorkerService({
      platform: 'win32',
      homedir: tempHome,
      env: {},
      installation: {
        cliPath: null,
        paired: true,
        serviceInstalls: [{
          serviceName,
          envPath: sourceEnvPath,
          workerPath,
          args: [cliPath],
          env: {},
        }],
      },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createDetachedChild()
      },
    })

    assert.deepEqual(result, { started: true, method: 'supervisor', serviceName })
    assert.equal(readFileSync(expectedEnvPath, 'utf8'), serviceEnv)
    assert.deepEqual(commands, [[workerPath, cliPath, 'service', 'supervisor', '--name', serviceName]])
  } finally {
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('startLocalWorkerService copies service-env.json to the wemux CLI service root for non-vibemux names', async () => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), 'wemux-desktop-service-env-'))
  try {
    const serviceName = 'wemux-worker'
    const sourceEnvPath = path.join(tempHome, 'AppData', 'Local', 'Vibemux', 'services', serviceName, 'service-env.json')
    const expectedEnvPath = path.join(tempHome, 'AppData', 'Local', 'Wemux', 'services', serviceName, 'service-env.json')
    const workerPath = path.join(tempHome, 'node.exe')
    const cliPath = path.join(tempHome, 'node_modules', 'wemux-worker', 'bin', 'cli.mjs')
    mkdirSync(path.dirname(sourceEnvPath), { recursive: true })
    mkdirSync(path.dirname(cliPath), { recursive: true })
    writeFileSync(workerPath, '')
    writeFileSync(cliPath, '')
    const serviceEnv = JSON.stringify({ workerPath, args: [cliPath], env: {} })
    writeFileSync(sourceEnvPath, serviceEnv)

    const result = await startLocalWorkerService({
      platform: 'win32',
      homedir: tempHome,
      env: {},
      installation: {
        cliPath: null,
        paired: true,
        serviceInstalls: [{
          serviceName,
          envPath: sourceEnvPath,
          workerPath,
          args: [cliPath],
          env: {},
        }],
      },
      spawnImpl: () => createDetachedChild(),
    })

    assert.deepEqual(result, { started: true, method: 'supervisor', serviceName })
    assert.equal(readFileSync(expectedEnvPath, 'utf8'), serviceEnv)
  } finally {
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('startLocalWorkerService prioritizes a service install matching the environment', async () => {
  const runWithEnvironment = async (environment, serviceInstalls) => {
    const commands = []
    const result = await startLocalWorkerService({
      platform: 'win32',
      environment,
      env: {},
      installation: { cliPath: null, paired: true, serviceInstalls },
      spawnImpl: (command, args) => {
        commands.push([command, ...args])
        return createExitChild(0)
      },
    })
    return { result, commands }
  }

  const preview = await runWithEnvironment('preview', [
    createWindowsServiceInstall('vibemux-worker'),
    createWindowsServiceInstall('vibemux-worker-preview'),
  ])
  assert.deepEqual(preview.result, { started: true, method: 'scheduled_task', serviceName: 'vibemux-worker-preview' })
  assert.deepEqual(preview.commands[0], ['schtasks.exe', '/query', '/tn', '\\Wemux\\vibemux-worker-preview'])

  const previewByProfile = await runWithEnvironment('preview', [
    createWindowsServiceInstall('vibemux-worker', { profile: 'preview' }),
    createWindowsServiceInstall('wemux-worker'),
  ])
  assert.deepEqual(previewByProfile.result, {
    started: true,
    method: 'scheduled_task',
    serviceName: 'vibemux-worker',
  })

  const development = await runWithEnvironment('development', [
    createWindowsServiceInstall('vibemux-worker-preview'),
    createWindowsServiceInstall('wemux-worker-dev'),
  ])
  assert.deepEqual(development.result, { started: true, method: 'scheduled_task', serviceName: 'wemux-worker-dev' })

  const production = await runWithEnvironment('production', [
    createWindowsServiceInstall('wemux-worker-dev'),
    createWindowsServiceInstall('vibemux-worker-preview'),
    createWindowsServiceInstall('vibemux-worker'),
  ])
  assert.deepEqual(production.result, { started: true, method: 'scheduled_task', serviceName: 'vibemux-worker' })

  const fallback = await runWithEnvironment('preview', [
    createWindowsServiceInstall('vibemux-worker'),
    createWindowsServiceInstall('wemux-worker'),
  ])
  assert.equal(fallback.result.started, false)
  assert.deepEqual(fallback.commands, [])
})

test('host native sidecar path resolves in packaged resources and dev builds', () => {
  // The platform argument selects the sidecar. The test host still resolves its paths.
  const packaged = path.normalize('/Applications/Wemux.app/Contents/Resources/host-native/wemux-host-darwin')
  const development = path.resolve('/repo/apps/worker/native/host-darwin/build/arm64/wemux-host-darwin')
  assert.equal(
    resolveDesktopHostNativeBinary({
      platform: 'darwin',
      isPackaged: true,
      resourcesPath: '/Applications/Wemux.app/Contents/Resources',
      exists: (filePath) => filePath === packaged,
    }),
    packaged,
  )
  assert.equal(
    resolveDesktopHostNativeBinary({
      platform: 'darwin',
      arch: 'arm64',
      isPackaged: false,
      desktopRoot: '/repo/apps/desktop',
      exists: (filePath) => filePath === development,
    }),
    development,
  )
  assert.equal(
    resolveDesktopHostNativeBinary({
      platform: 'darwin',
      arch: 'x64',
      isPackaged: false,
      desktopRoot: '/repo/apps/desktop',
      exists: (filePath) => filePath === path.resolve('/repo/apps/worker/native/host-darwin/build/x64/wemux-host-darwin'),
    }),
    path.resolve('/repo/apps/worker/native/host-darwin/build/x64/wemux-host-darwin'),
  )
  assert.equal(
    resolveDesktopHostNativeBinary({
      platform: 'darwin',
      isPackaged: true,
      resourcesPath: '/resources',
      desktopRoot: '/repo/apps/desktop',
      exists: () => false,
    }),
    null,
  )
  assert.equal(resolveDesktopHostNativeBinary({ platform: 'win32', exists: () => true }), null)
  assert.deepEqual(
    buildHostNativeWorkerEnv({
      platform: 'darwin',
      isPackaged: true,
      resourcesPath: '/resources',
      exists: (filePath) => filePath.endsWith(path.normalize('host-native/wemux-host-darwin')),
    }),
    { WEMUX_HOST_NATIVE_BINARY: path.normalize('/resources/host-native/wemux-host-darwin') },
  )
})

test('ensureLocalWorker passes the host sidecar environment to the worker launcher', async () => {
  let seenEnv = null
  let probeCalls = 0
  const status = await ensureLocalWorker({
    probe: async () => {
      probeCalls += 1
      return probeCalls >= 2 ? onlineProbe : offlineProbe
    },
    installationLoader: () => installedAndPaired,
    start: async (options) => {
      seenEnv = options.env
      return { started: true, method: 'cli' }
    },
    workerEnv: { WEMUX_HOST_NATIVE_BINARY: '/resources/host-native/wemux-host-darwin' },
    attempts: 3,
    intervalMs: 0,
    sleepImpl: async () => {},
  })
  assert.equal(status.reason, 'started')
  assert.equal(seenEnv?.WEMUX_HOST_NATIVE_BINARY, '/resources/host-native/wemux-host-darwin')
})


test('buildEnvironmentWorkerPortCandidates keeps the desktop probe inside its own environment', () => {
  const development = buildEnvironmentWorkerPortCandidates({ environment: 'development' })
  assert.deepEqual(development[0], { environment: 'development', port: 48121 })
  assert.ok(development.every((candidate) => candidate.environment === 'development'))
  assert.ok(!development.some((candidate) => candidate.port === 48123))

  const preview = buildEnvironmentWorkerPortCandidates({ environment: 'preview' })
  assert.deepEqual(preview[0], { environment: 'preview', port: 48123 })

  const production = buildEnvironmentWorkerPortCandidates({ environment: 'production' })
  assert.deepEqual(production[0], { environment: 'production', port: 48100 })
})

test('resolveDevWorkerLauncher points at the repo worker entry without hardcoding machine names', () => {
  const files = new Set([
    '/repo/package.json',
    '/repo/node_modules/tsx/dist/cli.mjs',
    '/repo/apps/worker/src/index.ts',
  ])
  const launcher = resolveDevWorkerLauncher({
    repoRoot: '/repo',
    env: { WEMUX_DEV_NODE_PATH: '/opt/node/bin/node' },
    exists: (filePath) => files.has(filePath),
    platform: 'darwin',
  })
  assert.equal(launcher.command, '/opt/node/bin/node')
  assert.deepEqual(launcher.args, [
    '/repo/node_modules/tsx/dist/cli.mjs',
    '/repo/apps/worker/src/index.ts',
    'daemon',
  ])
  assert.equal(launcher.cwd, '/repo')
  assert.equal(launcher.env.NODE_ENV, 'development')
  assert.equal(launcher.env.WEMUX_WORKER_PORT_PROFILE, 'development')
  assert.equal(launcher.env.WEMUX_WORKER_PORT, '48121')
  assert.equal(launcher.env.WEMUX_CLOUD_URL, 'http://127.0.0.1:8989')
})

test('startLocalWorkerService launches the repo dev worker', async () => {
  const commandCalls = []
  const result = await startLocalWorkerService({
    platform: 'darwin',
    installation: {
      cliPath: null,
      serviceInstalls: [],
      paired: false,
      devWorker: {
        command: '/opt/node/bin/node',
        args: ['/repo/node_modules/tsx/dist/cli.mjs', '/repo/apps/worker/src/index.ts', 'daemon'],
        cwd: '/repo',
        env: { NODE_ENV: 'development', WEMUX_WORKER_PORT_PROFILE: 'development' },
      },
    },
    spawnImpl: (command, args, options) => {
      commandCalls.push([command, ...args, options.cwd])
      return createDetachedChild()
    },
  })
  assert.deepEqual(result, { started: true, method: 'dev' })
  assert.equal(commandCalls.length, 1)
  assert.equal(commandCalls[0][0], '/opt/node/bin/node')
})

test('pairLocalWorkerWithCode posts the pairing code to the loopback worker API', async () => {
  const calls = []
  const result = await pairLocalWorkerWithCode({
    port: 48121,
    pairingCode: 'ABC12345',
    name: 'test-machine',
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ config: { executorId: 'exec-local' } }), { status: 200 })
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.executorId, 'exec-local')
  assert.equal(calls[0].url, 'http://127.0.0.1:48121/api/pair')
  assert.equal(calls[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[0].init.body), { pairingCode: 'ABC12345', name: 'test-machine' })
})

test('pairLocalWorkerWithCode surfaces worker pairing errors', async () => {
  const result = await pairLocalWorkerWithCode({
    port: 48121,
    pairingCode: 'EXPIRED',
    fetchImpl: async () => new Response(JSON.stringify({ message: '配对码已过期。' }), { status: 400 }),
  })
  assert.deepEqual(result, { ok: false, statusCode: 400, error: '配对码已过期。' })
  assert.equal((await pairLocalWorkerWithCode({ port: 0, pairingCode: 'X' })).ok, false)
  assert.equal((await pairLocalWorkerWithCode({ port: 48121, pairingCode: '' })).ok, false)
})

test('resolveManagedServiceInstall matches only the current environment (and explicit worker home) for stop ownership', () => {
  const installs = [
    createWindowsServiceInstall('vibemux-worker', { profile: 'production' }),
    createWindowsServiceInstall('vibemux-worker-preview', { profile: 'preview' }),
    createWindowsServiceInstall('wemux-worker-dev', { profile: 'development', WEMUX_WORKER_HOME: 'C:\\worker\\dev' }),
  ]
  assert.equal(resolveManagedServiceInstall({
    installation: { serviceInstalls: installs },
    environment: 'production',
  }).serviceName, 'vibemux-worker')
  assert.equal(resolveManagedServiceInstall({
    installation: { serviceInstalls: installs },
    environment: 'preview',
  }).serviceName, 'vibemux-worker-preview')
  assert.equal(resolveManagedServiceInstall({
    installation: { serviceInstalls: installs },
    environment: 'development',
    env: { WEMUX_WORKER_HOME: 'C:\\worker\\dev' },
  }).serviceName, 'wemux-worker-dev')
  assert.equal(resolveManagedServiceInstall({
    installation: { serviceInstalls: installs },
    environment: 'development',
    env: { WEMUX_WORKER_HOME: 'C:\\worker\\other' },
  }), null)
  assert.equal(resolveManagedServiceInstall({
    installation: { serviceInstalls: [installs[0]] },
    environment: 'preview',
  }), null)
})

test('stopLocalWorkerService runs the app-managed CLI service stop with the exact service name and never bare taskkill', async () => {
  const commands = []
  const result = await stopLocalWorkerService({
    platform: 'win32',
    env: {},
    installation: { cliPath: 'C:\\tools\\wemux.cmd', serviceInstalls: [] },
    install: createWindowsServiceInstall('vibemux-worker-preview', { profile: 'preview' }),
    spawnImpl: (command, args) => {
      commands.push([command, ...args])
      return createExitChild(0)
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.serviceName, 'vibemux-worker-preview')
  assert.deepEqual(commands, [[
    'cmd.exe',
    '/d',
    '/s',
    '/c',
    'C:\\tools\\wemux.cmd',
    'worker',
    'service',
    'stop',
    '--name',
    'vibemux-worker-preview',
  ]])

  const launchctlCommands = []
  const viaPlist = await stopLocalWorkerService({
    platform: 'darwin',
    env: {},
    installation: { cliPath: null, serviceInstalls: [] },
    install: {
      serviceName: 'wemux-worker-preview',
      envPath: '/Users/demo/Library/LaunchAgents/com.wemux.wemux-worker-preview.plist',
      format: 'plist',
      label: 'com.wemux.wemux-worker-preview',
      workerPath: '/Applications/node',
      args: ['/install/lib/cli.mjs', 'worker', 'daemon'],
      env: { WEMUX_WORKER_PORT_PROFILE: 'preview' },
    },
    spawnImpl: (command, args) => {
      launchctlCommands.push([command, ...args])
      return createExitChild(0)
    },
  })
  assert.equal(viaPlist.ok, true)
  assert.equal(launchctlCommands.length, 1)
  assert.equal(launchctlCommands[0][0], 'launchctl')
  assert.equal(launchctlCommands[0][1], 'bootout')
  assert.match(launchctlCommands[0][2], /^gui\/\d+\/com\.wemux\.wemux-worker-preview$/)
})

test('stopLocalWorkerService surfaces a failing stop command instead of claiming success', async () => {
  const result = await stopLocalWorkerService({
    platform: 'win32',
    env: {},
    installation: { cliPath: 'C:\\tools\\wemux.cmd', serviceInstalls: [] },
    install: createWindowsServiceInstall('vibemux-worker'),
    spawnImpl: () => createExitChild(1),
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 1)
})

test('inspectLocalWorkerInstallation ignores a preview worker when the desktop channel is production', () => {
  const homedir = '/Users/demo'
  const previewPlist = path.join(homedir, 'Library', 'LaunchAgents', 'com.wemux.wemux-worker-preview.plist')
  const previewCli = path.join(homedir, '.local', 'bin', 'wemux-worker-preview')
  const previewConfig = path.join(homedir, '.wemux-preview', 'node', 'config.json')
  const files = new Map([
    [previewPlist, '<plist><dict><key>WEMUX_WORKER_PORT_PROFILE</key><string>preview</string><key>WEMUX_WORKER_HOME</key><string>/Users/demo/.wemux-preview</string></dict></plist>'],
    [previewCli, ''],
    [previewConfig, JSON.stringify({ executorId: 'preview-exec', executorToken: 'preview-token' })],
  ])
  const installation = inspectLocalWorkerInstallation({
    platform: 'darwin',
    env: {},
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
    allowDevWorker: false,
  })
  assert.equal(installation.cliPath, null)
  assert.equal(installation.serviceInstalls.length, 0)
  assert.equal(installation.paired, false)
  assert.equal(installation.executorId, null)
})

test('inspectLocalWorkerInstallation discovers macOS launchd worker plists as service installs', () => {
  const homedir = '/Users/demo'
  const plistPath = path.join(homedir, 'Library', 'LaunchAgents', 'com.wemux.wemux-worker-preview.plist')
  const files = new Map([[
    plistPath,
    '<plist><dict><key>WEMUX_WORKER_PORT_PROFILE</key><string>preview</string><key>WEMUX_WORKER_HOME</key><string>/Users/demo/.wemux-preview</string></dict></plist>',
  ]])
  const installation = inspectLocalWorkerInstallation({
    platform: 'darwin',
    env: {},
    homedir,
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
    cliCandidates: [],
    configPaths: ['/missing/config.json'],
    allowDevWorker: false,
  })
  assert.equal(installation.serviceInstalls.length, 1)
  assert.equal(installation.serviceInstalls[0].serviceName, 'wemux-worker-preview')
  assert.equal(installation.serviceInstalls[0].env.WEMUX_WORKER_HOME, '/Users/demo/.wemux-preview')
  assert.equal(installation.serviceInstalls[0].env.WEMUX_WORKER_PORT_PROFILE, 'preview')
})

test('worker installer accepts only HTTPS or loopback HTTP origins and safe pairing codes', () => {
  assert.equal(validateWorkerInstallServerUrl('https://wemux.ai'), 'https://wemux.ai')
  assert.equal(validateWorkerInstallServerUrl('https://wemux.ai/'), 'https://wemux.ai')
  assert.equal(validateWorkerInstallServerUrl('https://wemux.ai/path?x=1'), null)
  assert.equal(validateWorkerInstallServerUrl('https://user:pass@wemux.ai'), null)
  assert.equal(validateWorkerInstallServerUrl('http://wemux.ai'), null)
  assert.equal(validateWorkerInstallServerUrl('http://127.0.0.1:18989'), 'http://127.0.0.1:18989')
  assert.equal(validateWorkerInstallServerUrl('http://localhost:8989/'), 'http://localhost:8989')
  assert.equal(validateWorkerInstallServerUrl('file:///tmp/install.sh'), null)
  assert.equal(validateWorkerInstallServerUrl(''), null)

  assert.equal(isValidPairingCode('ABCD1234'), true)
  assert.equal(isValidPairingCode('test-code_1'), true)
  assert.equal(isValidPairingCode(''), false)
  assert.equal(isValidPairingCode('bad code; rm -rf /'), false)
  assert.equal(isValidPairingCode('x'.repeat(65)), false)
})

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

test('installLocalWorker downloads the official /install/worker.sh script, passes argv without a shell, and cleans its temp dir', async () => {
  const spawns = []
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-installer-test-'))
  const result = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    name: 'test-mac',
    platform: 'darwin',
    tmpdir: tempRoot,
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify({ packageName: 'wemux-worker', packageVersion: '0.3.135' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      assert.equal(url, 'https://wemux.ai/install/worker.sh')
      return new Response(UNIX_INSTALLER_FIXTURE, { status: 200, headers: { 'content-type': 'text/x-shellscript' } })
    },
    spawnImpl: (command, args) => {
      spawns.push({ command, args })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      setImmediate(() => {
        child.stdout.emit('data', 'installed\n')
        child.emit('exit', 0, null)
      })
      return child
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.scriptUrl, 'https://wemux.ai/install/worker.sh')
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0].command, '/bin/bash')
  assert.equal(spawns[0].args.slice(1).join(' '), '--pairing-code ABCD1234 --server-url https://wemux.ai --name test-mac')
  assert.match(spawns[0].args[0], /wemux-worker-install-.*\/install\.sh$/)
  assert.equal(existsSync(path.dirname(spawns[0].args[0])), false)
  assert.deepEqual(readdirSync(tempRoot), [])
  rmSync(tempRoot, { recursive: true, force: true })
})

test('installLocalWorker on Windows uses the PowerShell script with named argv parameters', async () => {
  const spawns = []
  const result = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    name: 'win-box',
    platform: 'win32',
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify({ packageName: 'wemux-worker', packageVersion: '0.3.135' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      assert.equal(url, 'https://wemux.ai/install.ps1')
      return new Response(WINDOWS_INSTALLER_FIXTURE, { status: 200, headers: { 'content-type': 'text/plain' } })
    },
    spawnImpl: (command, args) => {
      spawns.push({ command, args })
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      setImmediate(() => child.emit('exit', 0, null))
      return child
    },
  })
  assert.equal(result.ok, true)
  assert.equal(spawns[0].command, 'powershell.exe')
  assert.deepEqual(spawns[0].args.slice(5, 11), [
    '-File', spawns[0].args[6], '-PairingCode', 'ABCD1234', '-ServerUrl', 'https://wemux.ai',
  ])
  assert.deepEqual(spawns[0].args.slice(11), ['-WorkerName', 'win-box'])
  assert.match(spawns[0].args[6], /install\.ps1$/)
})

test('installLocalWorker refuses invalid input, non-installer responses, and reports nonzero exits without running a shell', async () => {
  const fetchCalls = []
  const rejected = await installLocalWorker({
    serverUrl: 'http://example.com',
    pairingCode: 'ABCD1234',
    fetchImpl: async (url) => { fetchCalls.push(url); return new Response('', { status: 200 }) },
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error, 'invalid install server url')
  assert.deepEqual(fetchCalls, [])

  const badCode = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'bad code',
    fetchImpl: async (url) => { fetchCalls.push(url); return new Response('', { status: 200 }) },
  })
  assert.equal(badCode.ok, false)
  assert.equal(badCode.error, 'invalid pairing code')
  assert.deepEqual(fetchCalls, [])

  const html = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    fetchImpl: async () => new Response('<!doctype html><html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  })
  assert.equal(html.ok, false)
  assert.equal(html.error, 'installer_script_invalid')

  const failed = await installLocalWorker({
    serverUrl: 'https://wemux.ai',
    pairingCode: 'ABCD1234',
    fetchImpl: async (url) => {
      if (String(url).includes('/install/worker/manifest.json')) {
        return new Response(JSON.stringify({ packageName: 'wemux-worker', packageVersion: '0.3.135' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(UNIX_INSTALLER_FIXTURE, { status: 200, headers: { 'content-type': 'text/x-shellscript' } })
    },
    spawnImpl: () => {
      const child = new EventEmitter()
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      setImmediate(() => {
        child.stderr.emit('data', 'pairing code already used\n')
        child.emit('exit', 1, null)
      })
      return child
    },
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.exitCode, 1)
  assert.equal(failed.error, 'installer_exit_nonzero')
})

test('buildWorkerConfigCandidates keeps production isolated from dev/preview profile homes', () => {
  const homedir = '/Users/demo'
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome: '/Users/demo/.wemux-dev', environment: 'production', homedir }),
    ['/Users/demo/.wemux/node/config.json', '/Users/demo/.vibemux/node/config.json'],
  )
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome: '/Users/demo/.wemux-preview', environment: 'production', homedir }),
    ['/Users/demo/.wemux/node/config.json', '/Users/demo/.vibemux/node/config.json'],
  )
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome: '/Users/demo/.wemux-dev', environment: 'development', homedir }),
    ['/Users/demo/.wemux-dev/node/config.json'],
  )
  assert.deepEqual(
    buildWorkerConfigCandidates({ explicitHome: '/data/custom-home', environment: 'production', homedir }),
    ['/data/custom-home/node/config.json'],
  )
})

test('readWorkerPairingState is environment-scoped by default and never reports dev pairing for production', () => {
  const homedir = '/Users/demo'
  const files = new Map([
    ['/Users/demo/.wemux-dev/node/config.json', JSON.stringify({ executorId: 'dev-exec', executorToken: 'dev-token' })],
    ['/Users/demo/.wemux-preview/node/config.json', JSON.stringify({ executorId: 'preview-exec', executorToken: 'preview-token' })],
  ])
  const prod = readWorkerPairingState({
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(prod.paired, false)
  assert.equal(prod.executorId, null)

  // Default (no environment / explicitHome) is production, never an all-profile scan.
  const defaulted = readWorkerPairingState({
    homedir,
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(defaulted.paired, false)

  // An inherited WEMUX_WORKER_HOME pointing at the dev profile is ignored in production.
  const spoofed = readWorkerPairingState({
    homedir,
    environment: 'production',
    explicitHome: '/Users/demo/.wemux-dev',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(spoofed.paired, false)

  files.set('/Users/demo/.wemux/node/config.json', JSON.stringify({ executorId: 'prod-exec', executorToken: 'prod-token' }))
  const paired = readWorkerPairingState({
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(paired.paired, true)
  assert.equal(paired.executorId, 'prod-exec')
  assert.equal(paired.configPath, '/Users/demo/.wemux/node/config.json')

  const dev = readWorkerPairingState({
    homedir,
    environment: 'development',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(dev.paired, true)
  assert.equal(dev.executorId, 'dev-exec')
})

test('inspectLocalWorkerInstallation ignores a legacy CLI whose launchd service is not registered', async () => {
  const homedir = '/Users/demo'
  const files = new Map([
    ['/Users/demo/.local/bin/vibemux-worker', ''],
    ['/Users/demo/.wemux-dev/node/config.json', JSON.stringify({ executorId: 'dev-exec', executorToken: 'dev-token' })],
  ])
  const inspect = () => inspectLocalWorkerInstallation({
    platform: 'darwin',
    env: { PATH: '/Users/demo/.local/bin:/usr/bin' },
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  const installation = inspect()
  assert.equal(installation.cliPath, null)
  assert.equal(installation.serviceInstalls.length, 0)
  assert.equal(installation.paired, false)
  assert.equal(installation.executorId, null)

  let startCalls = 0
  const status = await ensureLocalWorker({
    environment: 'production',
    probe: async () => ({ running: false, host: '127.0.0.1', port: 48100, environment: 'production' }),
    installationLoader: inspect,
    start: async () => {
      startCalls += 1
      return { started: true, method: 'cli' }
    },
    attempts: 1,
    intervalMs: 0,
    sleepImpl: async () => {},
  })
  assert.equal(status.reason, 'not_installed')
  assert.equal(status.running, false)
  assert.equal(status.installed, false)
  assert.equal(status.cliPath, null)
  assert.equal(startCalls, 0)
})

test('a paired production config without a registered service stays not_installed so repair can run', () => {
  const homedir = '/Users/demo'
  const files = new Map([
    ['/Users/demo/.local/bin/vibemux-worker', ''],
    ['/Users/demo/.wemux/node/config.json', JSON.stringify({ executorId: 'prod-exec', executorToken: 'prod-token' })],
  ])
  const installation = inspectLocalWorkerInstallation({
    platform: 'darwin',
    env: { PATH: '/Users/demo/.local/bin:/usr/bin' },
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(installation.cliPath, null)
  assert.equal(installation.serviceInstalls.length, 0)
  // The stale pairing is reported truthfully, but it cannot make the worker startable.
  assert.equal(installation.paired, true)
  assert.deepEqual(planLocalWorkerEnsure({
    running: false,
    paired: installation.paired,
    cliAvailable: Boolean(installation.cliPath),
    serviceInstalled: installation.serviceInstalls.length > 0,
  }), { action: 'none', reason: 'not_installed' })
})

test('inspectLocalWorkerInstallation keeps a production CLI when its launchd service is registered', () => {
  const homedir = '/Users/demo'
  const plist = '/Users/demo/Library/LaunchAgents/com.wemux.wemux-worker.plist'
  const files = new Map([
    ['/Users/demo/.local/bin/wemux-worker', ''],
    [plist, '<plist><dict><key>WEMUX_WORKER_PORT_PROFILE</key><string>production</string><key>WEMUX_WORKER_HOME</key><string>/Users/demo/.wemux</string></dict></plist>'],
    ['/Users/demo/.wemux/node/config.json', JSON.stringify({ executorId: 'prod-exec', executorToken: 'prod-token' })],
  ])
  const installation = inspectLocalWorkerInstallation({
    platform: 'darwin',
    env: { PATH: '/Users/demo/.local/bin:/usr/bin' },
    homedir,
    environment: 'production',
    exists: (filePath) => files.has(filePath),
    readText: (filePath) => files.get(filePath),
  })
  assert.equal(installation.cliPath, '/Users/demo/.local/bin/wemux-worker')
  assert.equal(installation.serviceInstalls.length, 1)
  assert.equal(installation.serviceInstalls[0].label, 'com.wemux.wemux-worker')
  assert.equal(installation.paired, true)
  assert.equal(installation.executorId, 'prod-exec')
  assert.deepEqual(planLocalWorkerEnsure({
    running: false,
    paired: installation.paired,
    cliAvailable: Boolean(installation.cliPath),
    serviceInstalled: installation.serviceInstalls.length > 0,
  }), { action: 'start', reason: null })
})

test('startLocalWorkerService boots and kickstarts a registered macOS launchd service', async () => {
  const commands = []
  const envPath = '/Users/demo/Library/LaunchAgents/com.wemux.wemux-worker.plist'
  const result = await startLocalWorkerService({
    platform: 'darwin',
    environment: 'production',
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
      return createExitChild(args[0] === 'print' ? 113 : 0)
    },
  })
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  assert.deepEqual(result, { started: true, method: 'launchd', serviceName: 'wemux-worker' })
  assert.deepEqual(commands, [
    ['launchctl', 'print', `gui/${uid}/com.wemux.wemux-worker`],
    ['launchctl', 'bootstrap', `gui/${uid}`, envPath],
    ['launchctl', 'kickstart', '-k', `gui/${uid}/com.wemux.wemux-worker`],
  ])
})

test('buildWorkerCliCandidates prefers the current-channel install dir before PATH legacy shims', () => {
  const candidates = buildWorkerCliCandidates({
    platform: 'darwin',
    env: { PATH: '/Users/demo/.local/bin:/usr/bin' },
    homedir: '/Users/demo',
    environment: 'production',
  })
  assert.equal(candidates[0], '/Users/demo/.wemux-worker/bin/wemux-worker')
  assert.ok(
    candidates.indexOf('/Users/demo/.wemux-worker/bin/wemux-worker')
      < candidates.indexOf('/Users/demo/.local/bin/vibemux-worker'),
  )
  const preview = buildWorkerCliCandidates({
    platform: 'darwin',
    env: { PATH: '/Users/demo/.local/bin:/usr/bin' },
    homedir: '/Users/demo',
    environment: 'preview',
  })
  assert.equal(preview[0], '/Users/demo/.wemux-preview-worker/bin/wemux-worker-preview')
})
