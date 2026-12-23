// [INPUT]: OpenCode v2 CLI, worker runtime environment, config content, and prompt requests.
// [OUTPUT]: Model list and streamed prompt results for OpenCode 2.x CLI protocol.
// [POS]: OpenCode v2 CLI adapter for worker execution and model discovery.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseOpencodeConfigContent } from '@shared/opencode-config'
import type { ModelTokenUsage } from '@shared/types'
import { resolveSpawnableOpencodeExecutable } from '../../core/opencode-runtime'
import { shouldSpawnWithShellOnWindows, toAbortError } from '../agent-runner-shared'
import {
  OPENCODE_MISSING_TEXT_OUTPUT_ERROR_MESSAGE,
  getErrorText,
  logWorkerOpencodeDebug,
  type OpenCodePromptEvent,
} from './shared'

type OpencodeV2Runtime = {
  env: NodeJS.ProcessEnv
  cleanup: () => void
}

const createOpencodeV2Runtime = (
  configContent: string,
  runtimeEnv?: Record<string, string>,
  options?: { scoped?: boolean },
): OpencodeV2Runtime => {
  const configuredConfigHome = runtimeEnv?.XDG_CONFIG_HOME?.trim()
  let configHome = ''
  let cleanup: () => void = () => undefined

  if (configuredConfigHome) {
    configHome = options?.scoped
      ? path.join(configuredConfigHome, 'wemux-runs', randomUUID())
      : configuredConfigHome
    if (options?.scoped) {
      cleanup = () => rmSync(configHome, { recursive: true, force: true })
    }
  } else {
    configHome = mkdtempSync(path.join(os.tmpdir(), 'wemux-opencode-config-'))
    cleanup = () => rmSync(configHome, { recursive: true, force: true })
  }

  const configDir = path.join(configHome, 'opencode')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'opencode.json'),
    `${JSON.stringify(parseOpencodeConfigContent(configContent), null, 2)}\n`,
    'utf8',
  )

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(runtimeEnv ?? {}),
    XDG_CONFIG_HOME: configHome,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
  }
  delete env.OPENCODE_CONFIG_CONTENT
  delete env.OPENCODE_CONFIG_DIR
  delete env.OPENCODE_CONFIG

  return { env, cleanup }
}

const terminateChildProcess = (proc: ReturnType<typeof spawn>) => {
  if (!proc.pid) {
    return
  }

  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true })
    return
  }

  proc.kill('SIGTERM')
}

const runOpencodeV2Models = async (configContent: string, runtimeEnv?: Record<string, string>) => {
  const executable = resolveSpawnableOpencodeExecutable()
  if (!executable) {
    return { ok: false, stdout: '', stderr: '', error: '未检测到可执行的 OpenCode CLI。' }
  }
  const runtime = createOpencodeV2Runtime(configContent, runtimeEnv, { scoped: false })
  try {
    return await new Promise<{ ok: boolean; stdout: string; stderr: string; error?: string }>((resolve) => {
      const proc = spawn(executable, ['models', '--standalone'], {
        env: runtime.env,
        stdio: ['ignore', 'pipe', 'pipe'] as const,
        windowsHide: true,
        shell: shouldSpawnWithShellOnWindows(executable),
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (result: { ok: boolean; stdout: string; stderr: string; error?: string }) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => {
        terminateChildProcess(proc)
        finish({ ok: false, stdout, stderr, error: '读取 OpenCode v2 模型列表超时。' })
      }, 30_000)
      proc.stdout?.on('data', (chunk) => { stdout += chunk.toString() })
      proc.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
      proc.on('error', (error) => finish({ ok: false, stdout, stderr, error: error.message }))
      proc.on('close', (code) => finish({ ok: code === 0, stdout, stderr, error: code === 0 ? undefined : `opencode models exited with code ${code}` }))
    })
  } finally {
    runtime.cleanup()
  }
}

export const parseOpencodeV2ModelOutput = (
  stdout: string,
  fallbackDefaultModel?: string,
) => {
  const seen = new Set<string>()
  const models = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9_.-]+\/\S+$/.test(line))
    .filter((id) => {
      if (seen.has(id)) {
        return false
      }
      seen.add(id)
      return true
    })
    .map((id) => {
      const [providerId, ...rest] = id.split('/')
      const modelId = rest.join('/')
      return {
        id,
        label: id,
        providerId,
        modelId,
      }
    })

  const configuredDefaultModel = fallbackDefaultModel?.trim() || ''
  const defaultModel = models.length === 0 || models.some((model) => model.id === configuredDefaultModel)
    ? configuredDefaultModel
    : (models[0]?.id || '')

  return {
    models: models.map((model) => ({
      ...model,
      isDefault: model.id === defaultModel,
    })),
    defaultModel,
  }
}

export const listOpencodeV2Models = async (
  configContent: string,
  runtimeEnv?: Record<string, string>,
  fallbackDefaultModel?: string,
) => {
  const result = await runOpencodeV2Models(configContent, runtimeEnv)
  if (!result.ok) {
    return {
      models: [],
      defaultModel: fallbackDefaultModel?.trim() || '',
      message: result.stderr.trim() || result.error || '读取 OpenCode v2 模型列表失败。',
    }
  }

  const parsed = parseOpencodeV2ModelOutput(result.stdout, fallbackDefaultModel)
  return {
    ...parsed,
    message: parsed.models.length > 0 ? undefined : (result.stderr.trim() || '未读取到可用模型。'),
  }
}

const parseV2Event = (line: string) => {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  try {
    return JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return null
  }
}

const readV2Error = (event: Record<string, unknown>) => {
  const error = event.error
  if (typeof error === 'string') {
    return error
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message
    }
    if (record.data && typeof record.data === 'object') {
      const dataMessage = (record.data as Record<string, unknown>).message
      if (typeof dataMessage === 'string' && dataMessage.trim()) {
        return dataMessage
      }
    }
  }
  return getErrorText(error)
}

const readUsageFromStepFinish = (part: Record<string, unknown>): ModelTokenUsage | undefined => {
  const tokens = part.tokens && typeof part.tokens === 'object' ? part.tokens as Record<string, unknown> : null
  if (!tokens) {
    return undefined
  }
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
  const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache as Record<string, unknown> : null
  const inputTokens = count(tokens.input)
  const outputTokens = count(tokens.output)
  const reasoningTokens = count(tokens.reasoning)
  const cacheReadTokens = count(cache?.read)
  const cacheWriteTokens = count(cache?.write)
  if (inputTokens <= 0 && outputTokens <= 0 && reasoningTokens <= 0) {
    return undefined
  }
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: reasoningTokens > 0 ? reasoningTokens : undefined,
    cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : undefined,
    cacheWriteTokens: cacheWriteTokens > 0 ? cacheWriteTokens : undefined,
    totalTokens: inputTokens + outputTokens + reasoningTokens,
  }
}

const mergeUsage = (current: ModelTokenUsage | undefined, next: ModelTokenUsage | undefined) => {
  if (!next) {
    return current
  }
  if (!current) {
    return next
  }
  const inputTokens = current.inputTokens + next.inputTokens
  const outputTokens = current.outputTokens + next.outputTokens
  const reasoningTokens = (current.reasoningTokens ?? 0) + (next.reasoningTokens ?? 0)
  const cacheReadTokens = (current.cacheReadTokens ?? 0) + (next.cacheReadTokens ?? 0)
  const cacheWriteTokens = (current.cacheWriteTokens ?? 0) + (next.cacheWriteTokens ?? 0)
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: reasoningTokens > 0 ? reasoningTokens : undefined,
    cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : undefined,
    cacheWriteTokens: cacheWriteTokens > 0 ? cacheWriteTokens : undefined,
    totalTokens: inputTokens + outputTokens + reasoningTokens,
  }
}

export const runOpencodeV2Prompt = async (params: {
  cwd: string
  title: string
  prompt: string
  resumeSessionId?: string
  agent?: string
  executionModel?: string
  configContent: string
  runtimeEnv?: Record<string, string>
  signal?: AbortSignal
  onEvent?: (event: OpenCodePromptEvent) => void
}): Promise<{
  ok: boolean
  output: string
  sessionId?: string
  aborted?: boolean
  usage?: ModelTokenUsage
}> => {
  const executable = resolveSpawnableOpencodeExecutable()
  if (!executable) {
    throw new Error('未检测到可执行的 OpenCode CLI。')
  }
  const runtime = createOpencodeV2Runtime(params.configContent, params.runtimeEnv, { scoped: true })
  const args = ['run', '--standalone', '--format', 'json']
  if (params.resumeSessionId?.trim()) {
    args.push('--session', params.resumeSessionId.trim())
  }
  if (params.executionModel?.trim()) {
    args.push('--model', params.executionModel.trim())
  }
  if (params.agent?.trim()) {
    args.push('--agent', params.agent.trim())
  }

  try {
    return await new Promise((resolve, reject) => {
      if (params.signal?.aborted) {
        reject(toAbortError(params.signal))
        return
      }

      logWorkerOpencodeDebug('v2-prompt:start', {
        cwd: params.cwd,
        title: params.title,
        executionModel: params.executionModel || 'default',
        agent: params.agent || 'default',
        promptPreview: params.prompt.slice(0, 200),
      })

      const proc = spawn(executable, args, {
        cwd: params.cwd,
        env: runtime.env,
        stdio: ['pipe', 'pipe', 'pipe'] as const,
        windowsHide: true,
        shell: shouldSpawnWithShellOnWindows(executable),
      })

      let sessionId = params.resumeSessionId?.trim() || ''
      let errorMessage = ''
      let rawStdout = ''
      let rawStderr = ''
      let settled = false
      let sawOutput = false
      let aborted = false
      let inactivityTimer: ReturnType<typeof setTimeout> | undefined
      const partTextById = new Map<string, string>()
      const partOrder: string[] = []
      const emittedMessageIds = new Set<string>()
      let usage: ModelTokenUsage | undefined

      const resetInactivityTimer = () => {
        if (inactivityTimer) {
          clearTimeout(inactivityTimer)
        }
        inactivityTimer = setTimeout(() => {
          if (settled) {
            return
          }
          errorMessage = 'OpenCode 会话已启动，但在 120000ms 内没有返回事件或文本输出。'
          terminateChildProcess(proc)
        }, 120_000)
      }

      const finish = (handler: () => void) => {
        if (settled) {
          return
        }
        settled = true
        if (inactivityTimer) {
          clearTimeout(inactivityTimer)
        }
        params.signal?.removeEventListener('abort', handleAbort)
        handler()
      }

      const handleAbort = () => {
        aborted = true
        terminateChildProcess(proc)
      }
      params.signal?.addEventListener('abort', handleAbort, { once: true })

      const emitMessageUpdate = (messageId: string, eventSessionId: string) => {
        if (!messageId || emittedMessageIds.has(messageId)) {
          return
        }
        emittedMessageIds.add(messageId)
        params.onEvent?.({
          type: 'message.updated',
          properties: {
            info: {
              id: messageId,
              sessionID: eventSessionId,
              role: 'assistant',
              time: { created: Date.now() },
            },
          },
        })
      }

      const emitTextPart = (partId: string, messageId: string, eventSessionId: string, text: string) => {
        params.onEvent?.({
          type: 'message.part.updated',
          properties: {
            part: {
              id: partId,
              sessionID: eventSessionId,
              messageID: messageId,
              type: 'text',
              text,
            },
          },
        })
      }

      const processLine = (line: string) => {
        const event = parseV2Event(line)
        if (!event) {
          return
        }
        resetInactivityTimer()

        const eventType = typeof event.type === 'string' ? event.type : ''
        const eventSessionId = typeof event.sessionID === 'string' && event.sessionID.trim()
          ? event.sessionID.trim()
          : (event.part && typeof event.part === 'object'
              ? String((event.part as Record<string, unknown>).sessionID || '')
              : '')
        if (eventSessionId && !sessionId) {
          sessionId = eventSessionId
        }
        if (eventSessionId && eventSessionId !== sessionId && sessionId) {
          return
        }

        if (eventType === 'error') {
          errorMessage = readV2Error(event)
          return
        }

        if (eventType === 'text') {
          const part = event.part && typeof event.part === 'object' ? event.part as Record<string, unknown> : null
          const text = typeof part?.text === 'string' ? part.text : ''
          if (!text) {
            return
          }
          sawOutput = true
          const partId = typeof part?.id === 'string' && part.id
            ? part.id
            : `${String(part?.messageID || 'assistant')}:text`
          const messageId = typeof part?.messageID === 'string' && part.messageID
            ? part.messageID
            : `${sessionId || 'session'}:assistant`
          if (!partTextById.has(partId)) {
            partOrder.push(partId)
          }
          partTextById.set(partId, text)
          emitMessageUpdate(messageId, eventSessionId || sessionId)
          emitTextPart(partId, messageId, eventSessionId || sessionId, text)
          return
        }

        if (eventType === 'step_finish') {
          const part = event.part && typeof event.part === 'object' ? event.part as Record<string, unknown> : null
          usage = mergeUsage(usage, part ? readUsageFromStepFinish(part) : undefined)
        }
      }

      resetInactivityTimer()
      if (proc.stdout) {
        const reader = createInterface({ input: proc.stdout })
        reader.on('line', (line) => {
          rawStdout += `${line}\n`
          processLine(line)
        })
      }
      proc.stderr?.on('data', (chunk) => {
        rawStderr += chunk.toString()
      })
      proc.on('error', (error) => {
        finish(() => reject(error))
      })
      proc.on('close', (code) => {
        finish(() => {
          if (aborted || params.signal?.aborted) {
            reject(toAbortError(params.signal))
            return
          }
          if (errorMessage) {
            reject(new Error(errorMessage))
            return
          }
          if (code !== 0) {
            reject(new Error(rawStderr.trim() || rawStdout.trim() || `OpenCode v2 执行失败（退出码 ${code}）`))
            return
          }

          const output = partOrder.map((partId) => partTextById.get(partId) ?? '').join('')
          if (!sawOutput || !output.trim()) {
            reject(new Error(OPENCODE_MISSING_TEXT_OUTPUT_ERROR_MESSAGE))
            return
          }

          logWorkerOpencodeDebug('v2-prompt:finish', {
            cwd: params.cwd,
            sessionId,
            outputPreview: output.slice(0, 200),
          })
          params.onEvent?.({
            type: 'session.idle',
            properties: {
              sessionID: sessionId,
            },
          })
          resolve({
            ok: true,
            output,
            sessionId: sessionId || undefined,
            usage,
          })
        })
      })

      proc.stdin?.end(params.prompt)
    })
  } finally {
    runtime.cleanup()
  }
}
