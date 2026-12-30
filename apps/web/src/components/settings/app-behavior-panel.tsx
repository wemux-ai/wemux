// [INPUT]: Desktop native bridge commands (app_behavior_get/set/cancel_wait, local_node_status/stop/start) and settings shell props.
// [OUTPUT]: "This Computer → App behavior" settings panel: exit protection mode, keep-local-node-on-exit toggle, cancel-wait/retry-resume action, and truthful manual local-node stop/start states.
// [POS]: Desktop-only settings surface; device-local preferences are persisted by the Electron main process and only trusted local main frames may change them.
// [PROTOCOL]: Update this header when the settings contract changes, then check apps/desktop/AGENTS.md.

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Play, Square } from 'lucide-react'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/native-select'
import { Switch } from '../ui/switch'
import { useTranslation } from '../../lib/i18n/react'
import { invokeNativeShell, isDesktopNativeClient } from '../../lib/native-client'
import { ensureDesktopLocalNodeOnline } from '../../lib/desktop-local-node'

type ExitProtectionMode = 'busy' | 'always' | 'never'

type LocalNodeRuntimeState = 'running' | 'stopped' | 'unknown'
type ControlPlaneConnection = 'connected' | 'disconnected' | 'unpaired' | 'unknown'

type AppBehaviorSnapshot = {
  settings: {
    exitProtection: ExitProtectionMode
    keepLocalNodeRunningAfterExit: boolean
  }
  localNodeDesiredState: 'running' | 'stopped'
  stoppedByUser: boolean
  localNodeRuntimeState?: LocalNodeRuntimeState
  controlPlaneConnection?: ControlPlaneConnection
  localNodeReason?: string | null
  lastStopOutcome?: {
    stopped?: boolean
    verified?: boolean
    reason?: string | null
    controlPlaneDisconnected?: boolean
  } | null
  draining: boolean
  exitWait?: {
    active?: boolean
    intakePausePending?: boolean
    intakePausePort?: number | null
  }
  localNodeStatus: {
    running?: boolean
    online?: boolean
    stoppedByUser?: boolean
    localNodeRuntimeState?: LocalNodeRuntimeState
    controlPlaneConnection?: ControlPlaneConnection
    reason?: string | null
    port?: number | null
  }
}

type LocalNodeActionResult = {
  ok?: boolean
  stopped?: boolean
  started?: boolean
  verified?: boolean
  reason?: string
  error?: string | null
  controlPlaneDisconnected?: boolean
  strategy?: string | null
  serviceName?: string | null
}

export function AppBehaviorPanel({
  isMobile,
  onBack,
}: {
  isMobile: boolean
  onBack?: () => void
}) {
  const { language } = useTranslation()
  const zh = language === 'zh'
  const desktop = isDesktopNativeClient()
  const [snapshot, setSnapshot] = useState<AppBehaviorSnapshot | null>(null)
  const [loading, setLoading] = useState(desktop)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!desktop) return
    const next = await invokeNativeShell<AppBehaviorSnapshot>('app_behavior_get')
    setSnapshot(next)
    setLoading(false)
  }, [desktop])

  useEffect(() => {
    void refresh()
    if (!desktop) return
    const timer = window.setInterval(() => {
      void refresh()
    }, 4000)
    return () => window.clearInterval(timer)
  }, [desktop, refresh])

  const updateSettings = async (patch: Partial<AppBehaviorSnapshot['settings']>) => {
    setBusyAction('settings')
    setNotice(null)
    try {
      const result = await invokeNativeShell<AppBehaviorSnapshot & { ok?: boolean; error?: string }>('app_behavior_set', { patch })
      if (result && result.settings) {
        setSnapshot(result)
      } else {
        setNotice(result?.error || (zh ? '保存失败，请重试。' : 'Could not save preferences. Please try again.'))
      }
    } finally {
      setBusyAction(null)
    }
  }

  const stopFailureText = (result: LocalNodeActionResult | null | undefined) => {
    const reason = result?.reason || result?.error || 'unknown'
    if (reason === 'tasks_active') {
      return zh ? '本机还有任务在运行或排队，暂时不能停止节点。' : 'Local tasks are still running or queued, so the node cannot stop yet.'
    }
    if (reason === 'activity_unknown') {
      return zh ? '暂时无法确认本机任务状态，未停止节点。' : 'Local task state is unknown, so the node was not stopped.'
    }
    if (reason === 'ownership_unverified' || reason === 'no_managed_local_node') {
      return result?.controlPlaneDisconnected
        ? (zh ? '仅已断开控制面；无法确认该本机节点由本应用管理，未确认已停止，也未终止任何进程。' : 'Only the control plane was disconnected; this app cannot confirm it manages that node, so it was not marked stopped and no process was killed.')
        : (zh ? '无法确认该本机节点由本应用管理，未停止节点。' : 'This app cannot confirm it manages that local node, so it was not stopped.')
    }
    if (reason === 'worker_port_still_open') {
      return zh ? '停止后本机节点端口仍可连接，未标记为已停止。' : 'The local node port is still reachable after stopping, so it was not marked stopped.'
    }
    if (reason === 'process_still_running' || reason === 'process_state_unknown') {
      return zh ? '无法确认本机节点进程已经退出，未标记为已停止。' : 'The local node process could not be confirmed as exited, so it was not marked stopped.'
    }
    if (reason === 'stop_command_failed') {
      return zh ? '停止命令执行失败，未确认本机节点已停止，因此未标记为已停止。' : 'The stop command failed, so the local node was not confirmed stopped and was not marked stopped.'
    }
    if (reason === 'stop_unverified' || reason === 'stop_not_verified' || reason === 'auto_revive_risk') {
      return result?.controlPlaneDisconnected
        ? (zh ? '仅已断开控制面，无法确认本机节点已停止且不会自动重启。' : 'Only the control plane was disconnected; the local node could not be confirmed stopped without auto-restart.')
        : (zh ? '无法确认本机节点已停止，未标记为已停止。' : 'The local node could not be confirmed stopped, so it was not marked stopped.')
    }
    if (reason === 'stale_session') {
      return zh ? '会话已切换，本次停止结果未应用。' : 'The session changed, so this stop result was not applied.'
    }
    return zh ? `停止节点失败：${reason}` : `Could not stop the node: ${reason}`
  }

  const startFailureText = (result: LocalNodeActionResult | null | undefined) => {
    const reason = result?.reason || result?.error || 'unknown'
    if (reason === 'not_installed') {
      return zh ? '未安装可启动的本机节点。' : 'No installed local node is available to start.'
    }
    if (reason === 'connect_failed') {
      return zh ? '本机节点进程已启动，但未能连接控制面，请稍后重试。' : 'The local node process started, but it could not connect to the control plane. Try again shortly.'
    }
    if (reason === 'worker_not_running' || reason === 'start_unverified' || reason === 'status_unverified') {
      return result?.error
        ? (zh ? `启动本机节点失败：${result.error}` : `Could not start the local node: ${result.error}`)
        : (zh ? '未能确认本机节点已启动。' : 'The local node could not be confirmed running.')
    }
    if (reason === 'stale_session') {
      return zh ? '会话已切换，本次启动结果未应用。' : 'The session changed, so this start result was not applied.'
    }
    return zh ? `启动本机节点失败：${reason}` : `Could not start the local node: ${reason}`
  }

  const stopLocalNode = async () => {
    setBusyAction('stop')
    setNotice(null)
    try {
      const result = await invokeNativeShell<LocalNodeActionResult>('local_node_stop')
      if (!result?.ok) {
        setNotice(stopFailureText(result))
      }
      await refresh()
    } finally {
      setBusyAction(null)
    }
  }

  const startLocalNode = async () => {
    setBusyAction('start')
    setNotice(null)
    try {
      const currentReason = snapshot?.localNodeReason || snapshot?.localNodeStatus?.reason
      if (currentReason === 'not_installed') {
        const installed = await ensureDesktopLocalNodeOnline()
        if (!installed.ok) {
          setNotice(startFailureText({ reason: installed.error || 'not_installed', error: installed.error }))
        }
        await refresh()
        return
      }
      const result = await invokeNativeShell<LocalNodeActionResult>('local_node_start')
      if (!result?.ok) {
        setNotice(startFailureText(result))
      }
      await refresh()
    } finally {
      setBusyAction(null)
    }
  }

  const cancelWait = async () => {
    setBusyAction('cancel-wait')
    setNotice(null)
    try {
      const result = await invokeNativeShell<{ ok?: boolean; canceled?: boolean; reason?: string }>('app_behavior_cancel_wait')
      if (result && result.ok === false) {
        setNotice(zh
          ? '等待已取消，但尚未确认本机节点恢复接收任务；请点击“重试恢复接单”。'
          : 'Waiting was cancelled, but the local node has not confirmed it accepts new tasks yet. Use “Retry restoring task intake”.')
      }
      await refresh()
    } finally {
      setBusyAction(null)
    }
  }

  const nodeStatus = snapshot?.localNodeStatus
  const nodeRunning = Boolean(nodeStatus?.running)
  const stoppedByUser = Boolean(snapshot?.stoppedByUser)
  const runtimeState: LocalNodeRuntimeState = snapshot?.localNodeRuntimeState
    ?? nodeStatus?.localNodeRuntimeState
    ?? (nodeRunning ? 'running' : 'unknown')
  const controlPlaneConnection: ControlPlaneConnection = snapshot?.controlPlaneConnection
    ?? nodeStatus?.controlPlaneConnection
    ?? 'unknown'
  const localNodeReason = snapshot?.localNodeReason || nodeStatus?.reason || null
  const notInstalled = localNodeReason === 'not_installed' && !nodeRunning
  const runtimeUnknown = runtimeState === 'unknown' && !notInstalled
  const manualStopNotInEffect = snapshot?.localNodeDesiredState === 'stopped' && runtimeState === 'running'
  const disconnectedOnly = runtimeState === 'running' && controlPlaneConnection === 'disconnected'
  const nodeLabel = stoppedByUser
    ? (zh ? '已手动停止（不会自动启动）' : 'Stopped by you (will not auto-start)')
    : notInstalled
      ? (zh ? '未安装' : 'Not installed')
      : manualStopNotInEffect
        ? (zh ? '本机进程仍在运行（手动停止未生效）' : 'Local process is still running (manual stop did not take effect)')
        : disconnectedOnly
          ? (zh ? '仅已断开控制面（本机进程仍在运行）' : 'Control plane disconnected only (local process still running)')
          : runtimeState === 'running'
            ? controlPlaneConnection === 'unpaired'
              ? (zh ? '运行中（未配对）' : 'Running (unpaired)')
              : (zh ? '运行中' : 'Running')
            : runtimeState === 'stopped'
              ? (zh ? '已停止' : 'Stopped')
              : (zh ? '无法确认已停止（状态未知）' : 'Cannot confirm stopped (unknown)')
  const nodeReasonText = notInstalled
    ? (zh ? '这台电脑还没有安装当前通道的本机节点。点击“启动本机节点”会安装并配对。' : 'This computer does not have the current-channel local node installed yet. Start local node will install and pair it.')
    : !stoppedByUser && runtimeState !== 'running' && runtimeUnknown
      ? (zh ? '无法确认本机节点是否已停止，因此不会显示为“已停止”。' : 'The local node cannot be confirmed stopped, so it is not shown as stopped.')
      : runtimeState === 'running' && controlPlaneConnection === 'disconnected'
        ? (zh ? '控制面已断开，但本机节点进程仍在运行，并未真正停止。' : 'The control plane is disconnected, but the local node process is still running; it is not actually stopped.')
        : manualStopNotInEffect
          ? (zh ? '之前已确认停止的节点再次运行，已恢复为未停止状态。' : 'A previously stopped node is running again, so it is no longer shown as stopped.')
          : null
  const stopDisabled = busyAction !== null || runtimeUnknown || notInstalled
  const startDisabled = busyAction !== null

  return (
    <div className="wemux-page-outer-frame flex h-full flex-col overflow-hidden">
      <div className="border-b border-zinc-800/80 px-5 py-4 sm:px-6">
        {isMobile && onBack ? (
          <Button
            type="button"
            variant="ghost"
            onClick={onBack}
            className="mb-2 h-7 rounded-lg px-0 text-zinc-500 hover:bg-transparent hover:text-zinc-100"
          >
            ← {zh ? '返回' : 'Back'}
          </Button>
        ) : null}
        <h2 className="text-lg font-semibold tracking-tight text-zinc-50">{zh ? '这台电脑' : 'This Computer'}</h2>
        <p className="mt-1 text-sm text-zinc-500">{zh ? '应用行为、退出保护与本机节点控制。' : 'App behavior, exit protection, and local node control.'}</p>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        {!desktop ? (
          <div className="rounded-[1.35rem] border border-zinc-800/90 bg-zinc-950/80 p-4 text-sm text-zinc-400">
            {zh ? '这些设置仅适用于 Wemux 桌面客户端。' : 'These settings are available in the Wemux desktop client only.'}
          </div>
        ) : loading ? (
          <div className="flex items-center gap-2 text-sm text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            {zh ? '加载中…' : 'Loading…'}
          </div>
        ) : !snapshot ? (
          <div className="rounded-[1.35rem] border border-zinc-800/90 bg-zinc-950/80 p-4 text-sm text-zinc-400">
            {zh ? '无法读取本机应用行为设置。' : 'Could not read local app behavior settings.'}
          </div>
        ) : (
          <div className="max-w-3xl space-y-4">
            <section className="rounded-[1.35rem] border border-zinc-800/90 bg-[linear-gradient(180deg,rgba(15,15,17,0.98),rgba(10,10,12,0.94))] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
              <p className="text-sm font-medium text-zinc-100">{zh ? '应用行为' : 'App behavior'}</p>
              <p className="mt-1 text-xs leading-5 text-zinc-500">
                {zh
                  ? '这些偏好只保存在这台电脑。关闭窗口后 Wemux 会继续在后台运行本机任务，可从菜单栏或程序坞恢复窗口。'
                  : 'These preferences live on this computer only. Closing the window keeps local tasks running in the background; reopen Wemux from the menu bar or Dock.'}
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-zinc-100">{zh ? '退出保护' : 'Exit protection'}</p>
                  <p className="mt-1 text-xs leading-5 text-zinc-500">
                    {zh
                      ? '选择退出 Wemux 时何时先确认：默认仅本机有任务运行或排队时保护；选择“等待任务结束再退出”后会先实际暂停本机节点接收新任务，待现有任务完成后再退出。'
                      : 'Choose when quitting asks first. The default protects only while local tasks are active or unknown; waiting for tasks actually pauses new task intake on the local node before exiting once existing tasks finish.'}
                  </p>
                </div>
                <NativeSelect
                  value={snapshot.settings.exitProtection}
                  disabled={busyAction !== null}
                  onChange={(event) => {
                    void updateSettings({ exitProtection: event.target.value as ExitProtectionMode })
                  }}
                  aria-label={zh ? '退出保护' : 'Exit protection'}
                >
                  <option value="busy">{zh ? '仅本机有任务时（默认）' : 'Only when local tasks are active (default)'}</option>
                  <option value="always">{zh ? '总是询问' : 'Always ask'}</option>
                  <option value="never">{zh ? '从不保护' : 'Never'}</option>
                </NativeSelect>
              </div>

              <div className="mt-3 flex items-start justify-between gap-4 rounded-xl border border-zinc-800/80 bg-zinc-950/60 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-sm text-zinc-100">{zh ? '退出应用后继续运行本机节点' : 'Keep local node running after exit'}</p>
                  <p className="mt-1 text-xs leading-5 text-zinc-500">
                    {zh
                      ? '默认关闭：退出 Wemux 时会先验证并真正停止由本应用管理的本机节点（无法确认归属或停止结果时不会误杀进程，仅保守断开控制面）。开启后，本机节点会在应用退出后继续运行并接收任务；手动停止的节点永远不会自动拉起。'
                      : 'Off by default: quitting Wemux verifies and actually stops the app-managed local node (if ownership or stop cannot be verified, no process is killed and the control plane is only disconnected conservatively). Enable this to let the local node keep running and taking work after exit; a node you stopped manually is never auto-started.'}
                  </p>
                </div>
                <Switch
                  checked={snapshot.settings.keepLocalNodeRunningAfterExit}
                  disabled={busyAction !== null}
                  onCheckedChange={(checked) => {
                    void updateSettings({ keepLocalNodeRunningAfterExit: checked })
                  }}
                  aria-label={zh ? '退出应用后继续运行本机节点' : 'Keep local node running after exit'}
                />
              </div>
            </section>

            <section className="rounded-[1.35rem] border border-zinc-800/90 bg-[linear-gradient(180deg,rgba(15,15,17,0.98),rgba(10,10,12,0.94))] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-zinc-100">{zh ? '本机节点' : 'Local node'}</p>
                  <p className="mt-1 text-xs leading-5 text-zinc-500">
                    {zh
                      ? `当前状态：${nodeLabel}。只有确认本机节点已停止且不会自动重启后才会显示为“已手动停止”；仅断开控制面不等于停止节点。手动停止后，刷新页面、重新登录或重启应用都不会自动拉起；有任务运行时不能停止，不会误杀任务或影响远端节点。`
                      : `Status: ${nodeLabel}. It is shown as stopped by you only after the app-managed node is verified stopped and cannot auto-restart; disconnecting the control plane alone is not stopping the node. After a manual stop, refreshing, signing in again, or restarting will not auto-start it. It cannot stop while tasks are active, so running work and remote nodes are untouched.`}
                  </p>
                  {nodeReasonText ? (
                    <p className="mt-1 text-xs text-amber-300">{nodeReasonText}</p>
                  ) : null}
                  {runtimeUnknown ? (
                    <p className="mt-1 text-xs text-zinc-500">
                      {zh ? '当前无法确认本机节点状态，已停用“停止本机节点”以免误判；可尝试显式启动并重新验证。' : 'The local node state is unconfirmed, so Stop is disabled to avoid a false stop; you can explicitly start and re-verify.'}
                    </p>
                  ) : null}
                  {snapshot.draining ? (
                    <p className="mt-1 text-xs text-amber-300">
                      {zh ? '正在等待本机任务结束，本机节点已暂停接收新任务；取消等待或切换会话后会恢复接收任务。' : 'Waiting for local tasks to finish; the local node is paused from taking new tasks and resumes if waiting is cancelled or the session scope changes.'}
                    </p>
                  ) : null}
                  {snapshot.draining || snapshot.exitWait?.intakePausePending ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => { void cancelWait() }}
                        disabled={busyAction !== null}
                        className="border-amber-500/40 bg-amber-500/10 text-amber-100 hover:bg-amber-500/20"
                      >
                        {busyAction === 'cancel-wait' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                        {snapshot.draining
                          ? (zh ? '取消等待并恢复接单' : 'Cancel waiting and restore intake')
                          : (zh ? '重试恢复接单' : 'Retry restoring task intake')}
                      </Button>
                    </div>
                  ) : null}
                  {!snapshot.draining && snapshot.exitWait?.intakePausePending ? (
                    <p className="mt-1 text-xs text-amber-300">
                      {zh ? '本次退出等待的暂停尚未确认解除，本机节点可能仍在拒收新任务；请点击“重试恢复接单”。' : 'The pause from the exit wait is not confirmed released yet; the local node may still refuse new tasks. Use “Retry restoring task intake”.'}
                    </p>
                  ) : null}
                </div>
                {stoppedByUser || runtimeState === 'unknown' || notInstalled ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => { void startLocalNode() }}
                    disabled={startDisabled}
                    className="bg-zinc-100 text-zinc-950 hover:bg-zinc-200"
                  >
                    {busyAction === 'start' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
                    {zh ? '启动本机节点' : 'Start local node'}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => { void stopLocalNode() }}
                    disabled={stopDisabled}
                    className="border-zinc-700 bg-zinc-950 text-zinc-200 hover:bg-zinc-900 hover:text-zinc-50"
                  >
                    {busyAction === 'stop' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Square className="mr-1.5 h-3.5 w-3.5" />}
                    {zh ? '停止本机节点' : 'Stop local node'}
                  </Button>
                )}
              </div>
              {notice ? <p className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">{notice}</p> : null}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
