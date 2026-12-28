// [INPUT]: local env files and OpenSandbox API/SSE/docker-inspect payloads
// [OUTPUT]: pure helpers for scripts/run-opensandbox-dev.mjs
// [POS]: public local-development OpenSandbox tooling
// [PROTOCOL]: change this header when editing, then check AGENTS.md

import path from 'node:path'

export const DEFAULT_PROJECT_NAME = 'wemux-opensandbox-dev'
export const DEFAULT_BIND_HOST = '127.0.0.1'
export const DEFAULT_PORT = 8080
export const DEFAULT_VERSION = 'release-1.3.1'
export const DEFAULT_SMOKE_IMAGE = 'ubuntu:24.04'
export const COMPOSE_FILE = 'deploy/docker/docker-compose.opensandbox.yml'
export const INFRA_COMPOSE_FILE = 'deploy/docker/docker-compose.infra.yml'
export const OPENSANDBOX_CONFIG_FILE = 'deploy/docker/opensandbox.sandbox.toml'
export const ENV_EXAMPLE_FILE = '.env.opensandbox.example'
export const ENV_LOCAL_FILE = '.env.opensandbox'

export const REQUIRED_DROPPED_CAPABILITIES = [
  'AUDIT_WRITE',
  'MKNOD',
  'NET_ADMIN',
  'NET_RAW',
  'SYS_ADMIN',
  'SYS_MODULE',
  'SYS_PTRACE',
  'SYS_TIME',
  'SYS_TTY_CONFIG',
]

export const parseEnvFile = (content) => {
  const values = {}
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const equalsIndex = line.indexOf('=')
    if (equalsIndex <= 0) {
      continue
    }
    const key = line.slice(0, equalsIndex).trim()
    let value = line.slice(equalsIndex + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

const parsePort = (raw) => {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid OpenSandbox port: ${raw}`)
  }
  return port
}

export const resolveOpenSandboxSettings = ({
  env = {},
  fileEnv = {},
} = {}) => {
  const pick = (key, fallback) => {
    const fromEnv = env[key]
    if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
      return fromEnv.trim()
    }
    const fromFile = fileEnv[key]
    if (typeof fromFile === 'string' && fromFile.trim() !== '') {
      return fromFile.trim()
    }
    return fallback
  }

  return {
    projectName: pick('OPENSANDBOX_PROJECT_NAME', DEFAULT_PROJECT_NAME),
    bindHost: pick('OPENSANDBOX_BIND_HOST', DEFAULT_BIND_HOST),
    port: parsePort(pick('OPENSANDBOX_PORT', String(DEFAULT_PORT))),
    version: pick('OPENSANDBOX_VERSION', DEFAULT_VERSION),
    apiKey: pick('OPENSANDBOX_SERVER_API_KEY', ''),
    insecureServer: pick('OPENSANDBOX_INSECURE_SERVER', 'YES'),
    smokeImage: pick('OPENSANDBOX_SMOKE_IMAGE', DEFAULT_SMOKE_IMAGE),
  }
}

export const isLoopbackHost = (host) => {
  const normalized = String(host ?? '').trim().toLowerCase()
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1' || normalized === '[::1]'
}

export const assertLoopbackBindHost = (bindHost) => {
  if (!isLoopbackHost(bindHost)) {
    throw new Error(
      `OpenSandbox local dev must bind host loopback (127.0.0.1), got "${bindHost}". `
      + 'Refusing to expose an unauthenticated local sandbox API on a non-loopback interface.',
    )
  }
}

export const resolveEnvFile = ({
  repoRoot,
  explicitEnvFile,
  env = process.env,
  existsSync,
}) => {
  if (explicitEnvFile) {
    return path.resolve(repoRoot, explicitEnvFile)
  }
  const localPath = path.resolve(repoRoot, ENV_LOCAL_FILE)
  if (existsSync(localPath)) {
    return localPath
  }
  const examplePath = path.resolve(repoRoot, ENV_EXAMPLE_FILE)
  if (existsSync(examplePath)) {
    return examplePath
  }
  return path.resolve(repoRoot, env.OPENSANDBOX_ENV_FILE || ENV_EXAMPLE_FILE)
}

export const getApiBaseUrl = (settings) => `http://${settings.bindHost}:${settings.port}`

export const getHealthUrl = (settings) => `${getApiBaseUrl(settings)}/health`

export const buildComposeArgs = ({
  settings,
  envFile,
  composeFile = COMPOSE_FILE,
  args = [],
}) => [
  'compose',
  '-p',
  settings.projectName,
  '--env-file',
  envFile,
  '-f',
  composeFile,
  ...args,
]

export const assertDistinctComposeProjects = (sandboxProjectName, infraProjectName = '') => {
  if (infraProjectName && infraProjectName === sandboxProjectName) {
    throw new Error(
      `Infra compose project "${infraProjectName}" must differ from the OpenSandbox compose project `
      + `"${sandboxProjectName}"; otherwise \`--remove-orphans\` would remove the co-started infra containers.`,
    )
  }
}

export const buildInfraComposeArgs = ({
  projectName = '',
  composeFile = INFRA_COMPOSE_FILE,
  args = [],
} = {}) => [
  'compose',
  ...(projectName ? ['-p', projectName] : []),
  '-f',
  composeFile,
  ...args,
]

export const buildApiHeaders = (settings, extra = {}) => {
  const headers = { accept: 'application/json', ...extra }
  if (settings.apiKey) {
    headers['OPEN-SANDBOX-API-KEY'] = settings.apiKey
  }
  return headers
}

export const parseExecdCommandOutput = (body) => {
  const events = []
  for (const rawLine of String(body ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    const payload = line.startsWith('data:') ? line.slice(5).trim() : line
    if (!payload || payload === '[DONE]') {
      continue
    }
    try {
      events.push(JSON.parse(payload))
    } catch {
      // Ignore keep-alive or non-JSON SSE framing.
    }
  }

  let stdout = ''
  let stderr = ''
  let exitCode = null
  let error = null
  for (const event of events) {
    if (!event || typeof event !== 'object') {
      continue
    }
    if (event.type === 'stdout') {
      stdout += event.text ?? ''
    } else if (event.type === 'stderr') {
      stderr += event.text ?? ''
    } else if (event.type === 'execution_complete') {
      if (typeof event.exit_code === 'number') {
        exitCode = event.exit_code
      }
      if (event.error) {
        error = event.error
      }
    } else if (event.type === 'error') {
      error = event.error || event.text || 'execd command failed'
    }
  }

  return { events, stdout, stderr, exitCode, error }
}

export const parseSandboxEndpointInfo = (payload) => {
  const data = typeof payload === 'string' ? JSON.parse(payload) : payload
  if (typeof data === 'string' && data.trim()) {
    return { endpoint: data.trim(), headers: {} }
  }
  if (data && typeof data === 'object' && typeof data.endpoint === 'string' && data.endpoint.trim()) {
    const headers = {}
    if (data.headers && typeof data.headers === 'object') {
      for (const [key, value] of Object.entries(data.headers)) {
        if (typeof value === 'string') {
          headers[key] = value
        }
      }
    }
    return { endpoint: data.endpoint.trim(), headers }
  }
  throw new Error('OpenSandbox endpoint response did not contain an endpoint string.')
}

export const parseSandboxEndpoint = (payload) => parseSandboxEndpointInfo(payload).endpoint

export const toHttpBase = (endpoint) => {
  const trimmed = String(endpoint).trim().replace(/\/+$/, '')
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed
  }
  return `http://${trimmed}`
}

export const summarizeSandboxInspect = (raw) => {
  const data = Array.isArray(raw) ? raw[0] : raw
  const hostConfig = data?.HostConfig ?? {}
  const portBindings = hostConfig.PortBindings ?? {}
  const publishedPorts = []
  for (const [containerPort, bindings] of Object.entries(portBindings)) {
    for (const binding of bindings ?? []) {
      publishedPorts.push({
        containerPort,
        hostIp: binding.HostIp ?? '',
        hostPort: binding.HostPort ?? '',
      })
    }
  }
  return {
    name: data?.Name ?? '',
    image: data?.Config?.Image ?? '',
    networkMode: hostConfig.NetworkMode ?? '',
    capDrop: [...(hostConfig.CapDrop ?? [])].sort(),
    capAdd: [...(hostConfig.CapAdd ?? [])].sort(),
    securityOpt: [...(hostConfig.SecurityOpt ?? [])].sort(),
    privileged: Boolean(hostConfig.Privileged),
    pidsLimit: hostConfig.PidsLimit ?? null,
    readonlyRootfs: Boolean(hostConfig.ReadonlyRootfs),
    binds: [...(hostConfig.Binds ?? [])],
    memory: hostConfig.Memory ?? 0,
    nanoCpus: hostConfig.NanoCpus ?? 0,
    publishedPorts,
  }
}

export const assertHardenedSandboxInspect = (raw) => {
  const summary = summarizeSandboxInspect(raw)
  const failures = []
  if (summary.networkMode !== 'bridge') {
    failures.push(`networkMode must be bridge, got ${JSON.stringify(summary.networkMode)}`)
  }
  if (summary.privileged) {
    failures.push('privileged must be false')
  }
  if (!/no-new-privileges[=:](true|1)/i.test(summary.securityOpt.join(' '))) {
    failures.push('missing no-new-privileges security option')
  }
  const missingCaps = REQUIRED_DROPPED_CAPABILITIES.filter((cap) => !summary.capDrop.includes(cap))
  if (missingCaps.length > 0) {
    failures.push(`missing dropped capabilities: ${missingCaps.join(', ')}`)
  }
  if (summary.capDrop.includes('ALL')) {
    failures.push('drop_capabilities must not be ALL (managed workers may need SETUID/SETGID)')
  }
  if (summary.capAdd.length > 0) {
    failures.push(`unexpected added capabilities: ${summary.capAdd.join(', ')}`)
  }
  if (!(Number(summary.pidsLimit) > 0 && Number(summary.pidsLimit) <= 512)) {
    failures.push(`pidsLimit must be within 1..512, got ${JSON.stringify(summary.pidsLimit)}`)
  }
  if (summary.binds.length > 0) {
    failures.push(`host bind mounts are forbidden, got ${JSON.stringify(summary.binds)}`)
  }
  if (summary.publishedPorts.length === 0) {
    failures.push('expected at least one published sandbox port')
  }
  for (const published of summary.publishedPorts) {
    if (!isLoopbackHost(published.hostIp)) {
      failures.push(`port ${published.containerPort} published on non-loopback host IP ${JSON.stringify(published.hostIp)}`)
    }
  }
  if (!(Number(summary.memory) > 0)) {
    failures.push('sandbox memory limit was not applied')
  }
  if (!(Number(summary.nanoCpus) > 0)) {
    failures.push('sandbox CPU limit was not applied')
  }
  if (failures.length > 0) {
    throw new Error(`Sandbox container is not hardened as expected:\n- ${failures.join('\n- ')}`)
  }
  return summary
}
