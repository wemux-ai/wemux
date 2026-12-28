import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createAppBehaviorController, serializeAppBehaviorState } from './desktop-app-behavior.mjs'
import { probeWorker, probeWorkerPort } from './local-worker.mjs'
import {
  checkManagedServiceProcesses,
  deriveControlPlaneConnectionFromStatus,
  probeProcessAlive,
  resolveManagedLocalNodeTarget,
  startLocalNodeWithVerification,
  stopLocalNodeProcess,
  stopTrackedDevWorkerProcess,
  verifyLocalNodeStarted,
  verifyLocalNodeStopped,
} from './local-node-control.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const fakeWorkerSource = `
import http from 'node:http'
const port = Number(process.argv[2])
const paired = process.argv[3] !== 'unpaired'
let connected = true
const send = (response, statusCode, payload) => {
  response.writeHead(statusCode, { 'content-type': 'application/json' })
  response.end(JSON.stringify(payload))
}
const server = http.createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/api/status') {
    send(response, 200, {
      runtime: {
        daemonMode: paired ? (connected ? 'running' : 'disconnected') : 'unpaired',
        paired,
        connected: paired && connected,
        runningTaskIds: [],
        queuedTaskIds: [],
      },
    })
    return
  }
  if (request.method === 'GET' && request.url === '/api/local-access/identity') {
    send(response, 200, { executorId: 'fake-executor', instanceId: 'fake-instance', protocolVersion: 1 })
    return
  }
  if (request.method === 'POST' && request.url === '/api/disconnect') {
    connected = false
    send(response, 200, { message: 'disconnected' })
    return
  }
  if (request.method === 'POST' && request.url === '/api/connect') {
    if (!paired) {
      send(response, 500, { message: 'not paired' })
      return
    }
    connected = true
    send(response, 200, { message: 'connecting' })
    return
  }
  send(response, 404, { message: 'not found' })
})
server.listen(port, '127.0.0.1')
`

const getEphemeralPort = () => new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    server.close(() => resolve(port))
  })
})

const spawnFakeWorker = async ({ scriptPath, port, mode = 'paired' }) => {
  const child = spawn(process.execPath, [scriptPath, String(port), mode], {
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('error', () => {})
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await probeWorkerPort({ port, timeoutMs: 100 })) {
      return child
    }
    if (child.exitCode !== null) {
      break
    }
    await sleep(30)
  }
  throw new Error(`fake worker did not start on ${port}`)
}

const cleanupChild = async (child) => {
  if (!child || child.exitCode !== null) return
  await stopTrackedDevWorkerProcess({ pid: child.pid, platform: process.platform })
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (probeProcessAlive({ pid: child.pid, platform: process.platform }) !== true) return
    await sleep(25)
  }
}

const checkWorkerStatus = async (port) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(1_500) })
  assert.equal(response.ok, true)
  return response.json()
}

const disconnectFakeWorker = async (port) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/disconnect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(1_500),
  })
  return { ok: response.ok, statusCode: response.status }
}

const connectFakeWorker = async (port) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/connect`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(1_500),
  })
  return { ok: response.ok, statusCode: response.status }
}

test('停止验证纯函数：只有端口关闭、进程退出且不会自动复活才算真正停止', () => {
  assert.deepEqual(verifyLocalNodeStopped({
    workerPortReachable: true,
    processAlive: false,
    autoReviveSuppressed: true,
  }).reason, 'worker_port_still_open')
  assert.equal(verifyLocalNodeStopped({
    workerPortReachable: false,
    processAlive: true,
    autoReviveSuppressed: true,
  }).reason, 'process_still_running')
  assert.equal(verifyLocalNodeStopped({
    workerPortReachable: false,
    processAlive: null,
    autoReviveSuppressed: true,
  }).reason, 'process_state_unknown')
  assert.equal(verifyLocalNodeStopped({
    workerPortReachable: false,
    processAlive: false,
    autoReviveSuppressed: false,
  }).reason, 'auto_revive_risk')
  const verified = verifyLocalNodeStopped({
    workerPortReachable: false,
    processAlive: false,
    autoReviveSuppressed: true,
  })
  assert.equal(verified.verified, true)
  assert.equal(verified.reason, 'stopped_verified')
})

test('启动验证纯函数：配对节点需要连接成功，未配对节点运行即可，状态未知保守失败', () => {
  assert.equal(verifyLocalNodeStarted({ probeRunning: false, paired: false }).reason, 'worker_not_running')
  assert.equal(verifyLocalNodeStarted({
    probeRunning: true,
    paired: true,
    connectOk: false,
    controlPlaneConnection: 'connected',
  }).reason, 'connect_failed')
  assert.equal(verifyLocalNodeStarted({
    probeRunning: true,
    paired: true,
    connectOk: true,
    controlPlaneConnection: 'disconnected',
  }).reason, 'connect_failed')
  assert.equal(verifyLocalNodeStarted({
    probeRunning: true,
    paired: true,
    connectOk: true,
    controlPlaneConnection: 'connected',
  }).verified, true)
  assert.equal(verifyLocalNodeStarted({
    probeRunning: true,
    paired: false,
    connectOk: false,
    controlPlaneConnection: 'unpaired',
  }).verified, true)
  assert.equal(verifyLocalNodeStarted({
    probeRunning: true,
    paired: null,
    connectOk: false,
    statusKnown: false,
  }).reason, 'status_unverified')
  assert.equal(deriveControlPlaneConnectionFromStatus({ runtime: { paired: false, daemonMode: 'unpaired' } }), 'unpaired')
  assert.equal(deriveControlPlaneConnectionFromStatus({ runtime: { paired: true, daemonMode: 'disconnected', connected: false } }), 'disconnected')
  assert.equal(deriveControlPlaneConnectionFromStatus({ runtime: { paired: true, daemonMode: 'running', connected: true } }), 'connected')
  assert.equal(deriveControlPlaneConnectionFromStatus({ runtime: { paired: true, daemonMode: 'starting', connected: false } }), 'unknown')
})

test('隔离实测：应用管理的 dev 子进程可真正停止（端口关闭+进程退出），不自动复活，显式启动重新验证', async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'wemux-local-node-dev-'))
  const scriptPath = path.join(tempDir, 'fake-worker.mjs')
  writeFileSync(scriptPath, fakeWorkerSource)
  const port = await getEphemeralPort()
  const candidates = [{ environment: 'development', port }]
  let firstChild = null
  let secondChild = null
  try {
    firstChild = await spawnFakeWorker({ scriptPath, port })
    assert.equal(await probeWorkerPort({ port, timeoutMs: 500 }), true)
    assert.equal(probeProcessAlive({ pid: firstChild.pid, platform: process.platform }), true)

    const target = await resolveManagedLocalNodeTarget({
      installation: { cliPath: null, serviceInstalls: [], devWorker: null, paired: false },
      environment: 'development',
      env: {},
      platform: process.platform,
      probe: { running: true, port },
      trackedDevWorker: { pid: firstChild.pid, port },
    })
    assert.equal(target.kind, 'dev_process')
    assert.equal(target.ownership, 'desktop_dev_child')

    const stopped = await stopLocalNodeProcess({
      target,
      environment: 'development',
      candidates,
      platform: process.platform,
      timeoutMs: 4_000,
      intervalMs: 30,
      stableMs: 120,
      disconnectControlPlane: disconnectFakeWorker,
    })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.stopped, true)
    assert.equal(stopped.verified, true)
    assert.equal(stopped.reason, 'stopped_verified')
    assert.equal(stopped.strategy, 'dev_process')
    assert.equal(stopped.workerRunning, false)
    assert.equal(stopped.processRunning, false)
    assert.equal(await probeWorkerPort({ port, timeoutMs: 300 }), false)
    assert.equal(probeProcessAlive({ pid: firstChild.pid, platform: process.platform }), false)

    await sleep(350)
    assert.equal(await probeWorkerPort({ port, timeoutMs: 300 }), false)

    const controller = createAppBehaviorController()
    const confirmed = controller.confirmLocalNodeStop({ ...stopped, nowMs: 1000 })
    assert.equal(confirmed.ok, true)
    assert.equal(controller.getSnapshot().stoppedByUser, true)
    const serialized = serializeAppBehaviorState(controller.persistSnapshot())
    const restored = createAppBehaviorController({ state: serialized })
    assert.equal(restored.getSnapshot().stoppedByUser, true)
    assert.equal(restored.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).reason, 'stopped_by_user')

    let autoStartCalls = 0
    let restartPort = await getEphemeralPort()
    while (restartPort === port) restartPort = await getEphemeralPort()
    const restartCandidates = [{ environment: 'development', port: restartPort }]
    const startOutcome = await startLocalNodeWithVerification({
      environment: 'development',
      candidates: restartCandidates,
      probeWorkerImpl: ({ candidates: probeCandidates }) => probeWorker({ candidates: probeCandidates }),
      ensureRunning: async () => {
        autoStartCalls += 1
        secondChild = await spawnFakeWorker({ scriptPath, port: restartPort })
        return { started: true, method: 'dev', startedPid: secondChild.pid }
      },
      requestConnect: connectFakeWorker,
      readStatus: checkWorkerStatus,
    })
    assert.equal(autoStartCalls, 1)
    assert.equal(startOutcome.ok, true)
    assert.equal(startOutcome.started, true)
    assert.equal(startOutcome.workerRunning, true)
    assert.equal(startOutcome.controlPlaneConnection, 'connected')
    assert.equal(await probeWorkerPort({ port: restartPort, timeoutMs: 500 }), true)
    assert.equal((await checkWorkerStatus(restartPort)).runtime.connected, true)
    const restarted = restored.confirmLocalNodeStart({
      verified: startOutcome.verified,
      workerRunning: startOutcome.workerRunning,
      paired: startOutcome.paired === true,
      connectOk: startOutcome.connectOk,
      controlPlaneConnection: startOutcome.controlPlaneConnection,
    })
    assert.equal(restarted.ok, true)
    assert.equal(restored.getSnapshot().stoppedByUser, false)
    assert.equal(restored.getSnapshot().localNodeDesiredState, 'running')
  } finally {
    await cleanupChild(firstChild)
    await cleanupChild(secondChild)
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('隔离实测：无所有权的运行中节点不会被终止，只断开控制面且绝不标记为已停止', async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'wemux-local-node-unowned-'))
  const scriptPath = path.join(tempDir, 'fake-worker.mjs')
  writeFileSync(scriptPath, fakeWorkerSource)
  const port = await getEphemeralPort()
  let child = null
  try {
    child = await spawnFakeWorker({ scriptPath, port })
    const target = await resolveManagedLocalNodeTarget({
      installation: { cliPath: null, serviceInstalls: [], devWorker: null, paired: false },
      environment: 'development',
      env: {},
      platform: process.platform,
      probe: { running: true, port },
      trackedDevWorker: null,
    })
    assert.equal(target, null)

    const outcome = await stopLocalNodeProcess({
      target,
      environment: 'development',
      candidates: [{ environment: 'development', port }],
      platform: process.platform,
      timeoutMs: 500,
      intervalMs: 20,
      stableMs: 40,
      disconnectControlPlane: disconnectFakeWorker,
    })
    assert.equal(outcome.ok, false)
    assert.equal(outcome.stopped, false)
    assert.equal(outcome.reason, 'ownership_unverified')
    assert.equal(outcome.controlPlaneDisconnected, true)
    assert.equal(outcome.workerRunning, true)
    assert.equal(await probeWorkerPort({ port, timeoutMs: 300 }), true)
    assert.equal(probeProcessAlive({ pid: child.pid, platform: process.platform }), true)
    const status = await checkWorkerStatus(port)
    assert.equal(status.runtime.daemonMode, 'disconnected')

    const controller = createAppBehaviorController()
    const confirmed = controller.confirmLocalNodeStop({ ...outcome, nowMs: 1000 })
    assert.equal(confirmed.ok, false)
    assert.equal(confirmed.stopped, false)
    assert.equal(controller.getSnapshot().stoppedByUser, false)
    assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
    assert.equal(controller.getSnapshot().localNodeRuntimeState, 'running')
    assert.equal(controller.getSnapshot().controlPlaneConnection, 'disconnected')
    assert.equal(controller.getSnapshot().lastStopOutcome.controlPlaneDisconnected, true)
  } finally {
    await cleanupChild(child)
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('隔离实测：匹配当前 profile 的服务 manifest 可停止并验证；停止未生效时不撒谎', async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'wemux-local-node-service-'))
  const scriptPath = path.join(tempDir, 'fake-worker.mjs')
  writeFileSync(scriptPath, fakeWorkerSource)
  const workerHome = path.join(tempDir, 'worker-home')
  const serviceRoot = path.join(tempDir, 'services', 'wemux-worker-dev')
  mkdirSync(serviceRoot, { recursive: true })
  const envPath = path.join(serviceRoot, 'service-env.json')
  writeFileSync(envPath, '{}')
  const port = await getEphemeralPort()
  const candidates = [{ environment: 'development', port }]
  let child = null
  let stubbornChild = null
  let liveServicePid = null
  const launchctlSpawnSyncImpl = (command, args) => {
    if (command !== 'launchctl') {
      return { status: 1, stdout: '', stderr: `unexpected command: ${command}` }
    }
    const alive = liveServicePid
      ? probeProcessAlive({ pid: liveServicePid, platform: process.platform })
      : false
    if (args[0] === 'print') {
      return alive
        ? { status: 0, stdout: `state = running\npid = ${liveServicePid}\n`, stderr: '' }
        : { status: 113, stdout: '', stderr: 'Could not find service' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  try {
    child = await spawnFakeWorker({ scriptPath, port })
    liveServicePid = child.pid
    writeFileSync(path.join(serviceRoot, 'worker.pid'), String(child.pid))
    const install = {
      serviceName: 'wemux-worker-dev',
      envPath,
      workerPath: '',
      args: [],
      env: {
        WEMUX_WORKER_PORT_PROFILE: 'development',
        WEMUX_WORKER_HOME: workerHome,
      },
    }
    const installation = { cliPath: null, serviceInstalls: [install], devWorker: null, paired: false }
    const target = await resolveManagedLocalNodeTarget({
      installation,
      environment: 'development',
      env: { WEMUX_WORKER_HOME: workerHome },
      platform: process.platform,
      probe: { running: true, port },
      trackedDevWorker: null,
    })
    assert.equal(target.kind, 'service')
    assert.equal(target.serviceName, 'wemux-worker-dev')
    assert.equal((await checkManagedServiceProcesses({
      install,
      platform: process.platform,
      spawnSyncImpl: launchctlSpawnSyncImpl,
    })).processAlive, true)

    const stopped = await stopLocalNodeProcess({
      target,
      installation,
      environment: 'development',
      candidates,
      env: {},
      platform: process.platform,
      spawnSyncImpl: launchctlSpawnSyncImpl,
      stopServiceImpl: async ({ install: stoppedInstall }) => {
        const pid = Number((await import('node:fs')).readFileSync(path.join(path.dirname(stoppedInstall.envPath), 'worker.pid'), 'utf8'))
        await stopTrackedDevWorkerProcess({ pid, platform: process.platform })
        return { ok: true, serviceName: stoppedInstall.serviceName }
      },
      timeoutMs: 4_000,
      intervalMs: 30,
      stableMs: 120,
      disconnectControlPlane: disconnectFakeWorker,
    })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.stopped, true)
    assert.equal(stopped.strategy, 'service')
    assert.equal(stopped.serviceName, 'wemux-worker-dev')
    assert.equal(await probeWorkerPort({ port, timeoutMs: 300 }), false)
    assert.equal(probeProcessAlive({ pid: child.pid, platform: process.platform }), false)

    const port2 = await getEphemeralPort()
    stubbornChild = await spawnFakeWorker({ scriptPath, port: port2 })
    liveServicePid = stubbornChild.pid
    writeFileSync(path.join(serviceRoot, 'worker.pid'), String(stubbornChild.pid))
    const stubborn = await stopLocalNodeProcess({
      target: { ...target, port: port2 },
      installation,
      environment: 'development',
      candidates: [{ environment: 'development', port: port2 }],
      env: {},
      platform: process.platform,
      spawnSyncImpl: launchctlSpawnSyncImpl,
      stopServiceImpl: async () => ({ ok: true, serviceName: 'wemux-worker-dev' }),
      timeoutMs: 300,
      intervalMs: 20,
      stableMs: 40,
      disconnectControlPlane: disconnectFakeWorker,
    })
    assert.equal(stubborn.ok, false)
    assert.equal(stubborn.stopped, false)
    assert.equal(stubborn.reason, 'worker_port_still_open')
    assert.equal(stubborn.controlPlaneDisconnected, true)
    assert.equal(await probeWorkerPort({ port: port2, timeoutMs: 300 }), true)
    assert.equal(probeProcessAlive({ pid: stubbornChild.pid, platform: process.platform }), true)
  } finally {
    await cleanupChild(child)
    await cleanupChild(stubbornChild)
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('服务进程检查显式覆盖 darwin launchctl 与 pid manifest 两条路径', async () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'wemux-local-node-service-probe-'))
  const serviceRoot = path.join(tempDir, 'services', 'wemux-worker')
  mkdirSync(serviceRoot, { recursive: true })
  const envPath = path.join(serviceRoot, 'service-env.json')
  writeFileSync(envPath, '{}')
  const install = {
    serviceName: 'wemux-worker',
    envPath,
    workerPath: '',
    args: [],
    env: { WEMUX_WORKER_PORT_PROFILE: 'production' },
  }
  try {
    const calls = []
    const loaded = await checkManagedServiceProcesses({
      install,
      platform: 'darwin',
      spawnSyncImpl: (command, args) => {
        calls.push([command, ...args])
        return { status: 0, stdout: 'state = running\npid = 4242\n', stderr: '' }
      },
    })
    assert.equal(loaded.known, true)
    assert.equal(loaded.processAlive, true)
    assert.deepEqual(loaded.pids, [4242])
    assert.equal(calls[0][0], 'launchctl')
    assert.equal(calls[0][1], 'print')
    assert.match(calls[0][2], /^gui\/\d+\/com\.wemux\.wemux-worker$/)

    const unloaded = await checkManagedServiceProcesses({
      install: { ...install, label: 'com.wemux.wemux-worker' },
      platform: 'darwin',
      spawnSyncImpl: () => ({ status: 113, stdout: '', stderr: 'Could not find service' }),
    })
    assert.equal(unloaded.known, true)
    assert.equal(unloaded.processAlive, false)

    const unknown = await checkManagedServiceProcesses({
      install: { ...install, label: 'com.wemux.wemux-worker' },
      platform: 'darwin',
      spawnSyncImpl: () => ({ status: 1, stdout: '', stderr: 'launchctl failed' }),
    })
    assert.equal(unknown.known, false)
    assert.equal(unknown.processAlive, null)

    const pidManifest = await checkManagedServiceProcesses({
      install,
      platform: 'win32',
      spawnSyncImpl: () => {
        throw new Error('pid manifest path must not call platform commands on probe')
      },
    })
    assert.equal(pidManifest.known, true)
    assert.equal(pidManifest.processAlive, false)
    writeFileSync(path.join(serviceRoot, 'worker.pid'), String(process.pid))
    const aliveManifest = await checkManagedServiceProcesses({
      install,
      platform: 'win32',
      spawnSyncImpl: () => {
        throw new Error('pid manifest path must not call platform commands on alive probe')
      },
    })
    assert.equal(aliveManifest.known, true)
    assert.equal(aliveManifest.processAlive, true)
    assert.deepEqual(aliveManifest.pids, [process.pid])
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('显式启动失败保持真实错误/停止状态；无管理节点且离线时不伪装已停止', async () => {
  const controller = createAppBehaviorController()
  controller.confirmLocalNodeStop({
    verified: true,
    workerRunning: false,
    processRunning: false,
    autoReviveSuppressed: true,
    strategy: 'service',
    serviceName: 'wemux-worker',
  })
  assert.equal(controller.getSnapshot().stoppedByUser, true)

  const failedStart = await startLocalNodeWithVerification({
    probeWorkerImpl: async () => ({ running: false, port: null, environment: 'production' }),
    ensureRunning: async () => ({ running: false, reason: 'not_installed', error: 'not installed' }),
  })
  assert.equal(failedStart.ok, false)
  assert.equal(failedStart.reason, 'not_installed')
  const failedConfirmation = controller.recordLocalNodeStartFailure({
    workerRunning: failedStart.workerRunning,
    controlPlaneConnection: failedStart.controlPlaneConnection,
    reason: failedStart.reason,
  })
  assert.equal(failedConfirmation.ok, false)
  assert.equal(controller.getSnapshot().stoppedByUser, true)

  const connectFailure = await startLocalNodeWithVerification({
    probeWorkerImpl: async () => ({ running: true, port: 49999, environment: 'production' }),
    ensureRunning: async () => ({ started: true, method: 'service' }),
    readStatus: async () => ({ runtime: { paired: true, connected: false, daemonMode: 'disconnected' } }),
    requestConnect: async () => ({ ok: false, error: 'connect refused' }),
  })
  assert.equal(connectFailure.ok, false)
  assert.equal(connectFailure.reason, 'connect_failed')
  assert.equal(connectFailure.workerRunning, true)
  assert.equal(connectFailure.error, 'connect refused')

  const offlineTarget = await resolveManagedLocalNodeTarget({
    installation: { cliPath: null, serviceInstalls: [], devWorker: null, paired: false },
    environment: 'production',
    env: {},
    platform: process.platform,
    probe: { running: false, port: null },
    trackedDevWorker: null,
  })
  const offlineStop = await stopLocalNodeProcess({
    target: offlineTarget,
    environment: 'production',
    candidates: [{ environment: 'production', port: 49998 }],
    probeWorkerImpl: async () => ({ running: false, port: 49998, environment: 'production' }),
    timeoutMs: 100,
    intervalMs: 10,
    stableMs: 20,
  })
  assert.equal(offlineStop.ok, false)
  assert.equal(offlineStop.stopped, false)
  assert.equal(offlineStop.reason, 'no_managed_local_node')
  assert.equal(controller.confirmLocalNodeStop({ ...offlineStop }).ok, false)
  assert.equal(controller.getSnapshot().stoppedByUser, true)
})
