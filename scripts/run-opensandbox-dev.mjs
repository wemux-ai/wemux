#!/usr/bin/env node
// [INPUT]: local OpenSandbox env template/override, Docker daemon, OpenSandbox API
// [OUTPUT]: idempotent local OpenSandbox dev stack lifecycle + disposable sandbox smoke
// [POS]: local-development orchestrator for deploy/docker/docker-compose.opensandbox.yml
// [PROTOCOL]: change this header when editing, then check AGENTS.md

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertDistinctComposeProjects,
  assertHardenedSandboxInspect,
  assertLoopbackBindHost,
  buildApiHeaders,
  buildComposeArgs,
  buildInfraComposeArgs,
  COMPOSE_FILE,
  INFRA_COMPOSE_FILE,
  getApiBaseUrl,
  getHealthUrl,
  parseEnvFile,
  parseExecdCommandOutput,
  parseSandboxEndpointInfo,
  resolveEnvFile,
  resolveOpenSandboxSettings,
  toHttpBase,
} from './lib/opensandbox-dev.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HEALTH_TIMEOUT_MS = 90_000
const SANDBOX_READY_TIMEOUT_MS = 90_000
const CLEANUP_TIMEOUT_MS = 30_000
const apiKeyNote = 'Set OPENSANDBOX_SERVER_API_KEY in .env.opensandbox only if you enable auth; local dev defaults are key-free.'

const log = (message) => console.log(`[opensandbox] ${message}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const fail = (message) => {
  console.error(`[opensandbox] ${message}`)
  process.exit(1)
}

const parseCli = (argv) => {
  const parsed = {
    command: '',
    withInfra: false,
    explicitEnvFile: '',
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      parsed.help = true
    } else if (arg === '--with-infra') {
      parsed.withInfra = true
    } else if (arg === '--env-file') {
      parsed.explicitEnvFile = argv[index + 1] ?? ''
      if (!parsed.explicitEnvFile) {
        fail('--env-file requires a path')
      }
      index += 1
    } else if (arg.startsWith('-')) {
      fail(`Unknown option: ${arg}`)
    } else if (!parsed.command) {
      parsed.command = arg
    } else {
      fail(`Unexpected argument: ${arg}`)
    }
  }
  return parsed
}

const printHelp = () => {
  console.log(`Usage: node scripts/run-opensandbox-dev.mjs <up|down|reset|status|logs|config|smoke> [options]

Commands:
  up       Start the isolated OpenSandbox dev stack and wait for /health (idempotent, default)
  down     Delete active sandboxes, then stop/remove the compose stack (keeps sqlite volume)
  reset    down + remove the compose sqlite volume for a clean slate
  status   Show compose containers and verify http://127.0.0.1:8080/health
  logs     Follow OpenSandbox server logs
  config   Print the rendered docker compose config
  smoke    Create a disposable sandbox, run a command, inspect hardening, delete it

Options:
  --with-infra   With \`up\`, also start Postgres + RustFS dev infra; with \`down\`/\`reset\`, stop/clean it too
  --env-file <p> Use a specific OpenSandbox env file instead of .env.opensandbox(.example)

Infra isolation env (optional, keeps existing shared dev infra untouched):
  WEMUX_INFRA_PROJECT_NAME, WEMUX_INFRA_CONTAINER_PREFIX,
  WEMUX_INFRA_POSTGRES_PORT, WEMUX_INFRA_RUSTFS_PORT, WEMUX_INFRA_RUSTFS_CONSOLE_PORT

${apiKeyNote}`)
}

const loadContext = (cli) => {
  const envFile = resolveEnvFile({
    repoRoot,
    explicitEnvFile: cli.explicitEnvFile,
    env: process.env,
    existsSync,
  })
  if (!existsSync(envFile)) {
    fail(`OpenSandbox env file not found: ${envFile}`)
  }
  const fileEnv = parseEnvFile(readFileSync(envFile, 'utf8'))
  const settings = resolveOpenSandboxSettings({ env: process.env, fileEnv })
  assertLoopbackBindHost(settings.bindHost)
  return {
    envFile,
    settings,
    apiBaseUrl: getApiBaseUrl(settings),
    healthUrl: getHealthUrl(settings),
  }
}

const formatDockerResult = (result) => {
  if (result.error) {
    return result.error.message
  }
  return [result.stdout, result.stderr].map((value) => String(value ?? '').trim()).filter(Boolean).join('\n')
}

const runDocker = (args, options = {}) => spawnSync('docker', args, {
  cwd: repoRoot,
  env: process.env,
  encoding: 'utf8',
  stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
})

const runDockerChecked = (args, options = {}) => {
  const result = runDocker(args, options)
  if (result.error || result.status !== 0) {
    const detail = formatDockerResult(result)
    throw new Error(`docker ${args.join(' ')} failed${result.status !== null ? ` (exit ${result.status})` : ''}${detail ? `:\n${detail}` : ''}`)
  }
  return result
}

const checkDocker = () => {
  const result = runDocker(['info', '--format', '{{.ServerVersion}}'])
  if (result.error || result.status !== 0) {
    fail(`Docker daemon is not available. Start Docker Desktop/daemon and retry.\n${formatDockerResult(result)}`)
  }
  return String(result.stdout ?? '').trim()
}

const composeArgs = (ctx, args) => buildComposeArgs({
  settings: ctx.settings,
  envFile: ctx.envFile,
  composeFile: COMPOSE_FILE,
  args,
})

const infraProjectName = () => process.env.WEMUX_INFRA_PROJECT_NAME?.trim() || ''

const infraComposeArgs = (args) => buildInfraComposeArgs({
  projectName: infraProjectName(),
  composeFile: INFRA_COMPOSE_FILE,
  args,
})

const fetchWithTimeout = async (url, options = {}, timeoutMs = 15_000) => fetch(url, {
  ...options,
  signal: AbortSignal.timeout(timeoutMs),
})

const waitForHealth = async (healthUrl, timeoutMs = HEALTH_TIMEOUT_MS) => {
  const deadline = Date.now() + timeoutMs
  let lastDetail = 'not attempted'
  while (Date.now() < deadline) {
    try {
      const response = await fetchWithTimeout(healthUrl, {}, 3_000)
      const body = await response.text()
      if (response.ok) {
        return { status: response.status, body }
      }
      lastDetail = `HTTP ${response.status} ${body.slice(0, 200)}`
    } catch (error) {
      lastDetail = error instanceof Error ? error.message : String(error)
    }
    await sleep(1_000)
  }
  throw new Error(`OpenSandbox health check timed out at ${healthUrl}: ${lastDetail}`)
}

const cleanupActiveSandboxes = async (ctx) => {
  const deleted = []
  let payload
  try {
    const response = await fetchWithTimeout(
      `${ctx.apiBaseUrl}/v1/sandboxes?page=1&pageSize=200`,
      { headers: buildApiHeaders(ctx.settings) },
      5_000,
    )
    if (!response.ok) {
      return deleted
    }
    payload = await response.json()
  } catch {
    return deleted
  }

  const items = Array.isArray(payload?.items) ? payload.items : []
  for (const item of items) {
    const sandboxId = item?.id
    const state = item?.status?.state
    if (!sandboxId || state === 'Terminated') {
      continue
    }
    log(`deleting active sandbox ${sandboxId} (${state ?? 'unknown'})`)
    try {
      const response = await fetchWithTimeout(
        `${ctx.apiBaseUrl}/v1/sandboxes/${encodeURIComponent(sandboxId)}`,
        { method: 'DELETE', headers: buildApiHeaders(ctx.settings) },
        20_000,
      )
      if (response.ok || response.status === 404) {
        deleted.push(sandboxId)
      }
    } catch {
      // Best effort: compose down still proceeds and the API is gone after stop.
    }
  }
  return deleted
}

const isContainerPresent = (containerName) => {
  const result = runDocker(['inspect', containerName])
  return !result.error && result.status === 0
}

const waitForContainerGone = async (containerName, timeoutMs = CLEANUP_TIMEOUT_MS) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isContainerPresent(containerName)) {
      return true
    }
    await sleep(500)
  }
  return !isContainerPresent(containerName)
}

const waitForExecdReady = async (execdBase, headers = {}, timeoutMs = 120_000) => {
  const deadline = Date.now() + timeoutMs
  let lastDetail = 'not attempted'
  while (Date.now() < deadline) {
    try {
      const response = await fetchWithTimeout(`${execdBase}/ping`, { headers }, 3_000)
      if (response.ok) {
        return
      }
      lastDetail = `HTTP ${response.status}`
    } catch (error) {
      lastDetail = error instanceof Error ? error.message : String(error)
    }
    await sleep(1_000)
  }
  throw new Error(`execd did not become ready at ${execdBase}/ping: ${lastDetail}`)
}

const getSandbox = async (ctx, sandboxId) => {
  const response = await fetchWithTimeout(
    `${ctx.apiBaseUrl}/v1/sandboxes/${encodeURIComponent(sandboxId)}`,
    { headers: buildApiHeaders(ctx.settings) },
    15_000,
  )
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`GET sandbox failed: HTTP ${response.status} ${text.slice(0, 500)}`)
  }
  return JSON.parse(text)
}

const waitForSandboxRunning = async (ctx, sandboxId, initial) => {
  const deadline = Date.now() + SANDBOX_READY_TIMEOUT_MS
  let current = initial
  while (Date.now() < deadline) {
    const state = current?.status?.state
    if (state === 'Running') {
      return current
    }
    if (state === 'Failed' || state === 'Error' || state === 'Terminated') {
      throw new Error(`Sandbox ${sandboxId} entered ${state}: ${JSON.stringify(current?.status ?? {})}`)
    }
    await sleep(1_000)
    current = await getSandbox(ctx, sandboxId)
  }
  throw new Error(`Timed out waiting for sandbox ${sandboxId} to become Running`)
}

const deleteSandboxAndVerify = async (ctx, sandboxId) => {
  const containerName = `sandbox-${sandboxId}`
  let deleteStatus = null
  let deleteDetail = ''
  try {
    const response = await fetchWithTimeout(
      `${ctx.apiBaseUrl}/v1/sandboxes/${encodeURIComponent(sandboxId)}`,
      { method: 'DELETE', headers: buildApiHeaders(ctx.settings) },
      20_000,
    )
    deleteStatus = response.status
    deleteDetail = (await response.text()).slice(0, 500)
  } catch (error) {
    deleteDetail = error instanceof Error ? error.message : String(error)
  }
  if (deleteStatus !== null && ![200, 202, 204, 404].includes(deleteStatus)) {
    throw new Error(`DELETE sandbox failed: HTTP ${deleteStatus} ${deleteDetail}`)
  }
  const gone = await waitForContainerGone(containerName)
  if (!gone) {
    throw new Error(`Sandbox container ${containerName} is still present after DELETE (HTTP ${deleteStatus ?? 'request failed'})`)
  }
  return { containerName, deleteStatus }
}

const verifySandbox = async (ctx) => {
  const marker = 'wemux-opensandbox-smoke-ok'
  const createPayload = {
    image: { uri: ctx.settings.smokeImage },
    timeout: 600,
    resourceLimits: { cpu: '500m', memory: '512Mi' },
    entrypoint: ['tail', '-f', '/dev/null'],
    metadata: { source: 'wemux-local-dev', kind: 'smoke' },
    env: { WEMUX_SMOKE: '1' },
  }
  log(`creating disposable sandbox from ${ctx.settings.smokeImage}...`)
  const createResponse = await fetchWithTimeout(
    `${ctx.apiBaseUrl}/v1/sandboxes`,
    {
      method: 'POST',
      headers: buildApiHeaders(ctx.settings, { 'content-type': 'application/json' }),
      body: JSON.stringify(createPayload),
    },
    180_000,
  )
  const createText = await createResponse.text()
  if (!createResponse.ok) {
    throw new Error(`Create sandbox failed: HTTP ${createResponse.status} ${createText.slice(0, 1000)}`)
  }
  const created = JSON.parse(createText)
  const sandboxId = created?.id
  if (!sandboxId) {
    throw new Error(`Create sandbox response had no id: ${createText.slice(0, 500)}`)
  }
  log(`sandbox created: ${sandboxId}`)

  let primaryError = null
  try {
    await waitForSandboxRunning(ctx, sandboxId, created)

    const endpointResponse = await fetchWithTimeout(
      `${ctx.apiBaseUrl}/v1/sandboxes/${encodeURIComponent(sandboxId)}/endpoints/44772`,
      { headers: buildApiHeaders(ctx.settings) },
      15_000,
    )
    const endpointText = await endpointResponse.text()
    if (!endpointResponse.ok) {
      throw new Error(`Get sandbox endpoint failed: HTTP ${endpointResponse.status} ${endpointText.slice(0, 500)}`)
    }
    const endpointInfo = parseSandboxEndpointInfo(endpointText)
    const execdBase = toHttpBase(endpointInfo.endpoint)
    log(`execd endpoint: ${execdBase}`)
    await waitForExecdReady(execdBase, endpointInfo.headers)
    log('execd ping ready')

    const commandResponse = await fetchWithTimeout(
      `${execdBase}/command`,
      {
        method: 'POST',
        headers: { ...endpointInfo.headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          command: `echo ${marker}; id; head -2 /etc/os-release`,
          timeout: 15_000,
        }),
      },
      30_000,
    )
    const commandText = await commandResponse.text()
    if (!commandResponse.ok) {
      throw new Error(`Run sandbox command failed: HTTP ${commandResponse.status} ${commandText.slice(0, 1000)}`)
    }
    const parsed = parseExecdCommandOutput(commandText)
    if (parsed.error || parsed.exitCode !== 0 || !parsed.stdout.includes(marker)) {
      throw new Error(`Sandbox command did not succeed: ${JSON.stringify(parsed)}`)
    }
    log(`command output:\n${parsed.stdout.trim()}`)

    const inspectResult = runDocker(['inspect', `sandbox-${sandboxId}`])
    if (inspectResult.error || inspectResult.status !== 0) {
      throw new Error(`docker inspect sandbox-${sandboxId} failed: ${formatDockerResult(inspectResult)}`)
    }
    const summary = assertHardenedSandboxInspect(JSON.parse(inspectResult.stdout))
    log('sandbox container inspect (security summary):')
    console.log(JSON.stringify(summary, null, 2))
  } catch (error) {
    primaryError = error
  }

  try {
    const cleanup = await deleteSandboxAndVerify(ctx, sandboxId)
    log(`sandbox ${sandboxId} deleted; container ${cleanup.containerName} removed (DELETE HTTP ${cleanup.deleteStatus ?? 'n/a'})`)
  } catch (error) {
    if (primaryError) {
      primaryError = new Error(`${primaryError.message}; cleanup also failed: ${error instanceof Error ? error.message : String(error)}`)
    } else {
      primaryError = error
    }
  }

  if (primaryError) {
    throw primaryError
  }
  log('smoke passed: sandbox command ran and cleanup verified.')
}

const runUp = async (ctx, cli) => {
  const dockerVersion = checkDocker()
  log(`docker daemon ${dockerVersion}`)
  if (cli.withInfra) {
    const projectName = infraProjectName()
    assertDistinctComposeProjects(ctx.settings.projectName, projectName)
    log(`starting dev infra (Postgres + RustFS) via ${INFRA_COMPOSE_FILE}${projectName ? ` (project ${projectName})` : ''}...`)
    runDockerChecked(infraComposeArgs(['up', '-d']), { inherit: true })
  }
  log(`starting compose project ${ctx.settings.projectName}...`)
  runDockerChecked(composeArgs(ctx, ['up', '-d', '--remove-orphans']), { inherit: true })
  try {
    const health = await waitForHealth(ctx.healthUrl)
    log(`health: ${ctx.healthUrl} -> HTTP ${health.status} ${health.body.trim()}`)
  } catch (error) {
    const logs = runDocker(composeArgs(ctx, ['logs', '--tail', '80', 'opensandbox']))
    const logText = formatDockerResult(logs)
    if (logText) {
      console.error(logText)
    }
    throw error
  }
  log(`ready: ${ctx.apiBaseUrl}`)
  log('next: pnpm dev:opensandbox:smoke   # create/run/cleanup a disposable sandbox')
  log('or:   pnpm dev:opensandbox:stack   # also co-start existing Postgres + RustFS prerequisites')
}

const runDown = async (ctx, { removeVolumes, withInfra = false }) => {
  checkDocker()
  const deleted = await cleanupActiveSandboxes(ctx)
  if (deleted.length > 0) {
    log(`deleted ${deleted.length} active sandbox(es) before stopping server`)
  }
  log(`stopping compose project ${ctx.settings.projectName}${removeVolumes ? ' and removing its volume' : ''}...`)
  runDockerChecked(composeArgs(ctx, ['down', '--remove-orphans', ...(removeVolumes ? ['-v'] : [])]), { inherit: true })
  if (withInfra) {
    const projectName = infraProjectName()
    assertDistinctComposeProjects(ctx.settings.projectName, projectName)
    log(`stopping dev infra compose${projectName ? ` (project ${projectName})` : ''}${removeVolumes ? ' and removing its volumes' : ''}...`)
    runDockerChecked(infraComposeArgs(['down', '--remove-orphans', ...(removeVolumes ? ['-v'] : [])]), { inherit: true })
  }
  log(removeVolumes
    ? `stopped and reset (containers + ${withInfra ? 'opensandbox/infra volumes' : 'sqlite volume'} removed)`
    : 'stopped (containers removed, sqlite volume kept)')
}

const runStatus = async (ctx) => {
  checkDocker()
  const result = runDocker(composeArgs(ctx, ['ps']))
  const output = formatDockerResult(result)
  if (output) {
    console.log(output)
  }
  const health = await waitForHealth(ctx.healthUrl, 5_000)
  log(`healthy: ${ctx.healthUrl} -> HTTP ${health.status} ${health.body.trim()}`)
}

const runSmoke = async (ctx) => {
  checkDocker()
  const health = await waitForHealth(ctx.healthUrl, 5_000)
  log(`server healthy: HTTP ${health.status}`)
  await verifySandbox(ctx)
}

const main = async () => {
  const cli = parseCli(process.argv.slice(2))
  if (cli.help) {
    printHelp()
    return
  }
  const command = cli.command || 'up'
  const validCommands = new Set(['up', 'down', 'reset', 'status', 'logs', 'config', 'smoke'])
  if (!validCommands.has(command)) {
    fail(`Unknown command: ${command}\n\n${printHelp()}`)
  }
  if (cli.withInfra && !['up', 'down', 'reset'].includes(command)) {
    fail('--with-infra is only supported with `up`, `down`, or `reset`')
  }

  const ctx = loadContext(cli)
  log(`env file: ${path.relative(repoRoot, ctx.envFile) || ctx.envFile}`)

  if (command === 'up') {
    await runUp(ctx, cli)
    return
  }
  if (command === 'down') {
    await runDown(ctx, { removeVolumes: false, withInfra: cli.withInfra })
    return
  }
  if (command === 'reset') {
    await runDown(ctx, { removeVolumes: true, withInfra: cli.withInfra })
    return
  }
  if (command === 'status') {
    await runStatus(ctx)
    return
  }
  if (command === 'logs') {
    const result = runDocker(composeArgs(ctx, ['logs', '-f', '--tail', '100', 'opensandbox']), { inherit: true })
    if (result.error) {
      throw result.error
    }
    process.exit(result.status ?? 1)
  }
  if (command === 'config') {
    runDockerChecked(composeArgs(ctx, ['config']), { inherit: true })
    return
  }
  if (command === 'smoke') {
    await runSmoke(ctx)
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error))
})
