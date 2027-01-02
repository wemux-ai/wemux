// [INPUT]: Desktop packaging environment, main-owned control-plane config, local worker console ports, installed worker CLI/service state, and pairing config.
// [OUTPUT]: Channel-filtered port candidates, TCP probe results, ensure decisions, main-bound first-run installer (official `/install/worker.sh` / `/install.ps1`, redirect-refusing, channel-checked, sanitized errors) that forwards the packaged macOS sidecar env, local worker start/stop strategies that persist/repair the launchd sidecar path, managed service ownership resolution, and a status snapshot with a reason.
// [POS]: Electron main-process bridge to the user-installed local worker; keeps desktop free of worker runtime implementation details, never lets renderer input choose the installer origin, and never treats a preview worker as the production install.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  arch = process.arch,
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
    if (arch === 'arm64' || arch === 'x64') {
      candidates.push(path.resolve(desktopRoot, '../worker/native/host-darwin/build', arch, HOST_NATIVE_BINARY_NAME))
    }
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

const WORKER_CLI_NAMES_BY_ENVIRONMENT = {
  development: WORKER_CLI_NAMES,
  preview: ['wemux-worker-preview', 'vibemux-worker-preview'],
  production: ['wemux-worker', 'vibemux-worker'],
}

const WINDOWS_SERVICE_NAMES_BY_ENVIRONMENT = {
  development: WINDOWS_SERVICE_NAMES,
  preview: ['wemux-worker-preview', 'vibemux-worker-preview'],
  production: ['vibemux-worker', 'wemux-worker'],
}

export const resolveWorkerInstallerChannelFromPackageName = (packageName) => {
  const name = String(packageName || '').trim()
  if (name === 'wemux-worker-preview' || name === 'vibemux-worker-preview') {
    return 'preview'
  }
  if (name === 'wemux-worker' || name === 'vibemux-worker') {
    return 'production'
  }
  return null
}

export const resolveDesktopInstallerChannel = (environment) => (
  environment === 'preview' ? 'preview' : 'production'
)

const normalizeInspectEnvironment = (environment) => (
  WORKER_ENVIRONMENTS.includes(environment) ? environment : undefined
)

const cliNameMatchesEnvironment = (cliPath, environment) => {
  const target = normalizeInspectEnvironment(environment)
  if (!target || target === 'development') {
    return true
  }
  const baseName = path.basename(String(cliPath || '')).replace(/\.(cmd|bat|exe)$/i, '').toLowerCase()
  if (!baseName || baseName === 'wemux') {
    return false
  }
  const isPreview = baseName.includes('preview')
  return target === 'preview' ? isPreview : !isPreview
}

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

const resolveWorkerHomeProfileEnvironment = (homePath) => {
  const base = String(homePath || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.toLowerCase() || ''
  for (const candidateEnvironment of WORKER_ENVIRONMENTS) {
    const suffix = WORKER_PROFILE_SUFFIXES[candidateEnvironment]
    if (base === `.wemux${suffix}` || base === `.vibemux${suffix}`) {
      return candidateEnvironment
    }
  }
  return null
}

export const buildWorkerHomeCandidates = ({
  explicitHome,
  homedir = os.homedir(),
  environment,
} = {}) => {
  const targetEnvironment = normalizeInspectEnvironment(environment)
  const configuredHome = explicitHome?.trim()
  if (configuredHome) {
    const resolvedHome = path.resolve(configuredHome.replace(/^~(?=$|[\\/])/, homedir))
    // An explicit home that clearly belongs to another profile (for example
    // WEMUX_WORKER_HOME=~/.wemux-dev inherited from a dev shell by the packaged
    // production app) must never leak that profile's pairing state into this
    // environment. Fall through to the current environment's own homes.
    const homeEnvironment = resolveWorkerHomeProfileEnvironment(resolvedHome)
    if (!homeEnvironment || !targetEnvironment || homeEnvironment === targetEnvironment) {
      return [resolvedHome]
    }
  }

  const homes = []
  const environments = targetEnvironment
    ? [targetEnvironment]
    : WORKER_ENVIRONMENTS
  for (const candidateEnvironment of environments) {
    const suffix = WORKER_PROFILE_SUFFIXES[candidateEnvironment]
    homes.push(path.join(homedir, `.wemux${suffix}`))
    homes.push(path.join(homedir, `.vibemux${suffix}`))
  }
  return [...new Set(homes)]
}

export const buildWorkerConfigCandidates = (options = {}) => {
  return buildWorkerHomeCandidates(options).map((home) => path.join(home, 'node', 'config.json'))
}

export const resolveDesktopInspectEnvironment = ({
  env = process.env,
  isPackaged = false,
} = {}) => resolveDesktopWorkerEnvironment({
  isPackaged,
  explicitEnvironment: env.WEMUX_DESKTOP_WORKER_ENV || env.WEMUX_WORKER_PORT_PROFILE,
  releaseChannel: env.WEMUX_DESKTOP_RELEASE_CHANNEL,
  nodeEnv: env.NODE_ENV,
})

export const readWorkerPairingState = ({
  configPaths,
  environment = 'production',
  explicitHome,
  homedir = os.homedir(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
} = {}) => {
  // Pairing config is strictly per environment. Without explicit paths, only
  // the requested environment's (default: production) profile homes are read;
  // scanning every profile would let ~/.wemux-dev mark production as paired.
  const resolvedConfigPaths = configPaths ?? buildWorkerConfigCandidates({
    explicitHome,
    homedir,
    environment: normalizeInspectEnvironment(environment) || 'production',
  })
  let firstUnpaired = null
  for (const configPath of resolvedConfigPaths) {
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
  environment,
} = {}) => {
  const directories = []
  const inspectEnvironment = normalizeInspectEnvironment(environment)
  // Prefer the current environment's own install directory so a current
  // channel binary (e.g. ~/.wemux-worker/bin/wemux-worker) wins over legacy
  // vibemux-worker shims that happen to sit earlier on PATH.
  if (inspectEnvironment === 'preview') {
    directories.push(path.join(homedir, '.wemux-preview-worker', 'bin'))
  } else if (inspectEnvironment === 'production') {
    directories.push(path.join(homedir, '.wemux-worker', 'bin'))
  }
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

  if (!inspectEnvironment || inspectEnvironment === 'development') {
    directories.push(
      path.join(homedir, '.wemux-worker', 'bin'),
      path.join(homedir, '.wemux-preview-worker', 'bin'),
    )
  }

  const cliNames = inspectEnvironment
    ? (WORKER_CLI_NAMES_BY_ENVIRONMENT[inspectEnvironment] || WORKER_CLI_NAMES)
    : WORKER_CLI_NAMES
  const extensions = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : ['']
  const candidates = []
  for (const directory of new Set(directories)) {
    for (const name of cliNames) {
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
  environment,
} = {}) => {
  if (platform !== 'win32') {
    return []
  }

  const localAppData = env.LOCALAPPDATA?.trim() || path.join(homedir, 'AppData', 'Local')
  const localAppDataDirs = [...new Set([localAppData, path.join(homedir, 'AppData', 'Local')])]
  const roots = ['Wemux', 'Vibemux']
  const inspectEnvironment = normalizeInspectEnvironment(environment)
  const serviceNames = inspectEnvironment
    ? (WINDOWS_SERVICE_NAMES_BY_ENVIRONMENT[inspectEnvironment] || WINDOWS_SERVICE_NAMES)
    : WINDOWS_SERVICE_NAMES
  const candidates = []
  for (const localAppDataDir of localAppDataDirs) {
    for (const root of roots) {
      for (const serviceName of serviceNames) {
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

export const buildMacosServiceInstallCandidates = ({
  platform = process.platform,
  homedir = os.homedir(),
  environment,
} = {}) => {
  if (platform !== 'darwin') {
    return []
  }
  const inspectEnvironment = normalizeInspectEnvironment(environment)
  const serviceNames = inspectEnvironment
    ? (WINDOWS_SERVICE_NAMES_BY_ENVIRONMENT[inspectEnvironment] || WINDOWS_SERVICE_NAMES)
    : WINDOWS_SERVICE_NAMES
  return serviceNames.map((serviceName) => ({
    serviceName,
    format: 'plist',
    label: `com.wemux.${serviceName}`,
    envPath: path.join(homedir, 'Library', 'LaunchAgents', `com.wemux.${serviceName}.plist`),
  }))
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

export const parseMacosServicePlistEnv = (text) => {
  const env = {}
  const keyValues = String(text || '').matchAll(/<key>\s*([^<]+?)\s*<\/key>\s*<string>([^<]*)<\/string>/g)
  for (const match of keyValues) {
    const key = match[1]?.trim()
    if (!key || !/^(WEMUX_|VIBEMUX_|PROFILE$)/.test(key)) {
      continue
    }
    env[key] = match[2] ?? ''
  }
  return env
}

export const HOST_NATIVE_BINARY_ENV = 'WEMUX_HOST_NATIVE_BINARY'

const MACOS_PLIST_ENV_BLOCK = /(<key>\s*EnvironmentVariables\s*<\/key>\s*<dict>)([\s\S]*?)(\s*<\/dict>)/

const escapePlistString = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;')

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Persist one environment variable into a launchd plist's
 * EnvironmentVariables dict while leaving every other key untouched.
 * Returns null when the plist has no flat EnvironmentVariables dict.
 */
export const patchMacosServicePlistEnv = (text, updates = {}) => {
  const source = String(text || '')
  const match = source.match(MACOS_PLIST_ENV_BLOCK)
  if (!match) {
    return null
  }
  let body = match[2]
  let changed = false
  for (const [key, rawValue] of Object.entries(updates)) {
    const value = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (!key || !value) {
      continue
    }
    const entryPattern = new RegExp(`(<key>\\s*${escapeRegExp(key)}\\s*</key>\\s*)<string>[^<]*</string>`)
    if (entryPattern.test(body)) {
      const nextBody = body.replace(entryPattern, (_, prefix) => `${prefix}<string>${escapePlistString(value)}</string>`)
      if (nextBody !== body) {
        body = nextBody
        changed = true
      }
      continue
    }
    const indent = '        '
    const separator = body.endsWith('\n') || body === '' ? '' : '\n'
    body = `${body}${separator}${indent}<key>${escapePlistString(key)}</key>\n${indent}<string>${escapePlistString(value)}</string>`
    changed = true
  }
  if (!changed) {
    return { text: source, changed: false }
  }
  const next = source.replace(MACOS_PLIST_ENV_BLOCK, (_, open, _body, close) => `${open}${body}${close}`)
  return { text: next, changed: next !== source }
}

/**
 * Keep the installed macOS worker's LaunchAgent pointed at the desktop app's
 * packaged sidecar. launchd starts the worker from this plist, so an env var
 * injected only into a spawned child (or only into the installer process)
 * never reaches an already-installed worker.
 */
export const syncMacosServiceHostNativeEnv = ({
  envPath,
  binaryPath,
  platform = process.platform,
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
  writeText = (filePath, text) => writeFileSync(filePath, text, 'utf8'),
} = {}) => {
  if (platform !== 'darwin') {
    return { changed: false }
  }
  const desired = typeof binaryPath === 'string' ? binaryPath.trim() : ''
  if (!envPath || !desired || !exists(envPath)) {
    return { changed: false }
  }
  let text
  try {
    text = readText(envPath)
  } catch {
    return { changed: false, error: 'plist_read_failed' }
  }
  if (parseMacosServicePlistEnv(text)[HOST_NATIVE_BINARY_ENV] === desired) {
    return { changed: false }
  }
  const patched = patchMacosServicePlistEnv(text, { [HOST_NATIVE_BINARY_ENV]: desired })
  if (!patched?.changed) {
    return { changed: false, error: patched ? 'plist_env_unchanged' : 'plist_env_unavailable' }
  }
  if (parseMacosServicePlistEnv(patched.text)[HOST_NATIVE_BINARY_ENV] !== desired) {
    return { changed: false, error: 'plist_env_verify_failed' }
  }
  try {
    writeText(envPath, patched.text)
  } catch {
    return { changed: false, error: 'plist_write_failed' }
  }
  return { changed: true }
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
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const resolvedRoot = pathApi.resolve(normalizedRoot)
  const tsxCli = pathApi.join(resolvedRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const workerEntry = pathApi.join(resolvedRoot, 'apps', 'worker', 'src', 'index.ts')
  if (!exists(pathApi.join(resolvedRoot, 'package.json')) || !exists(tsxCli) || !exists(workerEntry)) {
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
  const dotenvPath = pathApi.join(resolvedRoot, '.env.development.local')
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

const WORKER_INSTALL_SCRIPT_MAX_BYTES = 2_000_000
const WORKER_INSTALL_TIMEOUT_MS = 6 * 60_000
const LOOPBACK_INSTALL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
export const OFFICIAL_CONTROL_PLANE_ORIGIN = 'https://wemux.ai'
export const DEV_CONTROL_PLANE_ORIGIN = 'http://127.0.0.1:8989'
export const DESKTOP_CONTROL_PLANE_URL_ENV = 'WEMUX_DESKTOP_CONTROL_PLANE_URL'

/**
 * The first-run installer downloads the official worker install script from
 * the control-plane origin and runs it with the one-time pairing code. Only
 * HTTPS origins (or loopback HTTP for isolated development) are accepted and
 * arguments are passed as an argv array, never through a shell string.
 */
export const validateWorkerInstallServerUrl = (value) => {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.protocol === 'https:') return url.origin
  if (url.protocol === 'http:' && LOOPBACK_INSTALL_HOSTS.has(url.hostname)) return url.origin
  return null
}

export const isValidPairingCode = (value) => /^[A-Za-z0-9_-]{4,64}$/.test(typeof value === 'string' ? value.trim() : '')

/**
 * Main-owned installer origin. The renderer never supplies this URL: the main
 * process binds it to its configured control plane (explicit launcher env,
 * configured remote frontend origin, or the official/dev default). An invalid
 * explicit value fails closed instead of silently falling back elsewhere.
 */
export const resolveDesktopControlPlaneOrigin = ({
  env = process.env,
  isPackaged = false,
  remoteOrigin = '',
} = {}) => {
  const explicit = typeof env?.[DESKTOP_CONTROL_PLANE_URL_ENV] === 'string'
    ? env[DESKTOP_CONTROL_PLANE_URL_ENV].trim()
    : ''
  if (explicit) {
    return validateWorkerInstallServerUrl(explicit)
  }
  if (typeof remoteOrigin === 'string' && remoteOrigin.trim()) {
    return validateWorkerInstallServerUrl(remoteOrigin)
  }
  if (!isPackaged) {
    const devCloudUrl = typeof env?.WEMUX_CLOUD_URL === 'string' ? env.WEMUX_CLOUD_URL.trim() : ''
    if (devCloudUrl) {
      return validateWorkerInstallServerUrl(devCloudUrl)
    }
    return DEV_CONTROL_PLANE_ORIGIN
  }
  return OFFICIAL_CONTROL_PLANE_ORIGIN
}

/**
 * IPC request gate for `install_local_worker`: pairing code only from the
 * renderer, origin only from the main-owned control plane.
 */
export const buildMainBoundInstallRequest = ({ rendererArgs, controlPlaneOrigin } = {}) => {
  if (rendererArgs && typeof rendererArgs === 'object' && Object.prototype.hasOwnProperty.call(rendererArgs, 'serverUrl')) {
    return { ok: false, error: 'install_source_main_bound' }
  }
  const pairingCode = typeof rendererArgs?.pairingCode === 'string' ? rendererArgs.pairingCode.trim() : ''
  if (!isValidPairingCode(pairingCode)) {
    return { ok: false, error: 'invalid pairing code' }
  }
  const serverUrl = validateWorkerInstallServerUrl(controlPlaneOrigin)
  if (!serverUrl) {
    return { ok: false, error: 'control_plane_not_configured' }
  }
  return { ok: true, serverUrl, pairingCode }
}

/**
 * The official Unix installer is `/install/worker.sh` (full script with
 * `--pairing-code/--server-url/--name`). `/install` is only a short bootstrap
 * that downloads `worker.sh` without accepting those flags, so it is rejected.
 * Windows `/install.ps1` is already the full parameterized script.
 */
export const resolveWorkerInstallScriptUrl = (serverUrl, platform = process.platform) => {
  const baseUrl = validateWorkerInstallServerUrl(serverUrl)
  if (!baseUrl) return null
  return new URL(platform === 'win32' ? '/install.ps1' : '/install/worker.sh', baseUrl).toString()
}

export const isOfficialWorkerInstallScript = (script, { platform = process.platform } = {}) => {
  if (typeof script !== 'string' || !script) return false
  if (platform === 'win32') {
    return script.includes('param(')
      && script.includes('[string]$PairingCode')
      && script.includes('[string]$ServerUrl')
      && script.includes('$manifestUrl = "$ServerUrl/install/worker/manifest.json"')
      && script.includes('connect --pairing-code $PairingCode --server-url $ServerUrl')
      && script.includes('service install --name $ServiceName')
  }
  return script.startsWith('#!/usr/bin/env bash')
    && script.includes('set -euo pipefail')
    && /(^|\n)\s*--pairing-code\)/.test(script)
    && /(^|\n)\s*--server-url\)/.test(script)
    && /(^|\n)\s*--name\)/.test(script)
    && script.includes('PAIRING_CODE=""')
    && script.includes('connect --pairing-code "$PAIRING_CODE" --server-url "$SERVER_URL"')
    && script.includes('$SERVER_URL/install/worker/manifest.json')
    && script.includes('WORKER_WRAPPER')
}

const runCommandCaptured = ({ command, args, spawnImpl = spawn, env = process.env, timeoutMs = WORKER_INSTALL_TIMEOUT_MS } = {}) => new Promise((resolve) => {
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
    child = spawnImpl(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
  } catch {
    finish({ ok: false, error: 'installer_spawn_failed', code: null })
    return
  }
  // Drain output so the installer never blocks on a full pipe, but never
  // surface it in results/logs: it can contain local paths or pairing data.
  child.stdout?.resume?.()
  child.stderr?.resume?.()
  child.stdout?.on?.('data', () => {})
  child.stderr?.on?.('data', () => {})
  child.once?.('error', () => finish({ ok: false, error: 'installer_spawn_failed', code: null }))
  child.once?.('exit', (code, signal) => finish({ ok: code === 0, code, signal: signal ?? null }))
  if (timeoutMs > 0) {
    // Keep this timeout ref'd while the installer is pending: an unref'd timer
    // lets the event loop drain early and leaves the promise (and caller's
    // cleanup) unresolved. finish() clears it on exit/error/timeout.
    timer = setTimeout(() => {
      try { child.kill?.() } catch {}
      finish({ ok: false, error: 'installer_timeout', code: null })
    }, timeoutMs)
  }
})

const fetchWorkerInstallerManifest = async ({ baseUrl, fetchImpl }) => {
  const manifestUrl = new URL('/install/worker/manifest.json', baseUrl).toString()
  const response = await fetchImpl(manifestUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.type === 'opaqueredirect' || response.redirected || (response.status >= 300 && response.status < 400)) {
    return { ok: false, error: 'installer_redirect_rejected', manifestUrl }
  }
  if (!response.ok) {
    return { ok: false, error: 'installer_http_error', statusCode: response.status, manifestUrl }
  }
  const responseUrl = typeof response.url === 'string' ? response.url.trim() : ''
  if (responseUrl && validateWorkerInstallServerUrl(responseUrl) !== baseUrl) {
    return { ok: false, error: 'installer_redirect_rejected', manifestUrl }
  }
  try {
    const manifest = JSON.parse(await response.text())
    return { ok: true, manifest, manifestUrl }
  } catch {
    return { ok: false, error: 'installer_manifest_invalid', manifestUrl }
  }
}

export const installLocalWorker = async ({
  serverUrl,
  pairingCode,
  name = '',
  platform = process.platform,
  fetchImpl = fetch,
  spawnImpl = spawn,
  tmpdir = os.tmpdir(),
  env = process.env,
  // The official installer runs `<worker> service install`, which persists an
  // allowlist of the installer environment into the launchd plist / Windows
  // service manifest. Pass the packaged sidecar path here so installed
  // workers keep it after launchd takes over.
  workerEnv = {},
  timeoutMs = WORKER_INSTALL_TIMEOUT_MS,
  mkdtempImpl = mkdtempSync,
  writeFileImpl = writeFileSync,
  rmImpl = rmSync,
  expectedChannel,
  environment,
} = {}) => {
  const baseUrl = validateWorkerInstallServerUrl(serverUrl)
  if (!baseUrl) {
    return { ok: false, error: 'invalid install server url' }
  }
  const code = typeof pairingCode === 'string' ? pairingCode.trim() : ''
  if (!isValidPairingCode(code)) {
    return { ok: false, error: 'invalid pairing code' }
  }
  const isWindows = platform === 'win32'
  const scriptUrl = resolveWorkerInstallScriptUrl(baseUrl, platform)
  let script
  try {
    const response = await fetchImpl(scriptUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'text/plain' },
      signal: AbortSignal.timeout(30_000),
    })
    if (response.type === 'opaqueredirect' || response.redirected || (response.status >= 300 && response.status < 400)) {
      return { ok: false, error: 'installer_redirect_rejected', scriptUrl }
    }
    if (!response.ok) {
      return { ok: false, error: 'installer_http_error', statusCode: response.status, scriptUrl }
    }
    const responseUrl = typeof response.url === 'string' ? response.url.trim() : ''
    if (responseUrl && validateWorkerInstallServerUrl(responseUrl) !== baseUrl) {
      return { ok: false, error: 'installer_redirect_rejected', scriptUrl }
    }
    const contentType = typeof response.headers?.get === 'function' ? (response.headers.get('content-type') || '').toLowerCase() : ''
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      return { ok: false, error: 'installer_script_invalid', scriptUrl }
    }
    script = await response.text()
  } catch (error) {
    const errorName = error && typeof error === 'object' && 'name' in error ? String(error.name) : ''
    return {
      ok: false,
      error: errorName === 'TimeoutError' || errorName === 'AbortError' ? 'installer_download_timeout' : 'installer_download_failed',
      scriptUrl,
    }
  }
  if (!script || script.length > WORKER_INSTALL_SCRIPT_MAX_BYTES) {
    return { ok: false, error: 'installer_script_invalid', scriptUrl }
  }
  if (!isOfficialWorkerInstallScript(script, { platform })) {
    return { ok: false, error: 'installer_script_invalid', scriptUrl }
  }

  const resolvedExpectedChannel = expectedChannel
    || resolveDesktopInstallerChannel(environment || resolveDesktopWorkerEnvironment({
      explicitEnvironment: env.WEMUX_DESKTOP_WORKER_ENV || env.WEMUX_WORKER_PORT_PROFILE,
      releaseChannel: env.WEMUX_DESKTOP_RELEASE_CHANNEL,
      nodeEnv: env.NODE_ENV,
    }))
  let manifestResult
  try {
    manifestResult = await fetchWorkerInstallerManifest({ baseUrl, fetchImpl })
  } catch (error) {
    const errorName = error && typeof error === 'object' && 'name' in error ? String(error.name) : ''
    return {
      ok: false,
      error: errorName === 'TimeoutError' || errorName === 'AbortError' ? 'installer_download_timeout' : 'installer_download_failed',
      scriptUrl,
    }
  }
  if (!manifestResult.ok) {
    return { ...manifestResult, scriptUrl }
  }
  const manifestChannel = resolveWorkerInstallerChannelFromPackageName(manifestResult.manifest?.packageName)
  if (!manifestChannel || manifestChannel !== resolvedExpectedChannel) {
    return {
      ok: false,
      error: 'installer_channel_mismatch',
      expectedChannel: resolvedExpectedChannel,
      actualChannel: manifestChannel,
      scriptUrl,
    }
  }

  let tempDir = null
  try {
    tempDir = mkdtempImpl(path.join(tmpdir, 'wemux-worker-install-'))
    const scriptPath = path.join(tempDir, isWindows ? 'install.ps1' : 'install.sh')
    writeFileImpl(scriptPath, script, { mode: 0o600 })
    const workerName = typeof name === 'string' ? name.trim() : ''
    const command = isWindows ? 'powershell.exe' : '/bin/bash'
    const args = isWindows
      ? [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
          '-PairingCode', code, '-ServerUrl', baseUrl,
          ...(workerName ? ['-WorkerName', workerName] : []),
        ]
      : [
          scriptPath, '--pairing-code', code, '--server-url', baseUrl,
          ...(workerName ? ['--name', workerName] : []),
        ]
    const result = await runCommandCaptured({ command, args, spawnImpl, env: { ...env, ...workerEnv }, timeoutMs })
    if (!result.ok) {
      return {
        ok: false,
        error: result.error || 'installer_exit_nonzero',
        exitCode: result.code ?? null,
        scriptUrl,
      }
    }
    return { ok: true, exitCode: result.code ?? 0, scriptUrl }
  } catch {
    return { ok: false, error: 'installer_failed', scriptUrl }
  } finally {
    if (tempDir) {
      try { rmImpl(tempDir, { recursive: true, force: true }) } catch {}
    }
  }
}

export const inspectLocalWorkerInstallation = ({
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8'),
  environment,
  cliCandidates,
  serviceCandidates,
  configPaths,
  repoRoot = defaultRepoRoot,
  allowDevWorker = true,
} = {}) => {
  const inspectEnvironment = normalizeInspectEnvironment(environment)
  const resolvedCliCandidates = cliCandidates ?? buildWorkerCliCandidates({
    platform,
    env,
    homedir,
    environment: inspectEnvironment,
  })
  const resolvedServiceCandidates = serviceCandidates ?? (platform === 'darwin'
    ? buildMacosServiceInstallCandidates({ platform, homedir, environment: inspectEnvironment })
    : buildWindowsServiceInstallCandidates({ platform, env, homedir, environment: inspectEnvironment }))
  const resolvedConfigPaths = configPaths ?? buildWorkerConfigCandidates({
    explicitHome: env.WEMUX_WORKER_HOME,
    homedir,
    environment: inspectEnvironment,
  })
  const cliPathCandidate = resolvedCliCandidates.find((candidate) => exists(candidate) && cliNameMatchesEnvironment(candidate, inspectEnvironment)) || null
  const serviceInstalls = []
  for (const candidate of resolvedServiceCandidates) {
    if (!exists(candidate.envPath)) {
      continue
    }
    const parsed = candidate.format === 'plist'
      ? { workerPath: '', args: [], env: parseMacosServicePlistEnv(readText(candidate.envPath)) }
      : readServiceEnv(candidate.envPath, readText)
    const install = {
      ...candidate,
      ...parsed,
    }
    if (inspectEnvironment && inspectEnvironment !== 'development' && !serviceInstallMatchesEnvironment(install, inspectEnvironment)) {
      continue
    }
    serviceInstalls.push(install)
  }
  // On macOS/Windows the desktop starts a worker through its registered
  // service (launchd plist / scheduled task or service manifest). A CLI shim
  // without a matching registration — for example a stale legacy
  // vibemux-worker whose LaunchAgent was removed — only exits 1 on
  // `service start`. Report it as not ready so first-run install/repair runs
  // instead of skipping it and failing.
  const requiresRegisteredService = (platform === 'darwin' || platform === 'win32')
    && Boolean(inspectEnvironment)
    && inspectEnvironment !== 'development'
  const cliPath = cliPathCandidate && (serviceInstalls.length > 0 || !requiresRegisteredService)
    ? cliPathCandidate
    : null
  const pairingConfigPaths = [...resolvedConfigPaths]
  for (const install of serviceInstalls) {
    const serviceHome = install.env?.WEMUX_WORKER_HOME || install.env?.VIBEMUX_WORKER_HOME
    if (typeof serviceHome === 'string' && serviceHome.trim()) {
      pairingConfigPaths.push(path.join(serviceHome.trim(), 'node', 'config.json'))
    }
  }
  const pairing = readWorkerPairingState({ configPaths: [...new Set(pairingConfigPaths)], exists, readText })
  const devWorker = allowDevWorker && (!inspectEnvironment || inspectEnvironment === 'development')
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

const runCommand = ({ command, args, spawnImpl = spawn, env = process.env, timeoutMs = 0 }) => new Promise((resolve) => {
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
    child = spawnImpl(command, args, {
      windowsHide: true,
      stdio: 'ignore',
      env,
    })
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
        // Best-effort termination; result is a timeout either way.
      }
      finish({ ok: false, error: 'command_timeout' })
    }, timeoutMs)
    timer.unref?.()
  }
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
  const profile = normalizeWorkerConsolePortEnvironment(
    install?.env?.profile
      ?? install?.env?.PROFILE
      ?? install?.env?.WEMUX_WORKER_PORT_PROFILE,
  )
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

const comparableFsPath = (value) => {
  if (typeof value !== 'string' || !value.trim()) return ''
  return path.resolve(value.trim()).replace(/[\\/]+$/, '').toLowerCase()
}

const serviceInstallHome = (install) => (
  install?.env?.WEMUX_WORKER_HOME || install?.env?.VIBEMUX_WORKER_HOME || ''
)

/**
 * Resolve exactly one app-managed installed worker service for the current
 * desktop profile. Only an environment-matching manifest (and explicit
 * WEMUX_WORKER_HOME match when configured) can be targeted by stop/restart;
 * ambiguous or unrelated installs return null so callers stay conservative.
 */
export const resolveManagedServiceInstall = ({
  installation,
  environment,
  env = process.env,
  homedir = os.homedir(),
} = {}) => {
  const installs = Array.isArray(installation?.serviceInstalls) ? installation.serviceInstalls : []
  const explicitHome = env?.WEMUX_WORKER_HOME?.trim()
  const normalizedExplicitHome = explicitHome
    ? comparableFsPath(normalizeUserPath(explicitHome, homedir))
    : ''
  const matches = installs.filter((install) => {
    if (!serviceInstallMatchesEnvironment(install, environment)) {
      return false
    }
    if (!normalizedExplicitHome) {
      return true
    }
    return comparableFsPath(serviceInstallHome(install)) === normalizedExplicitHome
  })
  return matches[0] ?? null
}

const normalizeUserPath = (value, homedir = os.homedir()) => (
  String(value).trim().replace(/^~(?=$|[\\/])/, homedir)
)

const buildWorkerCliServiceActionArgs = (cliPath, action, serviceName) => {
  const normalizedPath = String(cliPath || '').replace(/\\/g, '/')
  const baseName = normalizedPath
    .slice(normalizedPath.lastIndexOf('/') + 1)
    .replace(/\.(cmd|bat|exe)$/i, '')
    .toLowerCase()
  const args = baseName === 'wemux' ? ['worker', 'service', action] : ['service', action]
  if (serviceName) {
    args.push('--name', serviceName)
  }
  return args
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

export const resolveServiceStopCommand = ({
  installation,
  install,
  platform = process.platform,
  env = process.env,
  fileExists = existsSync,
} = {}) => {
  const serviceName = install?.serviceName?.trim()
  if (!serviceName) {
    return null
  }
  const cliCandidates = [
    installation?.cliPath,
    install?.workerPath && /\.(cmd|bat|exe)$/i.test(install.workerPath) ? install.workerPath : null,
  ].filter((value) => typeof value === 'string' && value.trim())
  for (const cliPath of cliCandidates) {
    const args = buildWorkerCliServiceActionArgs(cliPath, 'stop', serviceName)
    const isWindowsScript = platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath)
    return {
      command: isWindowsScript ? env.ComSpec || 'cmd.exe' : cliPath,
      args: isWindowsScript ? ['/d', '/s', '/c', cliPath, ...args] : args,
    }
  }
  const workerPath = install?.workerPath?.trim()
  const workerArgs = Array.isArray(install?.args) ? install.args : []
  const cliScript = workerArgs.find((value) => typeof value === 'string' && /\.(mjs|cjs|js)$/i.test(value) && fileExists(value))
  if (workerPath && cliScript && fileExists(workerPath)) {
    return {
      command: workerPath,
      args: [cliScript, ...buildWorkerCliServiceActionArgs(cliScript, 'stop', serviceName)],
    }
  }
  if (platform === 'darwin' && install?.format === 'plist') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    return {
      command: 'launchctl',
      args: ['bootout', `gui/${uid}/${install.label || `com.wemux.${serviceName}`}`],
    }
  }
  return null
}

export const stopLocalWorkerService = async ({
  installation,
  install,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  timeoutMs = 30_000,
} = {}) => {
  const command = resolveServiceStopCommand({ installation, install, platform, env })
  if (!command) {
    return { ok: false, error: 'no app-managed service stop command available' }
  }
  const result = await runCommand({
    command: command.command,
    args: command.args,
    spawnImpl,
    env,
    timeoutMs,
  })
  return {
    ok: result.ok,
    code: result.code,
    error: result.error,
    command: command.command,
    serviceName: install?.serviceName ?? null,
  }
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
      const child = spawnDetached({
        command: devWorker.command,
        args: devWorker.args,
        env: { ...process.env, ...env, ...devWorker.env },
        spawnImpl,
      })
      const pid = Number.isInteger(child?.pid) && child.pid > 0 ? child.pid : null
      return { started: true, method: 'dev', ...(pid ? { pid } : {}) }
    } catch (error) {
      errors.push(`dev worker: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const serviceInstalls = environment
    ? (installation?.serviceInstalls ?? []).filter((install) => serviceInstallMatchesEnvironment(install, environment))
    : (installation?.serviceInstalls ?? [])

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

  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0
    for (const install of serviceInstalls) {
      if (install.format !== 'plist' || !install.label || !install.envPath) {
        continue
      }
      const target = `gui/${uid}/${install.label}`
      const synced = syncMacosServiceHostNativeEnv({
        envPath: install.envPath,
        binaryPath: env[HOST_NATIVE_BINARY_ENV],
        platform,
      })
      const print = await runCommand({ command: 'launchctl', args: ['print', target], spawnImpl, env })
      let needsBootstrap = !print.ok
      if (synced.changed) {
        if (print.ok) {
          // launchd caches the job's EnvironmentVariables at bootstrap time.
          const bootout = await runCommand({ command: 'launchctl', args: ['bootout', target], spawnImpl, env })
          if (!bootout.ok) {
            errors.push(`launchd bootout ${install.label}: ${bootout.error || `exit ${bootout.code}`}`)
            continue
          }
        }
        needsBootstrap = true
      }
      if (needsBootstrap) {
        // Tolerate "already bootstrapped": kickstart below still starts it.
        await runCommand({ command: 'launchctl', args: ['bootstrap', `gui/${uid}`, install.envPath], spawnImpl, env })
      }
      const kickstart = await runCommand({ command: 'launchctl', args: ['kickstart', '-k', target], spawnImpl, env })
      if (kickstart.ok) {
        return { started: true, method: 'launchd', serviceName: install.serviceName }
      }
      errors.push(`launchd kickstart ${install.label}: ${kickstart.error || `exit ${kickstart.code}`}`)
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

/**
 * One-time upgrade convergence for an already-running launchd worker whose
 * plist predates the sidecar env injection: persist the packaged sidecar path
 * and reload the job so launchd hands it to the worker. No-op once synced.
 */
export const repairRunningMacosWorkerHostEnv = async ({
  installation,
  environment,
  platform = process.platform,
  env = process.env,
  workerEnv = {},
  spawnImpl = spawn,
} = {}) => {
  if (platform !== 'darwin') {
    return { changed: false, restarted: false }
  }
  const desired = workerEnv?.[HOST_NATIVE_BINARY_ENV]?.trim()
  if (!desired) {
    return { changed: false, restarted: false }
  }
  const installs = Array.isArray(installation?.serviceInstalls) ? installation.serviceInstalls : []
  const install = installs.find((candidate) => candidate.format === 'plist'
    && candidate.label
    && candidate.envPath
    && (!environment || serviceInstallMatchesEnvironment(candidate, environment)))
  if (!install) {
    return { changed: false, restarted: false }
  }
  const synced = syncMacosServiceHostNativeEnv({ envPath: install.envPath, binaryPath: desired, platform })
  if (!synced.changed) {
    return { changed: false, restarted: false, ...(synced.error ? { error: synced.error } : {}) }
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const target = `gui/${uid}/${install.label}`
  const print = await runCommand({ command: 'launchctl', args: ['print', target], spawnImpl, env })
  if (!print.ok) {
    // Not loaded as a launchd job right now; the plist is ready for the next start.
    return { changed: true, restarted: false }
  }
  const bootout = await runCommand({ command: 'launchctl', args: ['bootout', target], spawnImpl, env })
  if (!bootout.ok) {
    return { changed: true, restarted: false, error: `launchd bootout: ${bootout.error || `exit ${bootout.code}`}` }
  }
  const bootstrap = await runCommand({ command: 'launchctl', args: ['bootstrap', `gui/${uid}`, install.envPath], spawnImpl, env })
  if (!bootstrap.ok) {
    return { changed: true, restarted: false, error: `launchd bootstrap: ${bootstrap.error || `exit ${bootstrap.code}`}` }
  }
  const kickstart = await runCommand({ command: 'launchctl', args: ['kickstart', '-k', target], spawnImpl, env })
  if (!kickstart.ok) {
    return { changed: true, restarted: false, error: `launchd kickstart: ${kickstart.error || `exit ${kickstart.code}`}` }
  }
  return { changed: true, restarted: true }
}

const buildWorkerStatus = ({
  probe,
  installation,
  reason,
  startedBy = null,
  startedPid = null,
  error = null,
  hostEnvRepair = null,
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
  startedPid: Number.isInteger(startedPid) && startedPid > 0 ? startedPid : null,
  error,
  ...(hostEnvRepair?.changed ? { hostEnvRepair } : {}),
  checkedAtMs: Date.now(),
})

/**
 * Probe first, then start only when the worker is installed, paired, and not
 * already running. Never throws for expected offline states.
 */
export const ensureLocalWorker = async ({
  environment = resolveDesktopWorkerEnvironment(),
  host = WORKER_HOST,
  candidates = buildEnvironmentWorkerPortCandidates({ environment }),
  probe,
  installationLoader = () => inspectLocalWorkerInstallation({ environment }),
  start = startLocalWorkerService,
  attempts = DEFAULT_START_ATTEMPTS,
  intervalMs = DEFAULT_START_INTERVAL_MS,
  sleepImpl = sleep,
  platform = process.platform,
  workerEnv = {},
  spawnImpl = spawn,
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
    let hostEnvRepair = null
    if (platform === 'darwin' && workerEnv?.[HOST_NATIVE_BINARY_ENV]) {
      try {
        hostEnvRepair = await repairRunningMacosWorkerHostEnv({
          installation,
          environment,
          platform,
          env: { ...process.env, ...workerEnv },
          workerEnv,
          spawnImpl,
        })
      } catch {
        hostEnvRepair = null
      }
    }
    return buildWorkerStatus({ probe: initial, installation, reason: 'already_running', hostEnvRepair })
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
        startedPid: startResult.pid ?? null,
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
