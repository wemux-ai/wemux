// [INPUT]: Local-node observation fields from the desktop app-behavior snapshot plus the UI language and action results.
// [OUTPUT]: Pure view-model for the "This Computer → Local node" section: truthful state label, guidance copy, available start/repair actions, and start/stop failure messages.
// [POS]: Shared by app-behavior-panel.tsx and its unit tests so state semantics and copy stay in one place.
// [PROTOCOL]: Update this header when the local-node state contract changes, then check apps/web/AGENTS.md.

export type LocalNodeRuntimeState = 'running' | 'stopped' | 'not_running' | 'not_installed' | 'start_failed' | 'unknown'
export type ControlPlaneConnection = 'connected' | 'disconnected' | 'unpaired' | 'unknown'

export type LocalNodeActionResult = {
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

export type LocalNodeViewInput = {
  zh: boolean
  running: boolean
  stoppedByUser: boolean
  desiredState: 'running' | 'stopped'
  runtimeState: LocalNodeRuntimeState
  controlPlaneConnection: ControlPlaneConnection
  reason?: string | null
  error?: string | null
}

export type LocalNodeView = {
  runtimeState: LocalNodeRuntimeState
  notInstalled: boolean
  startFailed: boolean
  notRunning: boolean
  /** Requested stop that could not be verified: the ONLY state that may show "cannot confirm stopped". */
  stoppedUnverified: boolean
  pendingUnknown: boolean
  runtimeUnknown: boolean
  manualStopNotInEffect: boolean
  disconnectedOnly: boolean
  label: string
  reasonText: string | null
  showStartButton: boolean
  showReinstallButton: boolean
  startButtonLabel: string
  stopDisabled: boolean
}

export const isInstallFailureReason = (reason: string) => (
  reason.startsWith('installer_')
  || reason === 'worker_not_running_after_install'
  || reason === 'local worker install failed'
  || reason === 'control_plane_not_configured'
  || reason === 'invalid pairing code'
  || reason === 'install_failed'
)

export const describeLocalNodeStopFailure = (
  result: LocalNodeActionResult | null | undefined,
  zh: boolean,
) => {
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

export const describeLocalNodeStartFailure = (
  result: LocalNodeActionResult | null | undefined,
  zh: boolean,
) => {
  const reason = result?.reason || result?.error || 'unknown'
  const detail = typeof result?.error === 'string' && result.error.trim() && result.error.trim() !== reason
    ? result.error.trim()
    : ''
  if (reason === 'not_installed') {
    return zh ? '未安装当前通道的本机节点。' : 'The current-channel local node is not installed.'
  }
  if (isInstallFailureReason(reason)) {
    return zh
      ? `安装本机节点失败（${reason}）。请检查网络连接后点击“重新安装本机节点”。`
      : `Could not install the local node (${reason}). Check your network connection, then use “Reinstall local node”.`
  }
  if (reason === 'connect_failed') {
    return zh ? '本机节点进程已启动，但未能连接控制面，请稍后重试。' : 'The local node process started, but it could not connect to the control plane. Try again shortly.'
  }
  if (reason === 'worker_not_running' || reason === 'start_failed' || reason === 'start_unverified' || reason === 'status_unverified' || reason === 'pairing_state_unknown') {
    return zh
      ? `启动本机节点失败${detail ? `：${detail}` : ''}。请点击“重试启动”；如果仍然失败，请点击“重新安装本机节点”修复安装。`
      : `Could not start the local node${detail ? `: ${detail}` : ''}. Retry the start; if it still fails, use “Reinstall local node” to repair the installation.`
  }
  if (reason === 'stopped_by_user') {
    return zh ? '已手动停止本机节点，不会自动启动；请点击“启动本机节点”。' : 'The local node was stopped by you and will not auto-start; use “Start local node”.'
  }
  if (reason === 'stale_session') {
    return zh ? '会话已切换，本次启动结果未应用。' : 'The session changed, so this start result was not applied.'
  }
  return zh
    ? `启动本机节点失败：${detail || reason}。请点击“重试启动”，或点击“重新安装本机节点”修复安装。`
    : `Could not start the local node: ${detail || reason}. Retry the start or use “Reinstall local node”.`
}

export const resolveLocalNodeView = (input: LocalNodeViewInput): LocalNodeView => {
  const { zh, running: nodeRunning, stoppedByUser, desiredState, runtimeState, controlPlaneConnection } = input
  const nodeError = typeof input.error === 'string' && input.error.trim() ? input.error.trim() : null

  // "Cannot confirm stopped" is reserved for a requested stop that could not be
  // verified. A node that should be running never shows the stop message.
  const stoppedUnverified = !nodeRunning && desiredState === 'stopped' && runtimeState === 'unknown'
  const notInstalled = !nodeRunning && !stoppedByUser && runtimeState === 'not_installed'
  const startFailed = !nodeRunning && !stoppedByUser && runtimeState === 'start_failed'
  const notRunning = !nodeRunning && !stoppedByUser && runtimeState === 'not_running'
  const pendingUnknown = !nodeRunning && !stoppedByUser && runtimeState === 'unknown' && !stoppedUnverified
  const manualStopNotInEffect = desiredState === 'stopped' && runtimeState === 'running'
  const disconnectedOnly = runtimeState === 'running' && controlPlaneConnection === 'disconnected'

  const label = stoppedByUser
    ? (zh ? '已手动停止（不会自动启动）' : 'Stopped by you (will not auto-start)')
    : notInstalled
      ? (zh ? '未安装' : 'Not installed')
      : startFailed
        ? (zh ? '启动失败' : 'Start failed')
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
                : notRunning
                  ? (zh ? '未运行' : 'Not running')
                  : stoppedUnverified
                    ? (zh ? '无法确认已停止（状态未知）' : 'Cannot confirm stopped (unknown)')
                    : (zh ? '正在确认状态…' : 'Checking status…')

  const reasonText = notInstalled
    ? (zh
      ? '这台电脑还没有安装当前通道的本机节点。打开桌面端会自动安装并启动（无需单独点击“安装并启动本机节点”）；也可以前往节点管理查看实时状态并重试。'
      : 'This computer does not have the current-channel local node installed yet. Opening the desktop app installs and starts it automatically (no separate “Install and start local node” step is needed); check live status and retry in Workstation Management.')
    : startFailed
      ? (zh
        ? `本机节点启动失败${nodeError ? `：${nodeError}` : ''}。请前往节点管理重试启动；如果仍然失败，可在那里重新安装本机节点修复当前通道的安装。`
        : `The local node failed to start${nodeError ? `: ${nodeError}` : ''}. Retry in Workstation Management; if it still fails, reinstall the local node there to repair the current-channel install.`)
      : notRunning
        ? (zh
          ? '本机节点当前未运行。点击“启动本机节点”启动并连接控制面。'
          : 'The local node is not running. Use “Start local node” to start it and connect to the control plane.')
        : stoppedUnverified
          ? (zh ? '无法确认本机节点是否已停止，因此不会显示为“已停止”。' : 'The local node cannot be confirmed stopped, so it is not shown as stopped.')
          : runtimeState === 'running' && controlPlaneConnection === 'disconnected'
            ? (zh ? '控制面已断开，但本机节点进程仍在运行，并未真正停止。' : 'The control plane is disconnected, but the local node process is still running; it is not actually stopped.')
            : manualStopNotInEffect
              ? (zh ? '之前已确认停止的节点再次运行，已恢复为未停止状态。' : 'A previously stopped node is running again, so it is no longer shown as stopped.')
              : pendingUnknown
                ? (zh ? '正在确认本机节点状态，请稍候；也可以点击“启动本机节点”。' : 'Checking the local node status; you can also start it explicitly.')
                : null

  const startButtonLabel = notInstalled
    ? (zh ? '安装并启动本机节点' : 'Install and start local node')
    : startFailed
      ? (zh ? '重试启动' : 'Retry start')
      : (zh ? '启动本机节点' : 'Start local node')

  return {
    runtimeState,
    notInstalled,
    startFailed,
    notRunning,
    stoppedUnverified,
    pendingUnknown,
    runtimeUnknown: stoppedUnverified,
    manualStopNotInEffect,
    disconnectedOnly,
    label,
    reasonText,
    showStartButton: !nodeRunning,
    showReinstallButton: startFailed,
    startButtonLabel,
    stopDisabled: stoppedUnverified || notInstalled || !nodeRunning,
  }
}
