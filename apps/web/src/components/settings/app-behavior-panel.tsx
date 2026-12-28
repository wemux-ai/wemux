// [INPUT]: Desktop native bridge commands (app_behavior_get/set, local_node_status/stop/start) and settings shell props.
// [OUTPUT]: "This Computer → App behavior" settings panel: exit protection mode, keep-local-node-on-exit toggle, and manual local-node stop/start.
// [POS]: Desktop-only settings surface; device-local preferences are persisted by the Electron main process and only trusted local main frames may change them.
// [PROTOCOL]: Update this header when the settings contract changes, then check apps/desktop/AGENTS.md.

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Play, Square } from 'lucide-react'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/native-select'
import { Switch } from '../ui/switch'
import { useTranslation } from '../../lib/i18n/react'
import { invokeNativeShell, isDesktopNativeClient } from '../../lib/native-client'

type ExitProtectionMode = 'busy' | 'always' | 'never'

type AppBehaviorSnapshot = {
  settings: {
    exitProtection: ExitProtectionMode
    keepLocalNodeRunningAfterExit: boolean
  }
  localNodeDesiredState: 'running' | 'stopped'
  stoppedByUser: boolean
  draining: boolean
  localNodeStatus: {
    running?: boolean
    online?: boolean
    reason?: string | null
    port?: number | null
  }
}

type LocalNodeActionResult = {
  ok?: boolean
  reason?: string
  error?: string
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
  }, [refresh])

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

  const stopLocalNode = async () => {
    setBusyAction('stop')
    setNotice(null)
    try {
      const result = await invokeNativeShell<LocalNodeActionResult>('local_node_stop')
      if (!result?.ok) {
        const reason = result?.reason || result?.error || 'unknown'
        setNotice(reason === 'tasks_active'
          ? (zh ? '本机还有任务在运行或排队，暂时不能停止节点。' : 'Local tasks are still running or queued, so the node cannot stop yet.')
          : reason === 'activity_unknown'
            ? (zh ? '暂时无法确认本机任务状态，未停止节点。' : 'Local task state is unknown, so the node was not stopped.')
            : (zh ? `停止节点失败：${reason}` : `Could not stop the node: ${reason}`))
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
      await invokeNativeShell<LocalNodeActionResult>('local_node_start')
      await refresh()
    } finally {
      setBusyAction(null)
    }
  }

  const nodeRunning = Boolean(snapshot?.localNodeStatus?.running)
  const stoppedByUser = Boolean(snapshot?.stoppedByUser)
  const nodeLabel = stoppedByUser
    ? (zh ? '已手动停止' : 'Stopped by you')
    : nodeRunning
      ? (zh ? '运行中' : 'Running')
      : (zh ? '未运行' : 'Not running')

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
                      ? '选择退出 Wemux 时何时先确认：默认仅本机有任务运行或排队时保护；选择“等待任务结束再退出”后会先停止接受新任务。'
                      : 'Choose when quitting asks first. The default protects only while local tasks are active or unknown; waiting for tasks stops new task intake first.'}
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
                      ? '默认关闭：退出 Wemux 时不会让本机节点继续接任务。仅在你明确开启时，已独立运行的本机节点才会在应用退出后继续运行；手动停止的节点永远不会自动拉起。'
                      : 'Off by default: quitting Wemux stops the local node from taking new work. Enable this only to let an independently running local node keep going after exit; a node you stopped manually is never auto-started.'}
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
                      ? `当前状态：${nodeLabel}。手动停止后，刷新页面、重新登录或重启应用都不会自动拉起；有任务运行时不能停止，不会误杀任务或影响远端节点。`
                      : `Status: ${nodeLabel}. After a manual stop, refreshing, signing in again, or restarting will not auto-start it. It cannot stop while tasks are active, so running work and remote nodes are untouched.`}
                  </p>
                  {snapshot.draining ? (
                    <p className="mt-1 text-xs text-amber-300">{zh ? '正在等待本机任务结束，已停止接受新任务。' : 'Waiting for local tasks to finish; new task intake is stopped.'}</p>
                  ) : null}
                </div>
                {stoppedByUser ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => { void startLocalNode() }}
                    disabled={busyAction !== null}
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
                    disabled={busyAction !== null}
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
