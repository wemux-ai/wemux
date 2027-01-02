// [INPUT]: Worker loopback port resolution, /api/host/* requests, Electron shell/notification hooks, and IPC command arguments.
// [OUTPUT]: Validated computer_host_* IPC command handler, host permission system-settings deep links plus prompt/refresh endpoints, emergency-stop shortcut metadata, remote-control/tray host state parsing (including approval/permission/control holder), and local stop/emergency-stop/enroll commands.
// [POS]: Desktop main-process bridge to the existing local worker host API (PR #126); safe degradation when worker/host APIs are unavailable; never logs approval codes or tokens.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

import {
  COMPUTER_HOST_EMERGENCY_SHORTCUT,
  formatComputerHostShortcutLabel,
} from './computer-host-shortcuts.mjs'

export const COMPUTER_HOST_COMMANDS = Object.freeze([
  'computer_host_status',
  'computer_host_enable',
  'computer_host_get_approval_code',
  'computer_host_rotate_approval_code',
  'computer_host_unpair',
  'computer_host_open_permission_settings',
  'computer_host_refresh_permissions',
  'computer_host_prompt_permission',
  'computer_host_emergency_shortcut',
  'computer_host_stop',
  'computer_host_emergency_stop',
  'computer_host_enroll',
])

export const isComputerHostCommand = (command) => (
  typeof command === 'string' && command.startsWith('computer_host_')
)

export const isAuthorizedIpcSender = (sender, mainWindow) => (
  Boolean(mainWindow && sender && sender === mainWindow.webContents)
)

export const resolvePermissionSettingsUrl = (target, platform = process.platform) => {
  if (target !== 'screenRecording' && target !== 'accessibility') {
    return null
  }
  if (platform === 'darwin') {
    return target === 'screenRecording'
      ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
      : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
  }
  if (platform === 'win32') {
    return target === 'screenRecording' ? 'ms-settings:privacy' : null
  }
  return null
}

export const buildWorkerHostApiUrl = (port, pathname) => {
  const normalizedPort = Number(port)
  if (!Number.isInteger(normalizedPort) || normalizedPort <= 0 || normalizedPort > 65535) {
    return null
  }
  if (typeof pathname !== 'string' || !pathname.startsWith('/api/host/')) {
    return null
  }
  return `http://127.0.0.1:${normalizedPort}${pathname}`
}

export const requestWorkerHostApi = async ({
  port,
  path,
  method = 'GET',
  body,
  fetchImpl = fetch,
  timeoutMs = 4_000,
} = {}) => {
  const url = buildWorkerHostApiUrl(port, path)
  if (!url) {
    return { ok: false, unavailable: true, error: 'local worker unavailable' }
  }
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  try {
    const response = await fetchImpl(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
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
          : `host API request failed (${response.status})`,
      }
    }
    return {
      ok: true,
      statusCode: response.status,
      data: payload ?? {},
    }
  } catch (error) {
    return {
      ok: false,
      unavailable: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

const normalizeHostControlState = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const status = value.status === 'controlled' || value.status === 'yielded' || value.status === 'free'
    ? value.status
    : 'free'
  const holderActorType = value.holderActorType === 'human' || value.holderActorType === 'bot'
    ? value.holderActorType
    : undefined
  const holderActorId = typeof value.holderActorId === 'string' && value.holderActorId.trim()
    ? value.holderActorId.trim().slice(0, 128)
    : undefined
  const holderName = typeof value.holderName === 'string' && value.holderName.trim()
    ? value.holderName.trim().slice(0, 120)
    : undefined
  return {
    status,
    ...(holderActorType ? { holderActorType } : {}),
    ...(holderActorId ? { holderActorId } : {}),
    ...(holderName ? { holderName } : {}),
  }
}

export const parseHostRemoteControlState = (status) => {
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    return { active: false }
  }
  const sessionStatus = typeof status.activeDesktopSession?.status === 'string'
    ? status.activeDesktopSession.status
    : typeof status.desktopSession?.status === 'string'
      ? status.desktopSession.status
      : typeof status.sessionStatus === 'string'
        ? status.sessionStatus
        : undefined
  const control = normalizeHostControlState(status.control)
  const controlActive = control?.status === 'controlled'
  const holderActorType = controlActive ? control?.holderActorType : undefined
  const holderName = controlActive ? control?.holderName : undefined
  const active = status.remoteControlActive === true
    || status.beingControlled === true
    || status.desktopSessionActive === true
    || sessionStatus === 'active'
    || controlActive
  return {
    active,
    ...(sessionStatus ? { sessionStatus } : {}),
    ...(controlActive ? { controlActive: true } : {}),
    ...(holderActorType ? { holderActorType } : {}),
    ...(holderName ? { holderName } : {}),
  }
}

const sanitizeOptionalString = (value, maxLength) => {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.slice(0, maxLength)
}

const HOST_PERMISSION_VALUES = new Set(['granted', 'denied', 'unknown', 'not_applicable'])
const HOST_APPROVAL_STATUSES = new Set(['pending_approval', 'approved', 'rejected', 'revoked'])

const normalizePermissionState = (value) => (
  typeof value === 'string' && HOST_PERMISSION_VALUES.has(value) ? value : 'unknown'
)

/** Legacy pending_approval is shown as directly approved; the approval-code gate is gone. */
export const normalizeHostApprovalStatus = (value) => (
  value === 'pending_approval' ? 'approved' : value
)

export const parseHostTrayState = (status) => {
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    return {
      available: false,
      ...parseHostRemoteControlState(null),
      hostEnabled: false,
      featureFlagEnabled: false,
      reportingActive: false,
      paired: false,
      connected: false,
      approvalStatus: undefined,
      computerId: undefined,
      name: undefined,
      approvalCode: undefined,
      approvalCodeExpiresAt: undefined,
      screenRecording: 'unknown',
      accessibility: 'unknown',
      emergencyStoppedAt: undefined,
      driver: undefined,
      sidecarAvailable: false,
      control: null,
    }
  }
  const remote = parseHostRemoteControlState(status)
  const permissions = status.permissions && typeof status.permissions === 'object' && !Array.isArray(status.permissions)
    ? status.permissions
    : {}
  const approvalStatus = typeof status.approvalStatus === 'string' && HOST_APPROVAL_STATUSES.has(status.approvalStatus)
    ? normalizeHostApprovalStatus(status.approvalStatus)
    : undefined
  return {
    available: true,
    ...remote,
    hostEnabled: status.hostEnabled === true,
    featureFlagEnabled: status.featureFlagEnabled === true,
    reportingActive: status.reportingActive === true,
    paired: status.paired === true,
    connected: status.connected === true,
    approvalStatus,
    computerId: sanitizeOptionalString(status.computerId, 128),
    name: sanitizeOptionalString(status.name, 120),
    approvalCode: undefined,
    approvalCodeExpiresAt: undefined,
    screenRecording: normalizePermissionState(permissions.screenRecording ?? status.capabilities?.screen?.permission),
    accessibility: normalizePermissionState(permissions.accessibility ?? status.capabilities?.input?.permission),
    emergencyStoppedAt: sanitizeOptionalString(status.emergencyStoppedAt, 64),
    driver: sanitizeOptionalString(status.driver, 64),
    sidecarAvailable: status.sidecarAvailable === true,
    control: normalizeHostControlState(status.control),
  }
}

export const createComputerHostIpcHandler = ({
  resolveWorkerPort,
  fetchImpl = fetch,
  openExternal,
  platform = process.platform,
  timeoutMs = 4_000,
} = {}) => async (command, args = {}) => {
  if (!COMPUTER_HOST_COMMANDS.includes(command)) {
    throw new Error(`unsupported computer host command: ${String(command)}`)
  }
  const request = async (path, method = 'GET', body) => {
    let port = null
    try {
      port = await resolveWorkerPort()
    } catch {
      port = null
    }
    if (!port) {
      return { ok: false, unavailable: true, error: 'local worker unavailable' }
    }
    return requestWorkerHostApi({ port, path, method, body, fetchImpl, timeoutMs })
  }

  if (command === 'computer_host_emergency_shortcut') {
    return {
      ok: true,
      data: {
        shortcut: COMPUTER_HOST_EMERGENCY_SHORTCUT,
        label: formatComputerHostShortcutLabel(COMPUTER_HOST_EMERGENCY_SHORTCUT, platform),
      },
    }
  }

  if (command === 'computer_host_refresh_permissions') {
    return request('/api/host/permissions/refresh', 'POST', {})
  }

  if (command === 'computer_host_prompt_permission') {
    const target = args && typeof args === 'object' ? args.target ?? args.kind : undefined
    if (target !== 'screenRecording' && target !== 'accessibility') {
      return { ok: false, error: 'permission target must be screenRecording or accessibility' }
    }
    return request('/api/host/permissions/prompt', 'POST', { target })
  }

  if (command === 'computer_host_open_permission_settings') {
    const target = args && typeof args === 'object' ? args.target ?? args.kind : undefined
    const url = resolvePermissionSettingsUrl(target, platform)
    if (!url) {
      return { ok: false, error: 'permission settings target is not supported on this platform' }
    }
    try {
      await openExternal?.(url)
      return { ok: true, data: { target, url } }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  if (command === 'computer_host_enroll') {
    const enrollmentCode = sanitizeOptionalString(args?.enrollmentCode, 256)
    if (!enrollmentCode) {
      return { ok: false, error: 'enrollmentCode is required' }
    }
    const payload = {
      enrollmentCode,
      ...(sanitizeOptionalString(args?.name, 120) ? { name: sanitizeOptionalString(args.name, 120) } : {}),
      ...(sanitizeOptionalString(args?.machineName, 256) ? { machineName: sanitizeOptionalString(args.machineName, 256) } : {}),
      ...(sanitizeOptionalString(args?.platform, 64) ? { platform: sanitizeOptionalString(args.platform, 64) } : {}),
    }
    return request('/api/host/enroll', 'POST', payload)
  }

  if (command === 'computer_host_status') {
    return request('/api/host/status', 'GET')
  }

  if (command === 'computer_host_get_approval_code') {
    const result = await request('/api/host/status', 'GET')
    if (!result.ok) {
      return result
    }
    const status = result.data && typeof result.data === 'object' ? result.data : {}
    return {
      ok: true,
      statusCode: result.statusCode,
      data: {
        approvalCode: typeof status.approvalCode === 'string' ? status.approvalCode : undefined,
        approvalCodeExpiresAt: typeof status.approvalCodeExpiresAt === 'string' ? status.approvalCodeExpiresAt : undefined,
        approvalStatus: typeof status.approvalStatus === 'string' ? status.approvalStatus : undefined,
        computerId: typeof status.computerId === 'string' ? status.computerId : undefined,
        name: typeof status.name === 'string' ? status.name : undefined,
      },
    }
  }

  if (command === 'computer_host_rotate_approval_code') {
    return request('/api/host/approval-code/rotate', 'POST', {})
  }

  if (command === 'computer_host_enable') {
    return request('/api/host/enable', 'POST', {})
  }

  if (command === 'computer_host_unpair') {
    return request('/api/host/unpair', 'POST', {})
  }

  if (command === 'computer_host_stop') {
    return request('/api/host/stop', 'POST', {})
  }

  if (command === 'computer_host_emergency_stop') {
    return request('/api/host/emergency-stop', 'POST', {})
  }

  throw new Error(`unsupported computer host command: ${String(command)}`)
}
