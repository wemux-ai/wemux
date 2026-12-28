// [INPUT]: Desktop packaging environment, local worker console ports, installed worker CLI/service state, and pairing config.
// [OUTPUT]: Port candidates, TCP probe results, ensure decisions, local worker start strategies, and a status snapshot with a reason.
// [POS]: Electron main-process bridge to the user-installed local worker; keeps desktop free of worker runtime implementation details.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'


const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const defaultDesktopRoot = path.resolve(moduleDirectory, '..')
const defaultRepoRoot = path.resolve(moduleDirectory, '../../..')
const DEFAULT_DEV_WORKER_PORT = 48121
const DEFAULT_DEV_SERVER_URL = 'http://127.0.0.1:8989'

export const HOST_NATIVE_BINARY_NAME = 'wemux-host-darwin'

export const resolveDesktopHostNativeBinary = ({
  platform = process.platform,
  isPackaged = false,
  resourcesPath,
  desktopRoot = defaultDesktopRoot,
  exists = existsSync,
} = {}) => {
  if (platform !== 'darwin') {
    return null
  }
  const candidates = []
  if (isPackaged && typeof resourcesPath === 'string' && resourcesPath.trim()) {
    candidates.push(path.join(resourcesPath.trim(), 'host-native', HOST_NATIVE_BINARY_NAME))
  }
  if (desktopRoot) {
    candidates.push(path.resolve(desktopRoot, '../worker/native/host-darwin/build', HOST_NATIVE_BINARY_NAME))
  }
  return candidates.find((candidate) => exists(candidate)) ?? null
}

export const buildHostNativeWorkerEnv = (options = {}) => {
  const binaryPath = resolveDesktopHostNativeBinary(options)
  return binaryPath ? { WEMUX_HOST_NATIVE_BINARY: binaryPath } : {}
}

export const WORKER_HOST = '127.0.0.1'

// Kept in sync with packages/shared/src/worker-console-ports.ts.
// The parity test in local-worker-ports.test.mjs fails if these drift.
export const WORKER_CONSOLE_PORT_BASES = Object.freeze({
  development: 48121,
  preview: 48123,
  production: 48100,
})

export const WORKER_CONSOLE_PORT_RANGE_SIZE = 20

const WORKER_ENVIRONMENTS = ['development', 'preview', 'production']

const WORKER_PROFILE_SUFFIXES = {
  development: '-dev',
  preview: '-preview',
  production: '',
}

const WINDOWS_SERVICE_NAMES = [
  'vibemux-worker',
  'wemux-worker',
  'wemux-worker-preview',
  'vibemux-worker-preview',
]

const WORKER_CLI_NAMES = [
  'wemux',
  'wemux-worker',
  'vibemux-worker',
  'wemux-worker-preview',
  'vibemux-worker-preview',
]

const DEFAULT_PROBE_TIMEOUT_MS = 500
const DEFAULT_START_ATTEMPTS = 60
const DEFAULT_START_INTERVAL_MS = 500

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const normalizeWorkerConsolePortEnvironment = (value) => {
  const normalized = value?.trim?.().toLowerCase()
  if (normalized === 'dev' || normalized === 'development' || normalized === 'local') {
    return 'development'
  }
  if (normalized === 'preview' || normalized === 'staging') {
    return 'preview'
  }
  if (normalized === 'prod' || normalized === 'production' || normalized === 'latest') {
    return 'production'
  }
  return undefined
}

export const resolveDesktopWorkerEnvironment = ({
  isPackaged = false,
  explicitEnvironment,
  releaseChannel,
  nodeEnv,
} = {}) => {
  const explicit = normalizeWorkerConsolePortEnvironment(explicitEnvironment)
  if (explicit) {
    return explicit
  }

  const channel = releaseChannel?.trim().toLowerCase()
  if (channel === 'preview') {
    return 'preview'
  }
  if (channel === 'production' || channel === 'latest') {
    return 'production'
  }

  if (isPackaged) {
    return 'production'
  }

  if (nodeEnv?.trim().toLowerCase() === 'development') {
    return 'development'
  }

  return 'development'
}

const getWorkerConsoleRangePort = (environment, offset) => {
  if (environment === 'production') {
    return offset < WORKER_CONSOLE_PORT_RANGE_SIZE
      ? 48100 + offset
      : 48200 + (offset - WORKER_CONSOLE_PORT_RANGE_SIZE) * 3
  }
  if (environment === 'preview') {
    return offset < WORKER_CONSOLE_PORT_RANGE_SIZE
      ? 48123 + offset
      : 48201 + (offset - WORKER_CONSOLE_PORT_RANGE_SIZE) * 3
  }
  if (offset === 0) {
    return 48121
  }
  return offset < WORKER_CONSOLE_PORT_RANGE_SIZE
    ? 48142 + offset
    : 48202 + (offset - WORKER_CONSOLE_PORT_RANGE_SIZE) * 3
}

const normalizePort = (value) => {
  const port = Number(value)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
}

export const buildWorkerConsolePortCandidates = ({
  environment = 'production',
  preferredPort,
  additionalPorts = [],
  rangeSize = WORKER_CONSOLE_PORT_RANGE_SIZE,
} = {}) => {
  const normalizedEnvironment = WORKER_ENVIRONMENTS.includes(environment) ? environment : 'production'
  const normalizedRangeSize = Math.max(1, Math.floor(rangeSize))
  const ports = []
  const addPort = (value) => {
    const port = normalizePort(value)
    if (port && !ports.includes(port)) {
      ports.push(port)
    }
  }

  addPort(preferredPort)
  for (const port of additionalPorts) {
    addPort(port)
  }
  for (let offset = 0; offset < normalizedRangeSize; offset += 1) {
    addPort(getWorkerConsoleRangePort(normalizedEnvironment, offset))
  }

  return ports
}

/**
 * Probe the current environment's base port first, then the other known
 * environments, then collision fallback ranges. Each entry keeps the
 * environment so status/tray output can report the real port it found.
 */
export const buildEnvironmentWorkerPortCandidates = ({
  environment = 'production',
} = {}) => {
  const normalizedEnvironment = WORKER_ENVIRONMENTS.includes(environment) ? environment : 'production'
  return buildWorkerConsolePortCandidates({ environment: normalizedEnvironment })
    .map((port) => ({ environment: normalizedEnvironment, port }))
}

export const buildWorkerPortProbeCandidates = ({ environment = 'production' } = {}) => {
  const orderedEnvironments = [
    ...new Set([environment, ...WORKER_ENVIRONMENTS]),
  ].filter((value) => WORKER_ENVIRONMENTS.includes(value))
  const candidates = []
  const seenPorts = new Set()
  const addCandidate = (candidateEnvironment, port) => {
    const normalizedPort = normalizePort(port)
    if (!normalizedPort || seenPorts.has(normalizedPort)) {
      return
    }
    seenPorts.add(normalizedPort)
    candidates.push({ environment: candidateEnvironment, port: normalizedPort })
  }

  // Base ports are the normal installation path; avoid scanning a full range
  // before checking the other channels.
  for (const candidateEnvironment of orderedEnvironments) {
    addCandidate(candidateEnvironment, WORKER_CONSOLE_PORT_BASES[candidateEnvironment])
  }
  for (const candidateEnvironment of orderedEnvironments) {
    for (const port of buildWorkerConsolePortCandidates({ environment: candidateEnvironment })) {
      addCandidate(candidateEnvironment, port)
    }
  }

  return candidates
}

const defaultCreateConnection = (options) => net.createConnection(options)

export const probeWorkerPort = ({
  host = WORKER_HOST,
  port,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  createConnection = defaultCreateConnection,
} = {}) => new Promise((resolve) => {
  const normalizedPort = normalizePort(port)
  if (!normalizedPort) {
    resolve(false)
    return
  }

  let settled = false
  let socket
  const finish = (running) => {
    if (settled) return
    settled = true
    try {
      socket?.destroy()
    } catch {
      // The socket may already be closed by the failed connection.
    }
    resolve(running)
  }

  try {
    socket = createConnection({ host, port: normalizedPort })
  } catch {
    resolve(false)
    return
  }

  socket.setTimeout?.(timeoutMs)
  socket.once?.('connect', () => finish(true))
  socket.once?.('timeout', () => finish(false))
  socket.once?.('error', () => finish(false))
})

export const probeWorker = async ({
  candidates = buildWorkerPortProbeCandidates(),
  host = WORKER_HOST,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  createConnection,
  probePort = probeWorkerPort,
} = {}) => {
  for (const candidate of candidates) {
    const running = await probePort({
      host,
      port: candidate.port,
      timeoutMs,
      createConnection,
    })
    if (running) {
      return {
        running: true,
        online: true,
        host,
        port: candidate.port,
        environment: candidate.environment,
        candidates,
      }
    }
  }

  const fallback = candidates[0] ?? null
  return {
    running: false,
    online: false,
    host,
    port: fallback?.port ?? null,
    environment: fallback?.environment ?? null,
    candidates,
  }
}

export const buildWorkerHomeCandidates = ({
  explicitHome,
  homedir = os.homedir(),
} = {}) => {
  const configuredHome = explicitHome?.trim()
  if (configuredHome) {
    return [path.resolve(configuredHome.replace(/^~(?=$|[\\/])/, homedir))]
  }

  const homes = []
  for (const environment of WORKER_ENVIRONMENTS) {
    const suffix = WORKER_PROFILE_SUFFIXES[environment]
    homes.push(path.join(homedir, `.wemux${suffix}`))
    homes.push(path.join(homedir, `.vibemux${suffix}`))
  }
  return [...new Set(homes)]
}

export const buildWorkerConfigCandidates = (options = {}) => {
  return buildWorkerHomeCandidates(options).map((home) => path.join(home, 'node', 'config.json'))
}

export const readWorkerPairingState = ({
  configPaths = buildWorkerConfigCandidates(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
} = {}) => {
  let firstUnpaired = null
  for (const configPath of configPaths) {
    if (!exists(configPath)) {
      continue
    }
    try {
      const parsed = JSON.parse(readText(configPath))
      const executorId = typeof parsed?.executorId === 'string' ? parsed.executorId.trim() : ''
      const executorToken = typeof parsed?.executorToken === 'string' ? parsed.executorToken.trim() : ''
      if (executorId && executorToken) {
        return { paired: true, configPath, executorId }
      }
      firstUnpaired ??= { paired: false, configPath, executorId: executorId || null }
    } catch {
      // Ignore malformed configs; another profile may still hold a valid pairing.
    }
  }
  return firstUnpaired ?? { paired: false, configPath: null, executorId: null }
}

export const buildWorkerCliCandidates = ({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) => {
  const directories = []
  const pathDelimiter = platform === 'win32' ? ';' : ':'
  for (const directory of String(env.PATH || '').split(pathDelimiter)) {
    const normalized = directory.trim().replace(/^"(.*)"$/, '$1')
    if (normalized) {
      directories.push(normalized)
    }
  }

  if (platform === 'win32') {
    if (env.APPDATA?.trim()) {
      directories.push(path.join(env.APPDATA.trim(), 'npm'))
    }
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(homedir, 'AppData', 'Local')
    directories.push(
      path.join(localAppData, 'pnpm'),
      path.join(localAppData, 'Programs', 'wemux'),
      path.join(localAppData, 'Wemux'),
      path.join(localAppData, 'Vibemux'),
    )
    directories.push(path.join(homedir, '.wemux', 'bin'), path.join(homedir, '.vibemux', 'bin'))
  } else {
    directories.push(
      path.join(homedir, '.local', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
    )
  }

  const extensions = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  const candidates = []
  for (const directory of new Set(directories)) {
    for (const name of WORKER_CLI_NAMES) {
      for (const extension of extensions) {
        candidates.push(path.join(directory, `${name}${extension}`))
      }
    }
  }
  return [...new Set(candidates)]
}

export const buildWindowsServiceInstallCandidates = ({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
} = {}) => {
  if (platform !== 'win32') {
    return []
  }

  const localAppData = env.LOCALAPPDATA?.trim() || path.join(homedir, 'AppData', 'Local')
  const localAppDataDirs = [...new Set([localAppData, path.join(homedir, 'AppData', 'Local')])]
  const roots = ['Wemux', 'Vibemux']
  const candidates = []
  for (const localAppDataDir of localAppDataDirs) {
    for (const root of roots) {
      for (const serviceName of WINDOWS_SERVICE_NAMES) {
        candidates.push({
          serviceName,
          envPath: path.join(localAppDataDir, root, 'services', serviceName, 'service-env.json'),
          scheduledTaskName: `\\Wemux\\${serviceName}`,
        })
      }
    }
  }
  return candidates
}

const readServiceEnv = (envPath, readText) => {
  try {
    const parsed = JSON.parse(readText(envPath))
    return {
      workerPath: typeof parsed?.workerPath === 'string' ? parsed.workerPath : '',
      args: Array.isArray(parsed?.args) ? parsed.args.filter((value) => typeof value === 'string') : [],
      env: parsed?.env && typeof parsed.env === 'object' ? parsed.env : {},
    }
  } catch {
    return { workerPath: '', args: [], env: {} }
  }
}

export const resolveDevWorkerLauncher = ({
  repoRoot = defaultRepoRoot,
  env = process.env,
  exists = existsSync,
  platform = process.platform,
} = {}) => {
  const normalizedRoot = String(repoRoot || '').trim()
  if (!normalizedRoot) {
    return null
  }
  const resolvedRoot = path.resolve(normalizedRoot)
  const tsxCli = path.join(resolvedRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const workerEntry = path.join(resolvedRoot, 'apps', 'worker', 'src', 'index.ts')
  if (!exists(path.join(resolvedRoot, 'package.json')) || !exists(tsxCli) || !exists(workerEntry)) {
    return null
  }
  const nodeBinary = env.WEMUX_DEV_NODE_PATH?.trim()
    || env.npm_node_execpath?.trim()
    || (!process.versions?.electron ? process.execPath : '')
  if (!nodeBinary) {
    return null
  }
  const portProfile = normalizeWorkerConsolePortEnvironment(env.WEMUX_DESKTOP_WORKER_ENV || env.WEMUX_WORKER_PORT_PROFILE)
    || 'development'
  const workerPort = normalizePort(env.WEMUX_WORKER_PORT)
    || (portProfile === 'development' ? DEFAULT_DEV_WORKER_PORT : WORKER_CONSOLE_PORT_BASES[portProfile])
  const cloudUrl = env.WEMUX_CLOUD_URL?.trim() || DEFAULT_DEV_SERVER_URL
  const dotenvPath = path.join(resolvedRoot, '.env.development.local')
  const devEnv = {
    NODE_ENV: 'development',
    WEMUX_WORKER_PORT_PROFILE: portProfile,
    WEMUX_WORKER_PORT: String(workerPort),
    WEMUX_CLOUD_URL: cloudUrl,
    WEMUX_WORKER_HOME: env.WEMUX_WORKER_HOME?.trim() || '',
    ...(exists(dotenvPath) ? { DOTENV_CONFIG_PATH: dotenvPath } : {}),
  }
  return {
    command: nodeBinary,
    args: [tsxCli, workerEntry, 'daemon'],
    cwd: resolvedRoot,
    env: devEnv,
    platform,
  }
}

export const pairLocalWorkerWithCode = async ({
  port,
  pairingCode,
  name = os.hostname(),
  fetchImpl = fetch,
  timeoutMs = 10_000,
} = {}) => {
  const normalizedPort = normalizePort(port)
  const normalizedCode = typeof pairingCode === 'string' ? pairingCode.trim() : ''
  if (!normalizedPort) {
    return { ok: false, error: 'local worker port unavailable' }
  }
  if (!normalizedCode) {
    return { ok: false, error: 'pairing code is required' }
  }
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  try {
    const response = await fetchImpl(`http://127.0.0.1:${normalizedPort}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pairingCode: normalizedCode,
        ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
      }),
      ...(signal ? { signal } : {}),
    })
    const text = await response.text()
    let payload = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    }
    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status,
        error: typeof payload?.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : `pair request failed (${response.status})`,
      }
    }
    const config = payload?.config && typeof payload.config === 'object' ? payload.config : null
    const executorId = typeof config?.executorId === 'string'
      ? config.executorId.trim()
      : (typeof payload?.executor?.executorId === 'string' ? payload.executor.executorId.trim() : '')
    return {
      ok: true,
      executorId: executorId || undefined,
      data: payload ?? {},
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const inspectLocalWorkerInstallation = ({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
  cliCandidates = buildWorkerCliCandidates({ platform, env, homedir }),
  serviceCandidates = buildWindowsServiceInstallCandidates({ platform, env, homedir }),
  configPaths = buildWorkerConfigCandidates({ explicitHome: env.WEMUX_WORKER_HOME, homedir }),
  repoRoot = defaultRepoRoot,
  allowDevWorker = true,
} = {}) => {
  const cliPath = cliCandidates.find((candidate) => exists(candidate)) || null
  const serviceInstalls = []
  for (const candidate of serviceCandidates) {
    if (!exists(candidate.envPath)) {
      continue
    }
    serviceInstalls.push({
      ...candidate,
      ...readServiceEnv(candidate.envPath, readText),
    })
  }
  const pairingConfigPaths = [...configPaths]
  for (const install of serviceInstalls) {
    const serviceHome = install.env?.WEMUX_WORKER_HOME || install.env?.VIBEMUX_WORKER_HOME
    if (typeof serviceHome === 'string' && serviceHome.trim()) {
      pairingConfigPaths.push(path.join(serviceHome.trim(), 'node', 'config.json'))
    }
  }
  const pairing = readWorkerPairingState({ configPaths: [...new Set(pairingConfigPaths)], exists, readText })
  const devWorker = allowDevWorker
    ? resolveDevWorkerLauncher({ repoRoot, env, exists, platform })
    : null

  return {
    cliPath,
    serviceInstalls,
    devWorker,
    paired: pairing.paired,
    pairedConfigPath: pairing.configPath,
    executorId: pairing.executorId,
  }
}

/**
 * Pure decision for "should this ensure call start anything".
 * Running workers are never started twice. An installed worker may start even
 * when unpaired so the authenticated desktop shell can pair it automatically
 * through the normal pairing-code flow. Missing installs report not_installed.
 */
export const planLocalWorkerEnsure = ({ running, paired, cliAvailable, serviceInstalled }) => {
  if (running) {
    return { action: 'none', reason: 'already_running' }
  }
  if (!cliAvailable && !serviceInstalled) {
    return { action: 'none', reason: 'not_installed' }
  }
  if (!paired) {
    return { action: 'start', reason: 'pairing_required' }
  }
  return { action: 'start', reason: null }
}

const spawnDetached = ({ command, args, env, spawnImpl = spawn }) => {
  const child = spawnImpl(command, args, {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env,
  })
  child.on?.('error', (error) => {
    console.warn(`[desktop] failed to launch local worker: ${error instanceof Error ? error.message : String(error)}`)
  })
  child.unref?.()
  return child
}

const runCommand = ({ command, args, spawnImpl = spawn, env = process.env }) => new Promise((resolve) => {
  let child
  try {
    child = spawnImpl(command, args, {
      windowsHide: true,
      stdio: 'ignore',
      env,
    })
  } catch (error) {
    resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
    return
  }
  child.once('error', (error) => resolve({ ok: false, error: error.message }))
  child.once('exit', (code) => resolve({ ok: code === 0, code }))
})

const readServiceSupervisorCommand = (install, env = process.env) => {
  const workerPath = install.workerPath?.trim()
  const args = Array.isArray(install.args) ? install.args : []
  const cliArg = args.find((value) => path.isAbsolute(value) && existsSync(value))
  if (!workerPath || !existsSync(workerPath)) {
    return null
  }

  const supervisorArgs = ['service', 'supervisor', '--name', install.serviceName]
  if (/\.(cmd|bat)$/i.test(workerPath)) {
    return {
      command: env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', workerPath, ...supervisorArgs],
    }
  }

  // npm installs store node.exe + absolute cli.mjs; a standalone worker
  // executable stores the executable itself in workerPath.
  if (cliArg && path.basename(workerPath).toLowerCase().startsWith('node')) {
    return {
      command: workerPath,
      args: [cliArg, ...supervisorArgs],
    }
  }
  return {
    command: workerPath,
    args: supervisorArgs,
  }
}

const buildWorkerCliServiceStartArgs = (cliPath) => {
  const baseName = path.basename(cliPath).replace(/\.(cmd|bat|exe)$/i, '').toLowerCase()
  return baseName === 'wemux' ? ['worker', 'service', 'start'] : ['service', 'start']
}

const resolveLocalAppDataFromServiceEnvPath = (serviceEnvPath) => {
  const resolvedPath = path.resolve(serviceEnvPath)
  const serviceDir = path.dirname(resolvedPath)
  const servicesDir = path.dirname(serviceDir)
  const brandDir = path.dirname(servicesDir)
  const localAppDataDir = path.dirname(brandDir)
  if (
    path.basename(resolvedPath).toLowerCase() !== 'service-env.json'
    || path.basename(servicesDir).toLowerCase() !== 'services'
    || !['wemux', 'vibemux'].includes(path.basename(brandDir).toLowerCase())
    || path.basename(localAppDataDir).toLowerCase() !== 'local'
  ) {
    return null
  }
  return localAppDataDir
}

const resolveWindowsServiceRoot = ({
  serviceName,
  sourceEnvPath,
  env = process.env,
  homedir = os.homedir(),
}) => {
  const normalizedName = String(serviceName || '').trim()
  const brand = normalizedName.toLowerCase().startsWith('vibemux') ? 'Vibemux' : 'Wemux'
  const localAppData = resolveLocalAppDataFromServiceEnvPath(sourceEnvPath)
    || env?.LOCALAPPDATA?.trim()
    || path.join(env?.USERPROFILE?.trim() || homedir, 'AppData', 'Local')
  return path.join(localAppData, brand, 'services', normalizedName)
}

const normalizeComparablePath = (filePath) => path.resolve(filePath).toLowerCase()

const syncServiceEnvForCli = ({ install, env = process.env, homedir = os.homedir() }) => {
  const serviceName = install?.serviceName?.trim?.()
  const sourcePath = install?.envPath?.trim?.()
  if (!serviceName || !sourcePath) {
    return
  }
  const targetPath = path.join(resolveWindowsServiceRoot({
    serviceName,
    sourceEnvPath: sourcePath,
    env,
    homedir,
  }), 'service-env.json')
  if (normalizeComparablePath(sourcePath) === normalizeComparablePath(targetPath)) {
    return
  }
  if (!existsSync(sourcePath)) {
    return
  }
  mkdirSync(path.dirname(targetPath), { recursive: true })
  copyFileSync(sourcePath, targetPath)
}

const serviceInstallMatchesEnvironment = (install, environment) => {
  const serviceName = String(install?.serviceName || '').toLowerCase()
  const profile = normalizeWorkerConsolePortEnvironment(install?.env?.profile ?? install?.env?.PROFILE)
  const isPreview = serviceName.includes('preview') || profile === 'preview'
  const isDevelopment = serviceName.includes('-dev') || profile === 'development'
  if (environment === 'preview') {
    return isPreview
  }
  if (environment === 'development') {
    return isDevelopment
  }
  if (environment === 'production') {
    return !isPreview && !isDevelopment
  }
  return false
}

const orderServiceInstallsForEnvironment = (serviceInstalls, environment) => {
  const targetEnvironment = normalizeWorkerConsolePortEnvironment(environment)
  if (!targetEnvironment) {
    return serviceInstalls
  }
  const matching = []
  const fallback = []
  for (const install of serviceInstalls) {
    if (serviceInstallMatchesEnvironment(install, targetEnvironment)) {
      matching.push(install)
    } else {
      fallback.push(install)
    }
  }
  return matching.length > 0 ? [...matching, ...fallback] : serviceInstalls
}

const startViaCli = ({ cliPath, platform, env, spawnImpl }) => {
  const serviceArgs = buildWorkerCliServiceStartArgs(cliPath)
  const isWindowsScript = platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath)
  const command = isWindowsScript ? env.ComSpec || 'cmd.exe' : cliPath
  const args = isWindowsScript
    ? ['/d', '/s', '/c', cliPath, ...serviceArgs]
    : serviceArgs
  return runCommand({ command, args, spawnImpl, env })
}

/**
 * Start an already-installed worker without re-running install. Prefers the
 * existing Windows scheduled task / supervisor, then falls back to the CLI.
 */
export const startLocalWorkerService = async ({
  installation,
  environment,
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
  spawnImpl = spawn,
} = {}) => {
  const errors = []
  const devWorker = installation?.devWorker
  if (devWorker?.command && Array.isArray(devWorker.args) && devWorker.args.length > 0) {
    try {
      spawnDetached({
        command: devWorker.command,
        args: devWorker.args,
        env: { ...process.env, ...env, ...devWorker.env },
        spawnImpl,
      })
      return { started: true, method: 'dev' }
    } catch (error) {
      errors.push(`dev worker: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const serviceInstalls = orderServiceInstallsForEnvironment(
    installation?.serviceInstalls ?? [],
    environment,
  )

  if (platform === 'win32') {
    for (const install of serviceInstalls) {
      if (install.scheduledTaskName) {
        const query = await runCommand({
          command: 'schtasks.exe',
          args: ['/query', '/tn', install.scheduledTaskName],
          spawnImpl,
          env,
        })
        if (query.ok) {
          const run = await runCommand({
            command: 'schtasks.exe',
            args: ['/run', '/tn', install.scheduledTaskName],
            spawnImpl,
            env,
          })
          if (run.ok) {
            return { started: true, method: 'scheduled_task', serviceName: install.serviceName }
          }
          errors.push(`scheduled task ${install.serviceName}: ${run.error || `exit ${run.code}`}`)
        }
      }

      const supervisor = readServiceSupervisorCommand(install, env)
      if (supervisor) {
        try {
          syncServiceEnvForCli({ install, env, homedir })
          spawnDetached({
            command: supervisor.command,
            args: supervisor.args,
            env: { ...process.env, ...install.env, ...env },
            spawnImpl,
          })
          return { started: true, method: 'supervisor', serviceName: install.serviceName }
        } catch (error) {
          errors.push(`supervisor ${install.serviceName}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  if (installation?.cliPath) {
    const result = await startViaCli({
      cliPath: installation.cliPath,
      platform,
      env,
      spawnImpl,
    })
    if (result.ok) {
      return { started: true, method: 'cli', cliPath: installation.cliPath }
    }
    errors.push(`cli ${installation.cliPath}: ${result.error || `exit ${result.code}`}`)
  }

  return {
    started: false,
    method: null,
    error: errors.join('; ') || 'no installed worker launcher found',
  }
}

const buildWorkerStatus = ({
  probe,
  installation,
  reason,
  startedBy = null,
  error = null,
}) => ({
  running: Boolean(probe?.running),
  online: Boolean(probe?.running),
  host: probe?.host ?? WORKER_HOST,
  port: probe?.port ?? null,
  environment: probe?.environment ?? null,
  reason,
  installed: Boolean(installation?.cliPath || installation?.devWorker || installation?.serviceInstalls?.length),
  paired: Boolean(installation?.paired),
  cliPath: installation?.cliPath ?? null,
  serviceNames: (installation?.serviceInstalls ?? []).map((install) => install.serviceName),
  pairedConfigPath: installation?.pairedConfigPath ?? null,
  executorId: installation?.executorId ?? null,
  startedBy,
  error,
  checkedAtMs: Date.now(),
})

/**
 * Probe first, then start only when the worker is installed, paired, and not
 * already running. Never throws for expected offline states.
 */
export const ensureLocalWorker = async ({
  environment = resolveDesktopWorkerEnvironment(),
  host = WORKER_HOST,
  candidates = buildWorkerPortProbeCandidates({ environment }),
  probe,
  installationLoader = inspectLocalWorkerInstallation,
  start = startLocalWorkerService,
  attempts = DEFAULT_START_ATTEMPTS,
  intervalMs = DEFAULT_START_INTERVAL_MS,
  sleepImpl = sleep,
  platform = process.platform,
  workerEnv = {},
} = {}) => {
  const probeOnce = probe ?? (() => probeWorker({ candidates, host }))
  let installation
  try {
    installation = installationLoader()
  } catch (error) {
    installation = { cliPath: null, serviceInstalls: [], devWorker: null, paired: false, pairedConfigPath: null, executorId: null }
  }

  let initial
  try {
    initial = await probeOnce()
  } catch (error) {
    return buildWorkerStatus({
      probe: { running: false, host, port: candidates[0]?.port ?? null, environment: candidates[0]?.environment ?? null },
      installation,
      reason: 'start_failed',
      error: error instanceof Error ? error.message : String(error),
    })
  }

  if (initial.running) {
    return buildWorkerStatus({ probe: initial, installation, reason: 'already_running' })
  }

  const plan = planLocalWorkerEnsure({
    running: false,
    paired: installation.paired,
    cliAvailable: Boolean(installation.cliPath || installation.devWorker),
    serviceInstalled: (installation.serviceInstalls ?? []).length > 0,
  })
  if (plan.action !== 'start') {
    return buildWorkerStatus({ probe: initial, installation, reason: plan.reason })
  }

  let startResult
  try {
    const mergedEnv = { ...process.env, ...workerEnv }
    startResult = await start({ installation, environment, platform, env: mergedEnv })
  } catch (error) {
    startResult = { started: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!startResult?.started) {
    return buildWorkerStatus({
      probe: initial,
      installation,
      reason: 'start_failed',
      error: startResult?.error ?? 'worker start failed',
    })
  }

  const totalAttempts = Math.max(1, Math.floor(attempts))
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    if (intervalMs > 0) {
      await sleepImpl(intervalMs)
    }
    let next
    try {
      next = await probeOnce()
    } catch {
      continue
    }
    if (next.running) {
      return buildWorkerStatus({
        probe: next,
        installation,
        reason: 'started',
        startedBy: startResult.method ?? null,
      })
    }
  }

  return buildWorkerStatus({
    probe: initial,
    installation,
    reason: 'start_failed',
    startedBy: startResult.method ?? null,
    error: 'worker did not become reachable after start',
  })
}
