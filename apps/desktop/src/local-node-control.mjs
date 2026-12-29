// [INPUT]: Desktop local worker installation/probe state, app-managed service manifests, tracked dev-worker child pids, and loopback worker APIs.
// [OUTPUT]: Managed local-node ownership resolution, real stop/start execution with post-condition verification, and conservative unverified outcomes.
// [POS]: Electron-free local node lifecycle helper consumed by main.mjs; never kills ports/processes it cannot prove are app-managed.
// [PROTOCOL]: Update this header when stop/start ownership or verification changes, then check apps/desktop/AGENTS.md.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import {
  buildEnvironmentWorkerPortCandidates,
  probeWorker,
  resolveManagedServiceInstall,
  stopLocalWorkerService,
} from './local-worker.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const verifyLocalNodeStopped = ({
  workerPortReachable,
  processAlive,
  autoReviveSuppressed,
} = {}) => {
  if (workerPortReachable !== false) {
    return { verified: false, reason: 'worker_port_still_open', workerRunning: true, processRunning: processAlive }
  }
  if (processAlive === null || processAlive === undefined) {
    return { verified: false, reason: 'process_state_unknown', workerRunning: false, processRunning: null }
  }
  if (processAlive !== false) {
    return { verified: false, reason: 'process_still_running', workerRunning: false, processRunning: true }
  }
  if (autoReviveSuppressed !== true) {
    return { verified: false, reason: 'auto_revive_risk', workerRunning: false, processRunning: false }
  }
  return { verified: true, reason: 'stopped_verified', workerRunning: false, processRunning: false }
}

export const verifyLocalNodeStarted = ({
  probeRunning,
  paired,
  connectOk = false,
  statusKnown = false,
  controlPlaneConnection = 'unknown',
} = {}) => {
  if (probeRunning !== true) {
    return { verified: false, reason: 'worker_not_running', controlPlaneConnection: 'unknown' }
  }
  if (paired === true) {
    if (connectOk !== true) {
      return { verified: false, reason: 'connect_failed', controlPlaneConnection: controlPlaneConnection === 'unknown' ? 'disconnected' : controlPlaneConnection }
    }
    if (controlPlaneConnection === 'disconnected') {
      return { verified: false, reason: 'connect_failed', controlPlaneConnection }
    }
    return { verified: true, reason: 'started_verified', controlPlaneConnection }
  }
  if (paired === false) {
    return { verified: true, reason: 'started_unpaired', controlPlaneConnection: 'unpaired' }
  }
  if (statusKnown !== true) {
    if (connectOk === true) {
      return { verified: true, reason: 'started_verified', controlPlaneConnection: controlPlaneConnection === 'unknown' ? 'connected' : controlPlaneConnection }
    }
    return { verified: false, reason: 'status_unverified', controlPlaneConnection: 'unknown' }
  }
  return { verified: false, reason: 'pairing_state_unknown', controlPlaneConnection }
}

export const deriveControlPlaneConnectionFromStatus = (payload) => {
  const runtime = payload?.runtime
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) {
    return 'unknown'
  }
  if (runtime.daemonMode === 'unpaired' || runtime.paired === false) {
    return 'unpaired'
  }
  if (runtime.daemonMode === 'disconnected') {
    return 'disconnected'
  }
  if (runtime.connected === true) {
    return 'connected'
  }
  return 'unknown'
}

export const probeProcessAlive = ({
  pid,
  platform = process.platform,
  spawnSyncImpl = spawnSync,
} = {}) => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    if (error?.code === 'EPERM') return true
  }
  if (platform !== 'win32') {
    return null
  }
  let result
  try {
    result = spawnSyncImpl('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    })
  } catch {
    return null
  }
  if (!result || result.error || result.status !== 0) {
    return null
  }
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  return stdout.split(/\r?\n/).some((line) => line.includes(`"${pid}"`) || line.includes(`,${pid},`))
}

const runProcess = ({
  command,
  args,
  spawnImpl = spawn,
  env = process.env,
  timeoutMs = 15_000,
} = {}) => new Promise((resolve) => {
  let settled = false
  let timer = null
  const finish = (result) => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    resolve(result)
  }
  let child
  try {
    child = spawnImpl(command, args, { windowsHide: true, stdio: 'ignore', env })
  } catch (error) {
    finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
    return
  }
  child.once?.('error', (error) => finish({ ok: false, error: error.message }))
  child.once?.('exit', (code) => finish({ ok: code === 0, code }))
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      try {
        child.kill?.()
      } catch {
        // Best-effort termination; timeout result is unchanged.
      }
      finish({ ok: false, error: 'command_timeout' })
    }, timeoutMs)
    timer.unref?.()
  }
})

export const stopTrackedDevWorkerProcess = async ({
  pid,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
} = {}) => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, error: 'invalid pid' }
  }
  if (platform === 'win32') {
    return runProcess({
      command: 'taskkill.exe',
      args: ['/PID', String(pid), '/T', '/F'],
      spawnImpl,
      env,
    })
  }
  try {
    // Desktop dev workers are spawned detached (own process group), so signal
    // the whole group to also stop a launcher's child runtime; fall back to the
    // tracked pid when it is not a group leader.
    process.kill(-pid, 'SIGTERM')
    return { ok: true }
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}

const readPidFile = (filePath) => {
  try {
    if (!existsSync(filePath)) return null
    const pid = Number(readFileSync(filePath, 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

export const checkManagedServiceProcesses = async ({
  install,
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  probeAliveImpl = probeProcessAlive,
} = {}) => {
  if (!install?.serviceName) {
    return { known: false, processAlive: null, pids: [] }
  }
  if (platform === 'darwin') {
    const label = install.label || `com.wemux.${install.serviceName}`
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    let result
    try {
      result = spawnSyncImpl('launchctl', ['print', `gui/${uid}/${label}`], {
        encoding: 'utf8',
        timeout: 10_000,
      })
    } catch {
      return { known: false, processAlive: null, pids: [] }
    }
    if (!result || result.error) {
      return { known: false, processAlive: null, pids: [] }
    }
    const output = `${result.stdout || ''}\n${result.stderr || ''}`
    if (result.status === 0) {
      const match = output.match(/\bpid\s*=\s*(\d+)/i)
      return {
        known: true,
        processAlive: true,
        pids: match ? [Number(match[1])] : [],
      }
    }
    if (/Could not find service|No such process|service not found/i.test(output)) {
      return { known: true, processAlive: false, pids: [] }
    }
    return { known: false, processAlive: null, pids: [] }
  }
  // Manifest-based pid files (Windows service root; generic for tests/other POSIX).
  const serviceRoot = path.dirname(install.envPath || '')
  const pids = [
    readPidFile(path.join(serviceRoot, 'worker.pid')),
    readPidFile(path.join(serviceRoot, 'worker-supervisor.pid')),
  ].filter((pid) => Number.isInteger(pid))
  if (pids.length === 0) {
    return { known: true, processAlive: false, pids: [] }
  }
  let anyAlive = false
  for (const pid of pids) {
    const alive = probeAliveImpl({ pid, platform })
    if (alive === null) {
      return { known: false, processAlive: null, pids }
    }
    if (alive === true) anyAlive = true
  }
  return { known: true, processAlive: anyAlive, pids }
}

export const resolveManagedLocalNodeTarget = async ({
  installation,
  environment,
  env = process.env,
  homedir = os.homedir(),
  platform = process.platform,
  probe,
  trackedDevWorker,
  probeAliveImpl = probeProcessAlive,
} = {}) => {
  const trackedPid = Number(trackedDevWorker?.pid)
  if (Number.isInteger(trackedPid) && trackedPid > 0) {
    const alive = probeAliveImpl({ pid: trackedPid, platform })
    const trackedPort = Number(trackedDevWorker?.port)
    const portMatches = !probe?.running
      || !Number.isInteger(trackedPort)
      || trackedPort <= 0
      || probe.port === trackedPort
    if (alive === true && portMatches) {
      return {
        kind: 'dev_process',
        ownership: 'desktop_dev_child',
        pid: trackedPid,
        port: probe?.running ? probe.port : (Number.isInteger(trackedPort) ? trackedPort : null),
      }
    }
  }
  const serviceInstall = resolveManagedServiceInstall({ installation, environment, env, homedir })
  if (serviceInstall) {
    return {
      kind: 'service',
      ownership: 'installed_service',
      serviceName: serviceInstall.serviceName,
      install: serviceInstall,
    }
  }
  return null
}

const normalizeDisconnectResult = (value) => ({
  ok: Boolean(value?.ok),
  error: value?.error ?? null,
})

/**
 * Stop the app-managed local node and verify the post-condition. Unmanaged or
 * unverifiable nodes are never killed; at most the control plane is
 * disconnected and the result stays `stopped: false`.
 */
export const stopLocalNodeProcess = async ({
  target,
  installation,
  environment = 'production',
  candidates = buildEnvironmentWorkerPortCandidates({ environment }),
  env = process.env,
  platform = process.platform,
  probeWorkerImpl = probeWorker,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  probeAliveImpl = probeProcessAlive,
  stopServiceImpl = stopLocalWorkerService,
  stopDevProcessImpl = stopTrackedDevWorkerProcess,
  checkServiceProcessesImpl = checkManagedServiceProcesses,
  disconnectControlPlane = async () => ({ ok: false, unavailable: true }),
  timeoutMs = 8_000,
  intervalMs = 150,
  stableMs = 300,
  sleepImpl = sleep,
  now = Date.now,
} = {}) => {
  const strategy = target?.kind === 'service' ? 'service' : target?.kind === 'dev_process' ? 'dev_process' : null
  const serviceName = target?.serviceName ?? null

  if (!target) {
    let probe = null
    try {
      probe = await probeWorkerImpl({ candidates })
    } catch (error) {
      probe = { running: null, port: null, error: error instanceof Error ? error.message : String(error) }
    }
    let disconnect = { ok: false }
    if (probe?.running) {
      try {
        disconnect = normalizeDisconnectResult(await disconnectControlPlane(probe.port))
      } catch (error) {
        disconnect = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    return {
      ok: false,
      stopped: false,
      verified: false,
      action: 'stop_unverified',
      reason: probe?.running ? 'ownership_unverified' : (probe?.running === false ? 'no_managed_local_node' : 'probe_failed'),
      strategy: null,
      serviceName: null,
      workerRunning: probe?.running === true ? true : (probe?.running === false ? false : null),
      processRunning: null,
      autoReviveSuppressed: false,
      controlPlaneDisconnected: disconnect.ok,
      disconnectError: disconnect.error ?? null,
      port: probe?.port ?? null,
      attemptedAtMs: now(),
    }
  }

  let stopAction
  try {
    if (target.kind === 'dev_process') {
      stopAction = await stopDevProcessImpl({
        pid: target.pid,
        platform,
        env,
        spawnImpl,
      })
    } else {
      stopAction = await stopServiceImpl({
        installation,
        install: target.install,
        platform,
        env,
        spawnImpl,
      })
    }
  } catch (error) {
    stopAction = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  const minInterval = Math.max(1, Math.floor(intervalMs))
  const cleanRoundsNeeded = Math.max(2, Math.ceil(Math.max(0, stableMs) / minInterval) + 1)
  const maxAttempts = Math.max(cleanRoundsNeeded, Math.ceil(timeoutMs / minInterval) + 1)
  let cleanRounds = 0
  let lastProbe = null
  let lastProcess = { known: false, processAlive: null, pids: [] }
  let verified = false
  const stopCommandAccepted = stopAction?.ok !== false

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      lastProbe = await probeWorkerImpl({ candidates })
    } catch (error) {
      lastProbe = { running: null, error: error instanceof Error ? error.message : String(error) }
    }
    if (target.kind === 'dev_process') {
      const alive = probeAliveImpl({ pid: target.pid, platform })
      lastProcess = {
        known: alive !== null && alive !== undefined,
        processAlive: alive ?? null,
        pids: [target.pid],
      }
    } else {
      try {
        lastProcess = await checkServiceProcessesImpl({
          install: target.install,
          platform,
          spawnSyncImpl,
          probeAliveImpl,
        })
      } catch {
        lastProcess = { known: false, processAlive: null, pids: [] }
      }
    }
    const clean = stopCommandAccepted
      && lastProbe?.running === false
      && lastProcess.known === true
      && lastProcess.processAlive === false
    if (clean) {
      cleanRounds += 1
      if (cleanRounds >= cleanRoundsNeeded) {
        verified = true
        break
      }
    } else {
      cleanRounds = 0
    }
    if (attempt < maxAttempts - 1) {
      await sleepImpl(minInterval)
    }
  }

  if (verified) {
    return {
      ok: true,
      stopped: true,
      verified: true,
      action: 'stop_verified',
      reason: 'stopped_verified',
      strategy,
      serviceName,
      workerRunning: false,
      processRunning: false,
      autoReviveSuppressed: true,
      controlPlaneDisconnected: false,
      stopCommandOk: stopAction?.ok !== false,
      stopCommandError: stopAction?.error ?? null,
      port: lastProbe?.port ?? target.port ?? null,
      attemptedAtMs: now(),
    }
  }

  let disconnect = { ok: false }
  if (lastProbe?.running) {
    try {
      disconnect = normalizeDisconnectResult(await disconnectControlPlane(lastProbe.port))
    } catch (error) {
      disconnect = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const failureReason = !stopCommandAccepted
    ? 'stop_command_failed'
    : lastProbe?.running === true
      ? 'worker_port_still_open'
      : lastProbe?.running !== false
        ? 'probe_failed'
        : lastProcess.known !== true
          ? 'process_state_unknown'
          : lastProcess.processAlive
            ? 'process_still_running'
            : 'stop_not_verified'
  return {
    ok: false,
    stopped: false,
    verified: false,
    action: 'stop_unverified',
    reason: failureReason,
    strategy,
    serviceName,
    workerRunning: lastProbe?.running === true,
    processRunning: lastProcess.known === true ? lastProcess.processAlive : null,
    autoReviveSuppressed: false,
    controlPlaneDisconnected: disconnect.ok,
    disconnectError: disconnect.error ?? null,
    stopCommandOk: stopAction?.ok !== false,
    stopCommandError: stopAction?.error ?? null,
    port: lastProbe?.port ?? target.port ?? null,
    attemptedAtMs: now(),
  }
}

/**
 * Explicit start: ensure the managed worker is running, request control-plane
 * reconnect when paired, then verify both before clearing a manual stop.
 */
export const startLocalNodeWithVerification = async ({
  environment = 'production',
  candidates = buildEnvironmentWorkerPortCandidates({ environment }),
  probeWorkerImpl = probeWorker,
  ensureRunning = async () => ({ running: false, reason: 'ensure_not_configured' }),
  requestConnect = async () => ({ ok: false, error: 'connect_not_configured' }),
  readStatus = async () => null,
} = {}) => {
  let probe = await probeWorkerImpl({ candidates })
  let ensureResult = null
  if (!probe?.running) {
    try {
      ensureResult = await ensureRunning()
    } catch (error) {
      ensureResult = { running: false, reason: 'start_failed', error: error instanceof Error ? error.message : String(error) }
    }
    probe = await probeWorkerImpl({ candidates })
  }
  if (!probe?.running) {
    return {
      ok: false,
      started: false,
      verified: false,
      action: 'start_unverified',
      reason: ensureResult?.reason === 'not_installed' ? 'not_installed' : 'worker_not_running',
      error: ensureResult?.error ?? null,
      workerRunning: false,
      paired: null,
      connectOk: false,
      connectError: null,
      controlPlaneConnection: 'unknown',
      ensureResult,
    }
  }

  let statusBefore = null
  try {
    statusBefore = await readStatus(probe.port)
  } catch {
    statusBefore = null
  }
  const paired = typeof statusBefore?.runtime?.paired === 'boolean'
    ? statusBefore.runtime.paired
    : null
  const statusKnown = Boolean(statusBefore?.runtime && typeof statusBefore.runtime === 'object')

  let connect = null
  if (paired !== false) {
    try {
      connect = await requestConnect(probe.port)
    } catch (error) {
      connect = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  let statusAfter = statusBefore
  try {
    statusAfter = await readStatus(probe.port) ?? statusBefore
  } catch {
    statusAfter = statusBefore
  }
  const connection = deriveControlPlaneConnectionFromStatus(statusAfter)
  const verification = verifyLocalNodeStarted({
    probeRunning: probe.running === true,
    paired,
    connectOk: connect?.ok === true,
    statusKnown,
    controlPlaneConnection: connection,
  })
  return {
    ok: verification.verified,
    started: verification.verified,
    verified: verification.verified,
    action: verification.verified ? 'start_verified' : 'start_unverified',
    reason: verification.reason,
    error: verification.verified ? null : (connect?.error ?? ensureResult?.error ?? null),
    workerRunning: true,
    port: probe.port,
    paired,
    connectOk: connect?.ok === true,
    connectError: connect?.error ?? null,
    controlPlaneConnection: verification.controlPlaneConnection,
    ensureResult,
  }
}
