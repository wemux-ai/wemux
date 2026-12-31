// Native 客户端适配层：Electron 桌面端 / React Native 移动端检测 + 深链 + 自动更新桥
//
// [INPUT]: Electron preload bridge 或 React Native WebView bridge 派发的原生事件
// [OUTPUT]: 导航到对应 web 路由 + 更新事件分发（available / downloading / installed / error）；桌面 Google 登录回调 `wemux://auth/callback` 不走普通路由；`isCompactDesktopLoginClient` 标记非 macOS Electron 登录页使用紧凑卡片
// [POS]: web 的最小跨壳适配面：渲染层不接触 Node.js 或原生模块
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerApprovalStatus,
  ComputerHostEnrollLocalRequest,
  ComputerHostEnrollLocalResponse,
  WorkerHostStatusResponse,
} from '@shared/types'
import {
  DESKTOP_AUTH_CALLBACK_EVENT,
  isDesktopAuthCallbackUrl,
} from './desktop-auth-callback'

export interface NativeComputerHostResult<T = unknown> {
  ok: boolean
  unavailable?: boolean
  statusCode?: number
  error?: string
  data?: T
}

export interface NativeComputerHostApprovalCode {
  approvalCode?: string
  approvalCodeExpiresAt?: string
  approvalStatus?: ComputerApprovalStatus
  computerId?: string
  name?: string
}

export type NativeComputerHostPermissionTarget = 'screenRecording' | 'accessibility'

export interface NativeComputerHostEmergencyShortcut {
  shortcut: string
  label: string
}

type NativeComputerHostBridge = {
  status?: () => Promise<unknown>
  enable?: () => Promise<unknown>
  getApprovalCode?: () => Promise<unknown>
  rotateApprovalCode?: () => Promise<unknown>
  unpair?: () => Promise<unknown>
  openPermissionSettings?: (target: string) => Promise<unknown>
  refreshPermissions?: () => Promise<unknown>
  promptPermission?: (target: string) => Promise<unknown>
  getEmergencyShortcut?: () => Promise<unknown>
  stop?: () => Promise<unknown>
  emergencyStop?: () => Promise<unknown>
  enroll?: (payload: ComputerHostEnrollLocalRequest) => Promise<unknown>
}

export type NativeOverlayCommand = {
  id: string
  type: 'open-chat' | 'stop-bot'
  botId: string
  expiresAt?: number
  expected?: {
    status: 'running' | 'waiting'
    updatedAt: number
  }
  stopTargetKey?: string
}

export type NativeOverlayCommandResult = {
  ok: boolean
  error?: string
}

export type NativeOverlayBridge = {
  publishSnapshot?: (snapshot: unknown) => boolean | void
  onCommand?: (
    listener: (command: NativeOverlayCommand) => Promise<NativeOverlayCommandResult> | NativeOverlayCommandResult,
  ) => () => void
}

type NativeShellBridge = {
  platform: string
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
  computerHost?: NativeComputerHostBridge
  overlay?: NativeOverlayBridge
  onDeepLink: (listener: (urls: string[]) => void) => (() => void)
  onUpdate: (listener: (event: NativeUpdateEvent) => void) => (() => void)
}

type NativeShellWindow = Window & {
  __WEMUX_DESKTOP__?: NativeShellBridge
  __WEMUX_MOBILE__?: NativeShellBridge
}

const getElectronDesktopBridge = () => {
  if (typeof window === 'undefined') return undefined
  return (window as NativeShellWindow).__WEMUX_DESKTOP__
}

const getReactNativeMobileBridge = () => {
  if (typeof window === 'undefined') return undefined
  return (window as NativeShellWindow).__WEMUX_MOBILE__
}

const getNativeShellBridge = () => getElectronDesktopBridge() ?? getReactNativeMobileBridge()

export const getDesktopOverlayBridge = () => getElectronDesktopBridge()?.overlay

export const isElectronDesktopClient = () => Boolean(getElectronDesktopBridge())
export const isReactNativeMobileClient = () => {
  if (Boolean(getReactNativeMobileBridge())) return true
  return typeof document !== 'undefined'
    && document.documentElement.classList.contains('wemux-react-native-window')
}

export const isNativeClient = () => {
  if (typeof window === 'undefined') return false
  return Boolean(getNativeShellBridge())
}

export const isDesktopNativeClient = isElectronDesktopClient

export const isMacNativeClient = () => {
  if (!isDesktopNativeClient()) return false
  const nativePlatform = getNativeShellBridge()?.platform
  if (nativePlatform) return nativePlatform === 'darwin'
  return false
}

export const isCompactDesktopLoginClient = () => isDesktopNativeClient() && !isMacNativeClient()

if (typeof document !== 'undefined' && isNativeClient()) {
  if (isMacNativeClient()) document.documentElement.classList.add('wemux-native-window')
  if (isElectronDesktopClient()) document.documentElement.classList.add('wemux-electron-window')
}

/**
 * 原生系统通知桥：WKWebView / Android WebView 不支持浏览器 Notification API，
 * 经原生桥的 show_notification 命令弹系统通知（桌面=通知中心，移动=Android 通知）。
 * 返回是否已交给原生壳。
 */
export const showNativeNotification = async (title: string, body: string): Promise<boolean> => {
  if (!isNativeClient() || typeof window === 'undefined') {
    return false
  }
  const invoke = getNativeShellBridge()?.invoke
  if (!invoke) {
    return false
  }
  try {
    await invoke('show_notification', { title, body })
    return true
  } catch {
    return false
  }
}

const invokeNative = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> => {
  if (!isNativeClient() || typeof window === 'undefined') {
    return null
  }
  const invoke = getNativeShellBridge()?.invoke
  if (!invoke) {
    return null
  }
  try {
    return (await invoke(cmd, args)) as T
  } catch {
    return null
  }
}

/** Invoke a command exposed by the active Electron or React Native shell. */
export const invokeNativeShell = <T>(cmd: string, args?: Record<string, unknown>) =>
  invokeNative<T>(cmd, args)

/** Invoke a native shell command and surface bridge failures to the caller. */
export const invokeNativeShellOrThrow = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  if (!isNativeClient() || typeof window === 'undefined') {
    throw new Error('native invoke unavailable')
  }
  const invoke = getNativeShellBridge()?.invoke
  if (!invoke) {
    throw new Error('native invoke unavailable')
  }
  return (await invoke(cmd, args)) as T
}

/** Read the control-plane origin persisted by the Electron main process. */
export const getDesktopServerUrlNative = () => isElectronDesktopClient()
  ? invokeNative<string>('desktop_server_url')
  : Promise.resolve(null)

/** Persist a control-plane origin and switch Electron to it as a trusted remote target. */
export const connectDesktopToServer = (serverUrl: string) => isElectronDesktopClient()
  ? invokeNative<string>('desktop_server_connect', { serverUrl })
  : Promise.resolve(null)

/** 打开桌面端系统目录选择器；浏览器或移动端返回 null。 */
export const pickNativeDirectory = () => isDesktopNativeClient()
  ? invokeNativeShell<string | null>('select_directory')
  : Promise.resolve(null)

/** 在桌面端打开本地路径所在目录；浏览器或移动端返回 false。 */
export const revealNativePath = (targetPath: string) => {
  const trimmed = targetPath.trim()
  if (!trimmed || !isDesktopNativeClient()) {
    return Promise.resolve(false)
  }
  return invokeNativeShell<boolean>('show_item_in_folder', { path: trimmed }).then((result) => result === true)
}

/** 查询桌面端开机自启动状态（非桌面端返回 null） */
export const getAutostartEnabled = () => isDesktopNativeClient()
  ? invokeNative<boolean>('autostart_is_enabled')
  : Promise.resolve(null)

/** 设置桌面端开机自启动；返回设置后的状态（非桌面端返回 null） */
export const setAutostartEnabled = (enabled: boolean) => isDesktopNativeClient()
  ? invokeNative<boolean>('autostart_set_enabled', { enabled })
  : Promise.resolve(null)

/**
 * 解析深链 URL 为 web 路由路径。
 * 支持格式：
 *   Wemux://chat                      → /chat
 *   Wemux:///meeting-records          → /meeting-records
 *   Wemux://workspace?workspaceId=x   → /workspace?workspaceId=x
 */
export const resolveDeepLinkRoute = (rawUrl: string): string => {
  try {
    const url = new URL(rawUrl)
    const path = url.host === 'chat' || url.host === 'workspace' || url.host === 'workspaces'
      ? `/${url.host}`
      : url.pathname || '/'
    const query = url.search || ''
    return `${path}${query}`
  } catch {
    return rawUrl.startsWith('/') ? rawUrl : '/chat'
  }
}

let pendingDesktopAuthCallbackUrl = ''

export const consumePendingDesktopAuthCallbackUrl = () => {
  const url = pendingDesktopAuthCallbackUrl
  pendingDesktopAuthCallbackUrl = ''
  return url
}

const deliverDesktopAuthCallback = (rawUrl: string) => {
  pendingDesktopAuthCallbackUrl = rawUrl
  window.dispatchEvent(new CustomEvent(DESKTOP_AUTH_CALLBACK_EVENT, {
    detail: { url: rawUrl },
  }))
}

/**
 * 注册 native 深链监听，并导航到对应 web 路由。
 * 返回取消函数。
 */
export const setupNativeDeepLinkListener = (navigate: (route: string) => void): (() => void) => {
  if (!isNativeClient() || typeof window === 'undefined') {
    return () => {}
  }

  const nativeBridge = getNativeShellBridge()
  if (!nativeBridge) return () => {}
  return nativeBridge.onDeepLink((urls) => {
    const rawUrl = urls[0]
    if (!rawUrl) return
    if (isDesktopAuthCallbackUrl(rawUrl)) {
      deliverDesktopAuthCallback(rawUrl)
      return
    }
    navigate(resolveDeepLinkRoute(rawUrl))
  })
}

// ---------- 桌面端自动更新桥 ----------

export type NativeUpdateRestartDeferredReason = 'agent-tasks-running' | 'agent-status-unknown'

export type NativeUpdateRestartDeferred = {
  reason: NativeUpdateRestartDeferredReason
  running?: number
  queued?: number
}

/** 桌面端自动更新事件，type 区分阶段。 */
export type NativeUpdateEvent =
  | { type: 'available'; currentVersion?: string; version?: string; notes?: string; autoDownload?: boolean }
  | { type: 'none' }
  | { type: 'downloading'; received?: number; total?: number }
  | { type: 'installed'; version?: string }
  | ({ type: 'restart-deferred'; cause?: string } & NativeUpdateRestartDeferred)
  | { type: 'restarting'; trigger?: string }
  | { type: 'error'; message?: string; willRetry?: boolean }

/** 待安装新版本信息（check_for_update / pending_update 返回） */
export interface NativePendingUpdate {
  currentVersion: string
  version: string
  notes?: string
  downloaded?: boolean
  restartDeferred?: NativeUpdateRestartDeferred
}

/**
 * 注册 Electron 自动更新监听并把载荷转发给 onEvent 回调。
 */
export const setupNativeUpdateListener = (
  onEvent: (event: NativeUpdateEvent) => void,
): (() => void) => {
  if (!isDesktopNativeClient() || typeof window === 'undefined') {
    return () => {}
  }

  const nativeBridge = getNativeShellBridge()
  return nativeBridge ? nativeBridge.onUpdate(onEvent) : () => {}
}

/** 手动触发桌面端更新检查；返回新版本信息（无更新/非桌面端返回 null） */
export const checkForUpdateNative = () => isDesktopNativeClient()
  ? invokeNative<NativePendingUpdate | null>('check_for_update')
  : Promise.resolve(null)

/** 查询最近一次检查结果（web 刷新后恢复更新提示） */
export const getPendingNativeUpdate = () => isDesktopNativeClient()
  ? invokeNative<NativePendingUpdate | null>('pending_update')
  : Promise.resolve(null)

/**
 * 下载并安装桌面端更新（进度经 wemux-update 事件流回传）。
 * 与 invokeNative 不同：错误向上抛出（调用方需要区分「成功」与「失败」）。
 */
export const installUpdateNative = async (): Promise<void> => {
  if (!isDesktopNativeClient() || typeof window === 'undefined') {
    throw new Error('not in native client')
  }
  const invoke = getNativeShellBridge()?.invoke
  if (!invoke) {
    throw new Error('native invoke unavailable')
  }
  await invoke('install_update')
}

/** 重启桌面应用（安装完成后调用；进程会立即重启，无需 await 结果） */
export const restartNativeApp = (): void => {
  if (!isDesktopNativeClient() || typeof window === 'undefined') {
    return
  }
  const invoke = getNativeShellBridge()?.invoke
  if (!invoke) {
    return
  }
  void invoke('restart_app')
}

// ---------- 桌面端本机 Computer Host 窄桥 ----------

export const normalizeNativeComputerHostResult = <T,>(value: unknown): NativeComputerHostResult<T> => {
  if (value && typeof value === 'object' && typeof (value as { ok?: unknown }).ok === 'boolean') {
    return value as NativeComputerHostResult<T>
  }
  return { ok: false, error: 'invalid response from desktop shell' }
}

const invokeNativeComputerHost = async <T,>(
  command: string,
  args: Record<string, unknown> | undefined,
  callBridge?: (host: NativeComputerHostBridge) => Promise<unknown> | undefined,
): Promise<NativeComputerHostResult<T>> => {
  if (!isElectronDesktopClient() || typeof window === 'undefined') {
    return { ok: false, unavailable: true, error: 'desktop client unavailable' }
  }
  const bridge = getElectronDesktopBridge()
  if (!bridge) {
    return { ok: false, unavailable: true, error: 'desktop client unavailable' }
  }
  try {
    const host = bridge.computerHost
    const bridgeCall = host && callBridge ? callBridge(host) : undefined
    const raw = bridgeCall ? await bridgeCall : await bridge.invoke(command, args)
    return normalizeNativeComputerHostResult<T>(raw)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const getComputerHostNativeStatus = () => invokeNativeComputerHost<WorkerHostStatusResponse>(
  'computer_host_status',
  undefined,
  (host) => host.status?.(),
)

export const enableComputerHostNative = () => invokeNativeComputerHost<WorkerHostStatusResponse>(
  'computer_host_enable',
  undefined,
  (host) => host.enable?.(),
)

export const getComputerHostNativeApprovalCode = () => invokeNativeComputerHost<NativeComputerHostApprovalCode>(
  'computer_host_get_approval_code',
  undefined,
  (host) => host.getApprovalCode?.(),
)

export const rotateComputerHostNativeApprovalCode = () => invokeNativeComputerHost<{
  approvalCode?: string
  expiresAt?: string
}>(
  'computer_host_rotate_approval_code',
  undefined,
  (host) => host.rotateApprovalCode?.(),
)

export const unpairComputerHostNative = () => invokeNativeComputerHost<{
  ok?: boolean
  status?: WorkerHostStatusResponse
}>(
  'computer_host_unpair',
  undefined,
  (host) => host.unpair?.(),
)

export const openComputerHostPermissionSettingsNative = (target: NativeComputerHostPermissionTarget) =>
  invokeNativeComputerHost<{ target?: string; url?: string }>(
    'computer_host_open_permission_settings',
    { target },
    (host) => host.openPermissionSettings?.(target),
  )

export const refreshComputerHostPermissionsNative = () => invokeNativeComputerHost<WorkerHostStatusResponse>(
  'computer_host_refresh_permissions',
  undefined,
  (host) => host.refreshPermissions?.(),
)

export const promptComputerHostPermissionNative = (target: NativeComputerHostPermissionTarget) =>
  invokeNativeComputerHost<WorkerHostStatusResponse>(
    'computer_host_prompt_permission',
    { target },
    (host) => host.promptPermission?.(target),
  )

export const getComputerHostEmergencyShortcutNative = () => invokeNativeComputerHost<NativeComputerHostEmergencyShortcut>(
  'computer_host_emergency_shortcut',
  undefined,
  (host) => host.getEmergencyShortcut?.(),
)

export const stopComputerHostNative = () => invokeNativeComputerHost<{
  ok?: boolean
  status?: WorkerHostStatusResponse
}>(
  'computer_host_stop',
  undefined,
  (host) => host.stop?.(),
)

export const emergencyStopComputerHostNative = () => invokeNativeComputerHost<{
  ok?: boolean
  status?: WorkerHostStatusResponse
  runtime?: string
}>(
  'computer_host_emergency_stop',
  undefined,
  (host) => host.emergencyStop?.(),
)

export const enrollComputerHostNative = (payload: ComputerHostEnrollLocalRequest) =>
  invokeNativeComputerHost<ComputerHostEnrollLocalResponse>(
    'computer_host_enroll',
    { ...payload },
    (host) => host.enroll?.(payload),
  )
