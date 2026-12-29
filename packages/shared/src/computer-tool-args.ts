// [INPUT]: Raw MCP tool arguments and Computer tool names.
// [OUTPUT]: Zod schemas/raw shapes plus a validated, normalized tool argument parser returning structured ComputerToolError.
// [POS]: Cross-surface argument validation for MCP registration, server tool service, and worker schema checks.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { z } from 'zod'

import type { ComputerToolError, ComputerToolName } from './types/computer'
import { COMPUTER_TOOL_LIMITS } from './computer-policy'

const coordinateSpaceSchema = z.enum(['logical', 'normalized'])
const modifierSchema = z.enum(['cmd', 'ctrl', 'alt', 'shift', 'fn'])
const buttonSchema = z.enum(['left', 'right', 'middle'])
const displayIdSchema = z.string().trim().min(1).max(128)
const windowIdSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, 'windowId 格式无效（仅字母、数字、下划线、连字符）。')
const snapshotIdSchema = z.string().trim().regex(/^[a-zA-Z0-9_-]{8,64}$/, 'snapshotId 格式无效。')
const elementRefSchema = z.string().trim().regex(/^e\d{1,4}$/, 'ref 必须来自最近一次 read_window 快照（如 e3）。')

const pointFields = {
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  coordinateSpace: coordinateSpaceSchema.optional(),
  displayId: displayIdSchema.optional(),
}

export const computerToolInputShapes = {
  'computer.info': {
    include: z.array(z.enum(['displays', 'cursor', 'activeWindow', 'permissions', 'lease'])).max(8).optional(),
  },
  'computer.screenshot': {
    displayId: displayIdSchema.optional(),
    region: z.object({
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().positive(),
      height: z.number().finite().positive(),
    }).optional(),
    monitor: z.enum(['primary', 'all']).optional(),
    format: z.enum(['jpeg', 'webp', 'png']).optional(),
    quality: z.number().int().min(1).max(COMPUTER_TOOL_LIMITS.maxScreenshotQuality).optional(),
    maxLongEdge: z.number().int().min(320).max(COMPUTER_TOOL_LIMITS.maxScreenshotLongEdge).optional(),
    saveToWorkspace: z.boolean().optional(),
  },
  'computer.cursor': {},
  'computer.list_windows': {
    app: z.string().trim().max(200).optional(),
    includeOffscreen: z.boolean().optional(),
  },
  'computer.active_window': {},
  'computer.read_window': {
    windowId: windowIdSchema,
    maxDepth: z.number().int().min(0).max(COMPUTER_TOOL_LIMITS.maxWindowSnapshotDepth).optional(),
    maxElements: z.number().int().min(1).max(COMPUTER_TOOL_LIMITS.maxWindowSnapshotElements).optional(),
  },
  'computer.act_window': {
    windowId: windowIdSchema,
    snapshotId: snapshotIdSchema,
    ref: elementRefSchema,
    action: z.enum(['press', 'set_text']),
    text: z.string().min(1).max(COMPUTER_TOOL_LIMITS.maxTypeTextChars).optional(),
  },
  'computer.move': {
    x: z.number().finite(),
    y: z.number().finite(),
    coordinateSpace: coordinateSpaceSchema.optional(),
    displayId: displayIdSchema.optional(),
  },
  'computer.click': {
    ...pointFields,
    button: buttonSchema.optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
    modifiers: z.array(modifierSchema).max(COMPUTER_TOOL_LIMITS.maxKeyModifiers).optional(),
  },
  'computer.double_click': {
    ...pointFields,
    button: buttonSchema.optional(),
    modifiers: z.array(modifierSchema).max(COMPUTER_TOOL_LIMITS.maxKeyModifiers).optional(),
  },
  'computer.right_click': {
    ...pointFields,
    modifiers: z.array(modifierSchema).max(COMPUTER_TOOL_LIMITS.maxKeyModifiers).optional(),
  },
  'computer.type': {
    text: z.string().min(1).max(COMPUTER_TOOL_LIMITS.maxTypeTextChars),
    secret: z.boolean().optional(),
    submit: z.boolean().optional(),
    intervalMs: z.number().int().min(0).max(COMPUTER_TOOL_LIMITS.maxTypingIntervalMs).optional(),
  },
  'computer.key': {
    key: z.string().trim().min(1).max(32),
    modifiers: z.array(modifierSchema).max(COMPUTER_TOOL_LIMITS.maxKeyModifiers).optional(),
  },
  'computer.scroll': {
    ...pointFields,
    deltaX: z.number().finite().min(-COMPUTER_TOOL_LIMITS.maxScrollAmount * 120).max(COMPUTER_TOOL_LIMITS.maxScrollAmount * 120).optional(),
    deltaY: z.number().finite().min(-COMPUTER_TOOL_LIMITS.maxScrollAmount * 120).max(COMPUTER_TOOL_LIMITS.maxScrollAmount * 120).optional(),
    direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    amount: z.number().int().min(1).max(COMPUTER_TOOL_LIMITS.maxScrollAmount).optional(),
  },
  'computer.launch_app': {
    app: z.string().trim().min(1).max(240).optional(),
    file: z.string().trim().min(1).max(1024).optional(),
    args: z.array(z.string().max(512)).max(COMPUTER_TOOL_LIMITS.maxLaunchArgs).optional(),
    waitForWindowMs: z.number().int().min(0).max(COMPUTER_TOOL_LIMITS.maxLaunchWaitMs).optional(),
  },
  'computer.wait': {
    ms: z.number().int().min(0).max(COMPUTER_TOOL_LIMITS.maxWaitMs),
  },
  'computer.request_control': {
    waitForFreeMs: z.number().int().min(0).max(COMPUTER_TOOL_LIMITS.maxRequestControlWaitMs).optional(),
  },
  'computer.release_control': {},
} satisfies Record<ComputerToolName, z.ZodRawShape>

export const computerToolInputSchemas = Object.fromEntries(
  Object.entries(computerToolInputShapes).map(([tool, shape]) => [tool, z.object(shape)]),
) as Record<ComputerToolName, z.ZodObject<z.ZodRawShape>>

const KEY_WHITELIST = new Set([
  'Enter', 'Tab', 'Escape', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', 'Space',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'Up', 'Down', 'Left', 'Right', 'Esc', 'Return',
])
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Command', 'Option'])

const normalizeKeyName = (key: string) => {
  const trimmed = key.trim()
  if (trimmed.length === 1) {
    return trimmed
  }
  const lower = trimmed.toLowerCase()
  const canonical = [...KEY_WHITELIST, ...MODIFIER_KEYS].find((item) => item.toLowerCase() === lower)
  return canonical ?? null
}

const invalidArgs = (message: string): ComputerToolError => ({
  code: 'invalid_arguments',
  message,
})

export const parseComputerToolArguments = (
  tool: ComputerToolName,
  raw: unknown,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: ComputerToolError } => {
  const schema = computerToolInputSchemas[tool]
  if (!schema) {
    return { ok: false, error: invalidArgs('未知的电脑工具。') }
  }
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  // Reject caller-supplied target identity; server resolves it from runtimeAgentId binding.
  if ('computerId' in input || 'ownerUserId' in input || 'botId' in input) {
    return { ok: false, error: invalidArgs('工具参数不能指定目标电脑或账号，服务端会按绑定解析。') }
  }
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      error: invalidArgs(issue ? `${issue.path.join('.') || '参数'}: ${issue.message}` : '参数校验失败。'),
    }
  }
  const args = parsed.data as Record<string, unknown>

  if (tool === 'computer.key') {
    const key = normalizeKeyName(String(args.key ?? ''))
    if (!key) {
      return { ok: false, error: invalidArgs('不支持的按键。') }
    }
    args.key = key
  }

  if (tool === 'computer.launch_app') {
    if (!args.app && !args.file) {
      return { ok: false, error: invalidArgs('launch_app 需要 app 或 file。') }
    }
    if (Array.isArray(args.args) && args.args.some((arg) => typeof arg === 'string' && /[|;&`$<>]/.test(arg))) {
      // Never allow shell metacharacter payloads in launch args; worker uses execFile-style APIs,
      // but reject early so an unsafe call cannot reach any platform adapter.
      return { ok: false, error: invalidArgs('launch_app 参数不能包含 shell 元字符。') }
    }
  }

  if (tool === 'computer.scroll') {
    const hasDelta = typeof args.deltaX === 'number' || typeof args.deltaY === 'number'
    const hasDirection = typeof args.direction === 'string'
    if (!hasDelta && !hasDirection) {
      return { ok: false, error: invalidArgs('scroll 需要 direction 或 deltaX/deltaY。') }
    }
  }

  if (tool === 'computer.click' || tool === 'computer.double_click' || tool === 'computer.right_click') {
    const hasX = typeof args.x === 'number'
    const hasY = typeof args.y === 'number'
    if (hasX !== hasY) {
      return { ok: false, error: invalidArgs('x 与 y 必须同时提供。') }
    }
    if (!hasX && tool === 'computer.click' && (args.button === 'right' || args.clickCount !== undefined)) {
      // Defaults to current cursor; allowed.
    }
  }

  if ((tool === 'computer.move') && (typeof args.x !== 'number' || typeof args.y !== 'number')) {
    return { ok: false, error: invalidArgs('move 需要 x 与 y。') }
  }

  if (tool === 'computer.type' && typeof args.text === 'string' && args.text.length === 0) {
    return { ok: false, error: invalidArgs('text 不能为空。') }
  }

  if (tool === 'computer.act_window') {
    const action = args.action
    if (action === 'set_text' && typeof args.text !== 'string') {
      return { ok: false, error: invalidArgs('set_text 需要 text。') }
    }
    if (action === 'press' && args.text !== undefined) {
      // One action per snapshot: press must not smuggle text; use a fresh read_window + set_text.
      return { ok: false, error: invalidArgs('press 不接受 text；如需输入文本请重新读取窗口后使用 set_text。') }
    }
  }

  return { ok: true, args }
}
