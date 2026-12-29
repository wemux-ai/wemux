// [INPUT]: Computer tool name, validated arguments, binding permissions, and optional active window metadata.
// [OUTPUT]: Normalized permissions, risk tier/approval decisions, tool timeouts/limits, and redacted audit/event payloads.
// [POS]: Shared safety policy for BOT Computer tools; server and worker consume the same pure decision rules.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  DEFAULT_BOT_COMPUTER_PERMISSIONS,
  type BotComputerPermissions,
  type BotComputerPermissionsPatch,
  type ComputerTargetWindowPolicy,
  type ComputerToolName,
  type ComputerWindowInfo,
} from './types/computer'

export type ComputerToolRiskTier = 'read_only' | 'normal_input' | 'confirm' | 'sensitive' | 'forbidden'

export type ComputerToolPolicyDecision = {
  tier: ComputerToolRiskTier
  decision: 'allow' | 'ask' | 'deny'
  reason: string
}

export const COMPUTER_TOOL_NAMES: ComputerToolName[] = [
  'computer.info',
  'computer.screenshot',
  'computer.cursor',
  'computer.list_windows',
  'computer.active_window',
  'computer.read_window',
  'computer.act_window',
  'computer.move',
  'computer.click',
  'computer.double_click',
  'computer.right_click',
  'computer.type',
  'computer.key',
  'computer.scroll',
  'computer.launch_app',
  'computer.wait',
  'computer.request_control',
  'computer.release_control',
]

export const COMPUTER_READ_ONLY_TOOLS = new Set<ComputerToolName>([
  'computer.info',
  'computer.screenshot',
  'computer.cursor',
  'computer.list_windows',
  'computer.active_window',
  'computer.read_window',
  'computer.wait',
])

export const COMPUTER_INPUT_TOOLS = new Set<ComputerToolName>([
  'computer.act_window',
  'computer.move',
  'computer.click',
  'computer.double_click',
  'computer.right_click',
  'computer.type',
  'computer.key',
  'computer.scroll',
  'computer.launch_app',
])

export const COMPUTER_LEASE_EXEMPT_TOOLS = new Set<ComputerToolName>([
  'computer.info',
  'computer.screenshot',
  'computer.cursor',
  'computer.list_windows',
  'computer.active_window',
  'computer.read_window',
  'computer.wait',
  'computer.request_control',
  'computer.release_control',
])

export const COMPUTER_TOOL_TIMEOUTS_MS: Record<ComputerToolName, number> = {
  'computer.info': 12_000,
  'computer.screenshot': 15_000,
  'computer.cursor': 10_000,
  'computer.list_windows': 12_000,
  'computer.active_window': 10_000,
  'computer.read_window': 15_000,
  'computer.act_window': 20_000,
  'computer.move': 10_000,
  'computer.click': 12_000,
  'computer.double_click': 12_000,
  'computer.right_click': 12_000,
  'computer.type': 15_000,
  'computer.key': 10_000,
  'computer.scroll': 12_000,
  'computer.launch_app': 20_000,
  'computer.wait': 12_000,
  'computer.request_control': 8_000,
  'computer.release_control': 8_000,
}

export const COMPUTER_TOOL_LIMITS = {
  maxTypeTextChars: 4_000,
  maxTypingIntervalMs: 50,
  maxWaitMs: 10_000,
  maxLaunchArgs: 16,
  maxLaunchWaitMs: 10_000,
  maxRequestControlWaitMs: 5_000,
  maxScreenshotBytes: 768 * 1024,
  maxScreenshotBase64Bytes: 1024 * 1024,
  maxScreenshotLongEdge: 1_920,
  defaultScreenshotLongEdge: 1_280,
  maxScreenshotPixels: 1_920 * 1_200,
  maxScreenshotQuality: 90,
  defaultScreenshotQuality: 75,
  maxKeyModifiers: 6,
  maxScrollAmount: 20,
  maxDisplayCount: 16,
  maxWindowSnapshotDepth: 12,
  defaultWindowSnapshotDepth: 8,
  maxWindowSnapshotElements: 400,
  defaultWindowSnapshotElements: 250,
  maxWindowValueChars: 400,
  maxWindowTextTitleChars: 200,
  windowSnapshotTtlMs: 15_000,
  maxWindowSnapshots: 24,
} as const

export const COMPUTER_RATE_LIMITS = {
  inputPerSecond: 10,
  inputBurst: 20,
  inputPerMinute: 600,
  launchPerMinute: 3,
  requestControlPerMinute: 10,
  screenshotPerSecond: 2,
  screenshotPerMinute: 30,
  maxPendingApprovalsPerBot: 1,
} as const

export const DEFAULT_COMPUTER_APPROVAL_TIMEOUT_MS = 120_000
export const DEFAULT_COMPUTER_TOOL_TIMEOUT_MS = 15_000

const normalizeAppToken = (value: string) => value.trim().toLowerCase()

const normalizeAppList = (values?: string[]) => {
  if (!values) {
    return undefined
  }
  const normalized = Array.from(new Set(values.map(normalizeAppToken).filter(Boolean))).slice(0, 64)
  return normalized.length > 0 ? normalized : undefined
}

const normalizeDisplayList = (values?: number[]) => {
  if (!values) {
    return undefined
  }
  const normalized = Array.from(new Set(values.filter((value) => Number.isInteger(value) && value >= 0))).slice(0, COMPUTER_TOOL_LIMITS.maxDisplayCount)
  return normalized.length > 0 ? normalized : undefined
}

export const normalizeComputerPermissions = (
  input?: BotComputerPermissionsPatch | Partial<BotComputerPermissions> | null,
): BotComputerPermissions => {
  const raw = input && typeof input === 'object' ? input : {}
  const base = DEFAULT_BOT_COMPUTER_PERMISSIONS
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    screenshot: typeof raw.screenshot === 'boolean' ? raw.screenshot : base.screenshot,
    windowInfo: typeof raw.windowInfo === 'boolean' ? raw.windowInfo : base.windowInfo,
    input: typeof raw.input === 'boolean' ? raw.input : base.input,
    launchApps: raw.launchApps === 'deny' || raw.launchApps === 'ask' || raw.launchApps === 'allow'
      ? raw.launchApps
      : base.launchApps,
    sensitiveActions: raw.sensitiveActions === 'deny' || raw.sensitiveActions === 'ask'
      ? raw.sensitiveActions
      : base.sensitiveActions,
    ...(normalizeAppList(raw.allowedApps) ? { allowedApps: normalizeAppList(raw.allowedApps) } : {}),
    ...(normalizeAppList(raw.deniedApps) ? { deniedApps: normalizeAppList(raw.deniedApps) } : {}),
    ...(normalizeDisplayList(raw.allowedDisplays) ? { allowedDisplays: normalizeDisplayList(raw.allowedDisplays) } : {}),
    ...(typeof raw.maxInputActionsPerMinute === 'number' && Number.isFinite(raw.maxInputActionsPerMinute)
      ? { maxInputActionsPerMinute: Math.max(1, Math.min(COMPUTER_RATE_LIMITS.inputPerMinute, Math.floor(raw.maxInputActionsPerMinute))) }
      : {}),
  }
}

/**
 * Re-check a window-targeted input against the control-plane target policy using the live window.
 * Used by the worker immediately before a single action, so the window cannot drift into a denied,
 * non-allowed, or unapproved sensitive app between server preflight and execution.
 */
export const classifyComputerTargetWindowAction = (params: {
  window?: Pick<ComputerWindowInfo, 'appName' | 'bundleId' | 'title'> | null
  policy?: ComputerTargetWindowPolicy
}): { decision: 'allow' | 'deny' | 'ask'; reason: string } => {
  const policy = params.policy
  if (!policy) {
    return { decision: 'allow', reason: 'no_target_policy' }
  }
  const permissions: BotComputerPermissions = {
    ...DEFAULT_BOT_COMPUTER_PERMISSIONS,
    sensitiveActions: policy.sensitiveActions === 'deny' ? 'deny' : 'ask',
    ...(policy.allowedApps?.length ? { allowedApps: normalizeAppList(policy.allowedApps) } : {}),
    ...(policy.deniedApps?.length ? { deniedApps: normalizeAppList(policy.deniedApps) } : {}),
  }
  if (isDeniedComputerApp(permissions, params.window?.appName, params.window?.bundleId)) {
    return { decision: 'deny', reason: 'app_denied' }
  }
  if (!isAllowedComputerApp(permissions, params.window?.appName, params.window?.bundleId)) {
    return { decision: 'deny', reason: 'app_not_allowed' }
  }
  if (isSensitiveComputerApp(params.window)) {
    if (permissions.sensitiveActions === 'deny') {
      return { decision: 'deny', reason: 'sensitive_actions_denied' }
    }
    if (policy.sensitiveApprovalGranted !== true) {
      return { decision: 'ask', reason: 'sensitive_app_requires_approval' }
    }
  }
  return { decision: 'allow', reason: 'target_window_allowed' }
}

const SENSITIVE_APP_PATTERNS = [
  '1password',
  'bitwarden',
  'lastpass',
  'keepass',
  'dashlane',
  'keychain',
  'passwords',
  'keychain access',
  'system settings',
  'system preferences',
  'control panel',
  'settings',
  'login',
  'sign in',
  'bank',
  'banking',
  'paypal',
  'venmo',
  'stripe',
  'checkout',
  'payment',
  'wallet',
  'coinbase',
  'binance',
  'terminal',
  'iterm',
  'warp',
  'mail',
  'outlook',
  'messages',
  'whatsapp',
  'telegram',
  'discord',
  'slack',
] as const

const SENSITIVE_WINDOW_TITLE_PATTERNS = [
  'password',
  'passcode',
  'one-time',
  'verification code',
  'otp',
  'checkout',
  'payment',
  'credit card',
  'bank',
  'login',
  'sign in',
  'delete',
  'trash',
  'erase',
  'confirm deletion',
] as const

export const isSensitiveComputerApp = (value?: { appName?: string; bundleId?: string; title?: string } | null) => {
  if (!value) {
    return false
  }
  const appText = `${value.appName ?? ''} ${value.bundleId ?? ''}`.toLowerCase()
  if (appText.trim() && SENSITIVE_APP_PATTERNS.some((pattern) => appText.includes(pattern))) {
    return true
  }
  const titleText = `${value.title ?? ''}`.toLowerCase()
  return titleText.trim().length > 0 && SENSITIVE_WINDOW_TITLE_PATTERNS.some((pattern) => titleText.includes(pattern))
}

export const isDeniedComputerApp = (permissions: BotComputerPermissions, appName?: string, bundleId?: string) => {
  const haystack = `${appName ?? ''} ${bundleId ?? ''}`.toLowerCase()
  if (!haystack.trim() || !permissions.deniedApps?.length) {
    return false
  }
  return permissions.deniedApps.some((denied) => haystack.includes(denied))
}

export const isAllowedComputerApp = (permissions: BotComputerPermissions, appName?: string, bundleId?: string) => {
  if (!permissions.allowedApps?.length) {
    return true
  }
  const haystack = `${appName ?? ''} ${bundleId ?? ''}`.toLowerCase()
  return permissions.allowedApps.some((allowed) => haystack.includes(allowed))
}

const SYSTEM_HOTKEY_MODIFIERS = new Set(['cmd', 'meta', 'command', 'ctrl', 'control', 'alt', 'option', 'super'])
const SYSTEM_HOTKEY_KEYS = new Set([
  'q', 'w', 'space', 'tab', 'escape', 'esc', 'delete', 'backspace', 'f4', 'f11', 'f12',
])

export const isSystemLevelHotkey = (key: unknown, modifiers: unknown) => {
  if (typeof key !== 'string') {
    return false
  }
  const normalizedKey = key.trim().toLowerCase()
  const normalizedModifiers = Array.isArray(modifiers)
    ? modifiers.filter((item): item is string => typeof item === 'string').map((item) => item.trim().toLowerCase())
    : []
  if (!SYSTEM_HOTKEY_KEYS.has(normalizedKey)) {
    return normalizedKey === 'enter' && normalizedModifiers.includes('cmd')
  }
  if (normalizedKey === 'delete' || normalizedKey === 'backspace') {
    return normalizedModifiers.some((modifier) => SYSTEM_HOTKEY_MODIFIERS.has(modifier))
  }
  if (normalizedKey === 'space' || normalizedKey === 'tab') {
    return normalizedModifiers.some((modifier) => (
      modifier === 'cmd' || modifier === 'meta' || modifier === 'command' || modifier === 'alt' || modifier === 'option'
    ))
  }
  if (normalizedKey === 'q' || normalizedKey === 'w' || normalizedKey === 'escape' || normalizedKey === 'esc') {
    return normalizedModifiers.some((modifier) => SYSTEM_HOTKEY_MODIFIERS.has(modifier))
  }
  return normalizedModifiers.length >= 2 && normalizedModifiers.some((modifier) => (
    modifier === 'cmd' || modifier === 'ctrl' || modifier === 'meta' || modifier === 'super'
  ))
}

export const isDeleteLikeKeyAction = (args: Record<string, unknown>, activeWindow?: { appName?: string; title?: string } | null) => {
  const key = typeof args.key === 'string' ? args.key.trim().toLowerCase() : ''
  if (key === 'delete' || key === 'backspace') {
    return true
  }
  const title = `${activeWindow?.title ?? ''}`.toLowerCase()
  return title.includes('delete') || title.includes('trash') || title.includes('confirm deletion')
}

export const classifyComputerToolRisk = (params: {
  tool: ComputerToolName
  args: Record<string, unknown>
  permissions: BotComputerPermissions
  activeWindow?: Pick<ComputerWindowInfo, 'appName' | 'bundleId' | 'title'> | null
}): ComputerToolPolicyDecision => {
  const { tool, args, permissions, activeWindow } = params
  if (!permissions.enabled) {
    return { tier: 'forbidden', decision: 'deny', reason: 'permission_denied' }
  }

  if (COMPUTER_READ_ONLY_TOOLS.has(tool)) {
    if ((tool === 'computer.screenshot') && !permissions.screenshot) {
      return { tier: 'read_only', decision: 'deny', reason: 'permission_denied' }
    }
    if ((tool === 'computer.list_windows' || tool === 'computer.active_window' || tool === 'computer.read_window' || tool === 'computer.info') && !permissions.windowInfo && tool !== 'computer.info') {
      return { tier: 'read_only', decision: 'deny', reason: 'permission_denied' }
    }
    if (tool === 'computer.read_window') {
      // Window snapshots may expose document/UI content, so reads use the same target-app and
      // sensitive-window classification as window-targeted input, against the target window.
      if (isDeniedComputerApp(permissions, activeWindow?.appName, activeWindow?.bundleId)) {
        return { tier: 'forbidden', decision: 'deny', reason: 'app_denied' }
      }
      if (!isAllowedComputerApp(permissions, activeWindow?.appName, activeWindow?.bundleId)) {
        return { tier: 'forbidden', decision: 'deny', reason: 'app_not_allowed' }
      }
      if (isSensitiveComputerApp(activeWindow)) {
        return permissions.sensitiveActions === 'deny'
          ? { tier: 'sensitive', decision: 'deny', reason: 'sensitive_actions_denied' }
          : { tier: 'sensitive', decision: 'ask', reason: 'sensitive_app_requires_approval' }
      }
    }
    return { tier: 'read_only', decision: 'allow', reason: 'read_only' }
  }

  if (tool === 'computer.request_control' || tool === 'computer.release_control') {
    if (!permissions.input) {
      return { tier: 'normal_input', decision: 'deny', reason: 'permission_denied' }
    }
    return { tier: 'normal_input', decision: 'allow', reason: 'lease_control' }
  }

  if (COMPUTER_INPUT_TOOLS.has(tool)) {
    if (!permissions.input) {
      return { tier: 'forbidden', decision: 'deny', reason: 'permission_denied' }
    }
  }

  if (isDeniedComputerApp(permissions, activeWindow?.appName, activeWindow?.bundleId)) {
    return { tier: 'forbidden', decision: 'deny', reason: 'app_denied' }
  }

  if (tool === 'computer.act_window' && !isAllowedComputerApp(permissions, activeWindow?.appName, activeWindow?.bundleId)) {
    return { tier: 'forbidden', decision: 'deny', reason: 'app_not_allowed' }
  }

  if (tool === 'computer.launch_app') {
    const app = typeof args.app === 'string' ? args.app : undefined
    const file = typeof args.file === 'string' ? args.file : undefined
    if (!isAllowedComputerApp(permissions, app, undefined)) {
      return { tier: 'forbidden', decision: 'deny', reason: 'app_not_allowed' }
    }
    if (isDeniedComputerApp(permissions, app, undefined)) {
      return { tier: 'forbidden', decision: 'deny', reason: 'app_denied' }
    }
    if (permissions.launchApps === 'deny') {
      return { tier: 'forbidden', decision: 'deny', reason: 'launch_apps_denied' }
    }
    if (permissions.launchApps === 'allow' && !isSensitiveComputerApp({ appName: app })) {
      return { tier: 'normal_input', decision: 'allow', reason: 'launch_apps_allowed' }
    }
    if (isSensitiveComputerApp({ appName: app ?? file }) || permissions.launchApps === 'ask') {
      return { tier: 'confirm', decision: 'ask', reason: 'launch_app_requires_approval' }
    }
    return { tier: 'confirm', decision: 'ask', reason: 'launch_app_requires_approval' }
  }

  if (tool === 'computer.type' && args.secret === true) {
    return permissions.sensitiveActions === 'deny'
      ? { tier: 'sensitive', decision: 'deny', reason: 'sensitive_actions_denied' }
      : { tier: 'sensitive', decision: 'ask', reason: 'secret_text_requires_approval' }
  }

  if (tool === 'computer.key' && isSystemLevelHotkey(args.key, args.modifiers)) {
    return permissions.sensitiveActions === 'deny'
      ? { tier: 'sensitive', decision: 'deny', reason: 'sensitive_actions_denied' }
      : { tier: 'sensitive', decision: 'ask', reason: 'system_hotkey_requires_approval' }
  }

  if (tool === 'computer.key' && isDeleteLikeKeyAction(args, activeWindow)) {
    return permissions.sensitiveActions === 'deny'
      ? { tier: 'sensitive', decision: 'deny', reason: 'sensitive_actions_denied' }
      : { tier: 'sensitive', decision: 'ask', reason: 'delete_key_requires_approval' }
  }

  if (isSensitiveComputerApp(activeWindow)) {
    if (tool === 'computer.move' || tool === 'computer.scroll') {
      return { tier: 'normal_input', decision: 'allow', reason: 'sensitive_app_passive_input' }
    }
    return permissions.sensitiveActions === 'deny'
      ? { tier: 'sensitive', decision: 'deny', reason: 'sensitive_actions_denied' }
      : { tier: 'sensitive', decision: 'ask', reason: 'sensitive_app_requires_approval' }
  }

  if (tool === 'computer.click' || tool === 'computer.double_click' || tool === 'computer.right_click') {
    const button = typeof args.button === 'string' ? args.button : 'left'
    const clickCount = typeof args.clickCount === 'number' ? args.clickCount : tool === 'computer.double_click' ? 2 : 1
    if (tool === 'computer.right_click' || button === 'right' || clickCount > 1) {
      // Multi-click / right-click stay normal, but metadata is still audited.
      return { tier: 'normal_input', decision: 'allow', reason: 'normal_input' }
    }
    return { tier: 'normal_input', decision: 'allow', reason: 'normal_input' }
  }

  return { tier: 'normal_input', decision: 'allow', reason: 'normal_input' }
}

const summarizeSafeString = (value: unknown, maxLength = 120) => (
  typeof value === 'string' ? value.slice(0, maxLength) : undefined
)

const summarizeArgsList = (value: unknown) => (
  Array.isArray(value)
    ? { count: value.length }
    : undefined
)

/**
 * Redact tool arguments for audits and logs. Typed text never appears in the result.
 */
export const redactComputerToolArgs = (
  tool: ComputerToolName,
  args: Record<string, unknown>,
): Record<string, unknown> => {
  switch (tool) {
    case 'computer.type': {
      const text = typeof args.text === 'string' ? args.text : ''
      return {
        length: text.length,
        secret: args.secret === true,
        submit: args.submit === true,
      }
    }
    case 'computer.key':
      return {
        key: summarizeSafeString(args.key, 32),
        modifiers: Array.isArray(args.modifiers) ? args.modifiers.filter((item): item is string => typeof item === 'string') : undefined,
      }
    case 'computer.launch_app':
      return {
        app: summarizeSafeString(args.app),
        file: summarizeSafeString(args.file, 240),
        args: summarizeArgsList(args.args),
        waitForWindowMs: typeof args.waitForWindowMs === 'number' ? args.waitForWindowMs : undefined,
      }
    case 'computer.click':
    case 'computer.double_click':
    case 'computer.right_click':
      return {
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        coordinateSpace: args.coordinateSpace,
        displayId: summarizeSafeString(args.displayId, 64),
        button: args.button,
        clickCount: args.clickCount,
      }
    case 'computer.move':
    case 'computer.cursor':
      return {
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        coordinateSpace: args.coordinateSpace,
        displayId: summarizeSafeString(args.displayId, 64),
      }
    case 'computer.scroll':
      return {
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        deltaX: typeof args.deltaX === 'number' ? args.deltaX : undefined,
        deltaY: typeof args.deltaY === 'number' ? args.deltaY : undefined,
        direction: args.direction,
        amount: args.amount,
      }
    case 'computer.screenshot':
      return {
        displayId: summarizeSafeString(args.displayId, 64),
        monitor: args.monitor,
        format: args.format,
        quality: args.quality,
        maxLongEdge: args.maxLongEdge,
        hasRegion: Boolean(args.region),
        saveToWorkspace: args.saveToWorkspace === true,
      }
    case 'computer.wait':
      return { ms: typeof args.ms === 'number' ? args.ms : undefined }
    case 'computer.read_window':
      return {
        windowId: summarizeSafeString(args.windowId, 32),
        maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : undefined,
        maxElements: typeof args.maxElements === 'number' ? args.maxElements : undefined,
      }
    case 'computer.act_window':
      return {
        windowId: summarizeSafeString(args.windowId, 32),
        snapshotId: summarizeSafeString(args.snapshotId, 64),
        ref: summarizeSafeString(args.ref, 16),
        action: summarizeSafeString(args.action, 16),
        ...(typeof args.text === 'string' ? { text: { length: args.text.length } } : {}),
      }
    default:
      return {}
  }
}

export const buildComputerTypeEventData = (text: string) => ({
  chars: text.length,
  redacted: true,
  typing: true,
})

export const getAllowedComputerToolTimeoutMs = (tool: ComputerToolName) => (
  COMPUTER_TOOL_TIMEOUTS_MS[tool] ?? DEFAULT_COMPUTER_TOOL_TIMEOUT_MS
)
