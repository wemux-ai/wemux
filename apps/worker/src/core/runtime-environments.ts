// [INPUT]: Host command resolution, worker workspace root, npm availability, and injected command runner for tests.
// [OUTPUT]: Runtime environment probe snapshots and allowlisted streaming upgrade results for OpenCode/Codex/Claude Code/Pi.
// [POS]: Worker runtime environment detection and upgrade boundary; commands/arguments are fixed server-side per environment.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  RUNTIME_ENVIRONMENT_IDS,
  getRuntimeEnvironmentLabel,
  isRuntimeEnvironmentId,
  isRuntimeEnvironmentUpgradeAllowed,
  type ExecutorRuntimeEnvironment,
  type ExecutorRuntimeEnvironmentsSnapshot,
  type ExecutorRuntimeEnvironmentUpgradeResult,
  type RuntimeEnvironmentId,
  type RuntimeEnvironmentUnsupportedCode,
  type RuntimeEnvironmentUpgradeAction,
  type RuntimeEnvironmentUpgradePhase,
  type RuntimeEnvironmentUpgradeProgress,
  type UpgradableRuntimeEnvironmentId,
} from '@shared/types'
import { getWorkerAppRoot } from './app-root'
import { resolveExecutable, runCommand, shouldSpawnWithShellOnWindows, type CommandResult } from './command-utils'
import { resolveOpencodeExecutable, resolvePackagedOpencodeExecutable } from './opencode-runtime'

const DEFAULT_VERSION_TIMEOUT_MS = 5_000
const DEFAULT_UPGRADE_TIMEOUT_MS = 15 * 60 * 1000
const MAX_PROGRESS_LINE_LENGTH = 180

export type StreamingCommandResult = {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
  error?: string
  timedOut?: boolean
}

export type RuntimeEnvironmentServiceDeps = {
  platform?: NodeJS.Platform
  workspaceRoot?: string
  resolveExecutable?: (command: string) => string | null
  resolveOpencodeExecutable?: (workspaceRoot: string) => string | null
  resolvePackagedOpencodeExecutable?: (workspaceRoot: string) => string | null
  runCommand?: (
    command: string,
    args: string[],
    options?: { cwd?: string; timeout?: number; streamOutput?: boolean; env?: NodeJS.ProcessEnv },
  ) => CommandResult
  runStreamingCommand?: (params: {
    command: string
    args: string[]
    timeoutMs: number
    env?: NodeJS.ProcessEnv
    onOutput?: (line: string, stream: 'stdout' | 'stderr') => void
  }) => Promise<StreamingCommandResult>
  readPiVersion?: () => string | undefined
  now?: () => string
  upgradeTimeoutMs?: number
}

export type RuntimeEnvironmentUpgradePlan = {
  supported: true
  environmentId: UpgradableRuntimeEnvironmentId
  strategy: 'npm-global'
  packageName: string
  command: string
  args: string[]
  commandSummary: string
  action: RuntimeEnvironmentUpgradeAction
} | {
  supported: false
  environmentId: RuntimeEnvironmentId
  code: RuntimeEnvironmentUnsupportedCode
  reason: string
}

type ProbeContext = {
  platform: NodeJS.Platform
  workspaceRoot: string
  npmExecutable: string | null
  opencodePathExecutable: string | null
  opencodeExecutable: string | null
  opencodePackaged: boolean
}

const trimTrailingLine = (value: string) => value.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? ''

const truncateLine = (value: string) => {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length > MAX_PROGRESS_LINE_LENGTH
    ? `${normalized.slice(0, MAX_PROGRESS_LINE_LENGTH - 1)}…`
    : normalized
}

const extractVersion = (output?: string): string | undefined => {
  const text = output?.trim() ?? ''
  if (!text) return undefined
  return text.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/)?.[1]
}

const readPiVersionFromDisk = (): string | undefined => {
  try {
    const require = createRequire(import.meta.url)
    const packageJsonPath = require.resolve('@mariozechner/pi-coding-agent/package.json')
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version.trim() || undefined : undefined
  } catch {
    const fallbackPath = path.join(getWorkerAppRoot(), 'node_modules', '@mariozechner', 'pi-coding-agent', 'package.json')
    try {
      const parsed = JSON.parse(readFileSync(fallbackPath, 'utf8')) as { version?: unknown }
      return typeof parsed.version === 'string' ? parsed.version.trim() || undefined : undefined
    } catch {
      return undefined
    }
  }
}

const defaultRunStreamingCommand: NonNullable<RuntimeEnvironmentServiceDeps['runStreamingCommand']> = (params) => {
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let child: ReturnType<typeof spawn>

    const finish = (result: Omit<StreamingCommandResult, 'stdout' | 'stderr' | 'timedOut'>) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ ...result, stdout: stdout.trim(), stderr: stderr.trim(), timedOut })
    }

    try {
      child = spawn(params.command, params.args, {
        env: params.env ?? process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: shouldSpawnWithShellOnWindows(params.command),
      })
    } catch (error) {
      resolve({
        ok: false,
        code: null,
        stdout: '',
        stderr: '',
        error: error instanceof Error ? error.message : String(error),
        timedOut: false,
      })
      return
    }

    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => {
        if (!settled) child.kill('SIGKILL')
      }, 2_000).unref?.()
    }, params.timeoutMs)

    const consume = (chunk: Buffer | string, stream: 'stdout' | 'stderr') => {
      const text = chunk.toString()
      if (stream === 'stdout') {
        stdout += text
      } else {
        stderr += text
      }
      for (const line of text.split(/\r?\n/)) {
        const normalized = line.trim()
        if (normalized) {
          params.onOutput?.(normalized, stream)
        }
      }
    }

    child.stdout?.on('data', (chunk) => consume(chunk, 'stdout'))
    child.stderr?.on('data', (chunk) => consume(chunk, 'stderr'))
    child.once('error', (error) => {
      finish({ ok: false, code: null, error: error instanceof Error ? error.message : String(error) })
    })
    child.once('close', (code) => {
      finish({ ok: code === 0 && !timedOut, code })
    })
  })
}

const resolveProbeContext = (
  workspaceRoot: string,
  deps: Required<Pick<RuntimeEnvironmentServiceDeps,
    'platform' | 'resolveExecutable' | 'resolveOpencodeExecutable' | 'resolvePackagedOpencodeExecutable'>>,
): ProbeContext => {
  const npmExecutable = deps.resolveExecutable('npm')
  const opencodePathExecutable = deps.resolveExecutable('opencode')
  const packaged = deps.resolvePackagedOpencodeExecutable(workspaceRoot)
  const opencodeExecutable = opencodePathExecutable ?? deps.resolveOpencodeExecutable(workspaceRoot)
  const packagedPath = packaged ? path.resolve(packaged) : ''
  const resolvedPath = opencodeExecutable ? path.resolve(opencodeExecutable) : ''
  const opencodePackaged = Boolean(
    opencodeExecutable
    && (!opencodePathExecutable || (packagedPath && packagedPath === resolvedPath)),
  )
  return {
    platform: deps.platform,
    workspaceRoot,
    npmExecutable,
    opencodePathExecutable,
    opencodeExecutable,
    opencodePackaged,
  }
}

export const resolveRuntimeEnvironmentUpgradePlan = (
  environmentId: RuntimeEnvironmentId,
  context: Pick<ProbeContext, 'npmExecutable' | 'opencodePackaged'>,
  options: { available: boolean },
): RuntimeEnvironmentUpgradePlan => {
  if (!isRuntimeEnvironmentId(environmentId)) {
    return {
      supported: false,
      environmentId: environmentId as RuntimeEnvironmentId,
      code: 'unknown_environment',
      reason: '未知运行环境。',
    }
  }
  if (!isRuntimeEnvironmentUpgradeAllowed(environmentId)) {
    if (environmentId === 'pi') {
      return {
        supported: false,
        environmentId,
        code: 'bundled_runtime',
        reason: 'Pi 随 Worker 内置发布，请升级 Worker 版本。',
      }
    }
    return {
      supported: false,
      environmentId,
      code: 'not_allowed',
      reason: '该运行环境不支持一键升级。',
    }
  }
  if (environmentId === 'opencode' && context.opencodePackaged) {
    return {
      supported: false,
      environmentId,
      code: 'packaged_opencode',
      reason: 'OpenCode 随 Worker 内置发布，请升级 Worker 版本。',
    }
  }
  if (!context.npmExecutable) {
    return {
      supported: false,
      environmentId,
      code: 'npm_unavailable',
      reason: '未检测到 npm，无法自动升级。',
    }
  }

  const packageName = environmentId === 'opencode'
    ? 'opencode-ai'
    : environmentId === 'codex'
      ? '@openai/codex'
      : '@anthropic-ai/claude-code'
  const args = ['install', '-g', `${packageName}@latest`]
  return {
    supported: true,
    environmentId,
    strategy: 'npm-global',
    packageName,
    command: context.npmExecutable,
    args,
    commandSummary: `npm install -g ${packageName}@latest`,
    action: options.available ? 'upgrade' : 'install',
  }
}

const applyUpgradeMetadata = (
  info: ExecutorRuntimeEnvironment,
  plan: RuntimeEnvironmentUpgradePlan,
): ExecutorRuntimeEnvironment => {
  if (plan.supported) {
    return {
      ...info,
      upgradeSupported: true,
      upgradeAction: plan.action,
      upgradeStrategy: plan.strategy,
    }
  }
  return {
    ...info,
    upgradeSupported: false,
    upgradeAction: undefined,
    upgradeStrategy: undefined,
    upgradeUnsupportedCode: plan.code,
    upgradeUnsupportedReason: plan.reason,
  }
}

export const createRuntimeEnvironmentService = (options: RuntimeEnvironmentServiceDeps = {}) => {
  const resolvedDeps = {
    platform: options.platform ?? process.platform,
    resolveExecutable: options.resolveExecutable ?? resolveExecutable,
    resolveOpencodeExecutable: options.resolveOpencodeExecutable ?? resolveOpencodeExecutable,
    resolvePackagedOpencodeExecutable: options.resolvePackagedOpencodeExecutable ?? resolvePackagedOpencodeExecutable,
  }
  const runSyncCommand = options.runCommand ?? runCommand
  const runStreamingCommand = options.runStreamingCommand ?? defaultRunStreamingCommand
  const readPiVersion = options.readPiVersion ?? readPiVersionFromDisk
  const now = options.now ?? (() => new Date().toISOString())
  const upgradeTimeoutMs = options.upgradeTimeoutMs ?? DEFAULT_UPGRADE_TIMEOUT_MS
  const activeUpgrades = new Set<RuntimeEnvironmentId>()

  const probeWithContext = (workspaceRoot: string, context: ProbeContext): ExecutorRuntimeEnvironmentsSnapshot => {
    const inspectBinary = (
      environmentId: Extract<RuntimeEnvironmentId, 'opencode' | 'codex' | 'claude-code'>,
      executable: string | null,
    ): ExecutorRuntimeEnvironment => {
      const label = getRuntimeEnvironmentLabel(environmentId)
      let base: ExecutorRuntimeEnvironment
      if (!executable) {
        base = {
          id: environmentId,
          label,
          availability: 'missing',
          available: false,
          detail: `未检测到 ${label} 可执行文件。`,
          upgradeSupported: false,
        }
      } else {
        const versionResult = runSyncCommand(executable, ['--version'], { timeout: DEFAULT_VERSION_TIMEOUT_MS })
        if (!versionResult.ok) {
          base = {
            id: environmentId,
            label,
            availability: 'error',
            available: false,
            detail: trimTrailingLine(versionResult.stderr || versionResult.stdout || versionResult.error || `无法读取 ${label} 版本。`),
            upgradeSupported: false,
          }
        } else {
          const version = extractVersion(versionResult.stdout || versionResult.stderr)
          base = {
            id: environmentId,
            label,
            availability: 'available',
            available: true,
            version,
            upgradeSupported: false,
          }
        }
      }
      const plan = resolveRuntimeEnvironmentUpgradePlan(environmentId, context, { available: base.available })
      return applyUpgradeMetadata(base, plan)
    }

    const piVersion = readPiVersion()
    const piBase: ExecutorRuntimeEnvironment = piVersion
      ? {
          id: 'pi',
          label: getRuntimeEnvironmentLabel('pi'),
          availability: 'available',
          available: true,
          version: piVersion,
          detail: '@mariozechner/pi-coding-agent',
          upgradeSupported: false,
        }
      : {
          id: 'pi',
          label: getRuntimeEnvironmentLabel('pi'),
          availability: 'missing',
          available: false,
          detail: '未检测到 @mariozechner/pi-coding-agent。',
          upgradeSupported: false,
        }
    const piPlan = resolveRuntimeEnvironmentUpgradePlan('pi', context, { available: piBase.available })

    return {
      capturedAt: now(),
      environments: [
        inspectBinary('opencode', context.opencodeExecutable),
        inspectBinary('codex', resolvedDeps.resolveExecutable('codex')),
        inspectBinary('claude-code', resolvedDeps.resolveExecutable('claude')),
        applyUpgradeMetadata(piBase, piPlan),
      ],
    }
  }

  return {
    probe(input?: { workspaceRoot?: string }): ExecutorRuntimeEnvironmentsSnapshot {
      const workspaceRoot = input?.workspaceRoot?.trim() || options.workspaceRoot || process.cwd()
      return probeWithContext(workspaceRoot, resolveProbeContext(workspaceRoot, resolvedDeps))
    },

    async upgrade(input: {
      environmentId: RuntimeEnvironmentId
      workspaceRoot?: string
      onProgress?: (progress: RuntimeEnvironmentUpgradeProgress) => void
    }): Promise<ExecutorRuntimeEnvironmentUpgradeResult> {
      const startedAt = now()
      const environmentId = input.environmentId
      const progress: RuntimeEnvironmentUpgradeProgress[] = []
      const emit = (phase: RuntimeEnvironmentUpgradePhase, message: string, percent?: number) => {
        const event: RuntimeEnvironmentUpgradeProgress = {
          phase,
          ...(typeof percent === 'number' ? { percent } : {}),
          message,
          at: now(),
        }
        progress.push(event)
        try {
          input.onProgress?.(event)
        } catch {
          // Progress delivery must never break the upgrade itself.
        }
      }

      if (!isRuntimeEnvironmentId(environmentId)) {
        const error = '未知运行环境。'
        emit('failed', error)
        return {
          ok: false,
          environmentId,
          error,
          code: 'invalid_environment',
          progress,
          startedAt,
          finishedAt: now(),
        }
      }

      const label = getRuntimeEnvironmentLabel(environmentId)
      const workspaceRoot = input.workspaceRoot?.trim() || options.workspaceRoot || process.cwd()
      const context = resolveProbeContext(workspaceRoot, resolvedDeps)
      const before = probeWithContext(workspaceRoot, context).environments.find((item) => item.id === environmentId)
      const plan = resolveRuntimeEnvironmentUpgradePlan(environmentId, context, { available: Boolean(before?.available) })
      if (!plan.supported) {
        emit('failed', plan.reason)
        return {
          ok: false,
          environmentId,
          error: plan.reason,
          code: 'unsupported',
          previousVersion: before?.version,
          environment: before,
          progress,
          startedAt,
          finishedAt: now(),
        }
      }

      if (activeUpgrades.has(environmentId)) {
        const error = `${label} 正在升级中，请稍候。`
        return {
          ok: false,
          environmentId,
          error,
          code: 'busy',
          previousVersion: before?.version,
          environment: before,
          progress: [],
          startedAt,
          finishedAt: now(),
        }
      }

      activeUpgrades.add(environmentId)
      try {
        emit('preparing', `正在准备${plan.action === 'install' ? '安装' : '升级'} ${label}`, 5)
        emit('installing', `执行 ${plan.commandSummary}`, 15)

        const commandResult = await runStreamingCommand({
          command: plan.command,
          args: plan.args,
          timeoutMs: upgradeTimeoutMs,
          onOutput: (line) => {
            const normalized = truncateLine(line)
            if (normalized) {
              emit('installing', `${label}: ${normalized}`)
            }
          },
        })

        if (commandResult.timedOut) {
          const error = `${label} 升级超时。`
          emit('failed', error)
          return {
            ok: false,
            environmentId,
            error,
            code: 'timeout',
            previousVersion: before?.version,
            environment: before,
            progress,
            startedAt,
            finishedAt: now(),
          }
        }

        if (!commandResult.ok) {
          const detail = trimTrailingLine(commandResult.stderr || commandResult.stdout || commandResult.error || '')
          const error = detail
            ? `${label} 升级失败：${truncateLine(detail)}`
            : `${label} 升级失败（退出码 ${commandResult.code ?? 'unknown'}）。`
          emit('failed', error)
          return {
            ok: false,
            environmentId,
            error,
            code: 'command_failed',
            previousVersion: before?.version,
            environment: before,
            progress,
            startedAt,
            finishedAt: now(),
          }
        }

        emit('verifying', `正在验证 ${label} 版本`, 90)
        const afterContext = resolveProbeContext(workspaceRoot, resolvedDeps)
        const after = probeWithContext(workspaceRoot, afterContext).environments.find((item) => item.id === environmentId)
        if (!after?.available) {
          const error = `${label} 升级命令已结束，但未能验证到可用版本。`
          emit('failed', error)
          return {
            ok: false,
            environmentId,
            error,
            code: 'verify_failed',
            previousVersion: before?.version,
            environment: after ?? before,
            progress,
            startedAt,
            finishedAt: now(),
          }
        }

        const versionLabel = after.version ? `${label} v${after.version}` : label
        emit('succeeded', `已升级到 ${versionLabel}`, 100)
        return {
          ok: true,
          environmentId,
          previousVersion: before?.version,
          version: after.version,
          environment: after,
          progress,
          startedAt,
          finishedAt: now(),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        emit('failed', `${label} 升级失败：${truncateLine(message)}`)
        return {
          ok: false,
          environmentId,
          error: `${label} 升级失败：${truncateLine(message)}`,
          code: 'unexpected_error',
          previousVersion: before?.version,
          environment: before,
          progress,
          startedAt,
          finishedAt: now(),
        }
      } finally {
        activeUpgrades.delete(environmentId)
      }
    },
  }
}

export const RUNTIME_ENVIRONMENT_PROBE_ORDER = RUNTIME_ENVIRONMENT_IDS
export const defaultRuntimeEnvironmentService = createRuntimeEnvironmentService()
