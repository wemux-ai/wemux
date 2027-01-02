// [INPUT]: Desktop local node progress store, desktop bridge availability, and shared retry entrypoint.
// [OUTPUT]: Live local-node lifecycle banner/card and compact sidebar indicator (installing / starting / connecting / online / retryable error).
// [POS]: Shared desktop-shell status surface over the existing official local-node installer; never owns install/pair logic itself.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useState, useSyncExternalStore } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '../ui/button'
import { useTranslation } from '../../lib/i18n/react'
import { isDesktopNativeClient } from '../../lib/native-client'
import {
  describeDesktopLocalNodeProgress,
  getDesktopLocalNodeProgress,
  retryDesktopLocalNodeOnline,
  subscribeDesktopLocalNodeProgress,
} from '../../lib/desktop-local-node'
import { cn } from '../../lib/utils'

export const useDesktopLocalNodeProgress = () => {
  const progress = useSyncExternalStore(
    subscribeDesktopLocalNodeProgress,
    getDesktopLocalNodeProgress,
    getDesktopLocalNodeProgress,
  )
  return progress
}

const useIsDesktopNative = () => {
  const [isDesktop, setIsDesktop] = useState(false)
  useEffect(() => {
    setIsDesktop(isDesktopNativeClient())
  }, [])
  return isDesktop
}

export function DesktopLocalNodeStatusCard({ className }: { className?: string }) {
  const { language } = useTranslation()
  const zh = language === 'zh'
  const isDesktop = useIsDesktopNative()
  const progress = useDesktopLocalNodeProgress()
  if (!isDesktop || progress.phase === 'idle') {
    return null
  }
  const view = describeDesktopLocalNodeProgress(progress, language === 'zh' ? 'zh' : 'en')
  const busy = progress.phase !== 'online' && progress.phase !== 'error'

  return (
    <section
      data-testid="desktop-local-node-status"
      data-phase={progress.phase}
      className={cn(
        'flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
        progress.phase === 'error'
          ? 'border-rose-500/25 bg-rose-500/5 text-rose-100'
          : progress.phase === 'online'
            ? 'border-emerald-500/20 bg-emerald-500/5 text-emerald-100'
            : 'border-sky-500/20 bg-sky-500/5 text-sky-100',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {progress.phase === 'error' ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
        ) : progress.phase === 'online' ? (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-300" />
        ) : (
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-sky-300" />
        )}
        <div className="min-w-0">
          <p className="text-sm font-medium" data-testid="desktop-local-node-status-label">{view.label}</p>
          <p className="mt-0.5 break-all text-xs text-zinc-400" data-testid="desktop-local-node-status-detail">{view.detail}</p>
        </div>
      </div>
      {view.canRetry ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="desktop-local-node-status-retry"
          className="shrink-0 border-rose-400/30 bg-rose-500/10 text-rose-100 hover:bg-rose-500/20"
          onClick={() => { void retryDesktopLocalNodeOnline().catch(() => undefined) }}
        >
          <RefreshCw className="mr-1.5 size-3.5" />
          {zh ? '重试' : 'Retry'}
        </Button>
      ) : busy ? (
        <span className="shrink-0 text-[11px] text-zinc-500">{zh ? '自动进行中' : 'Automatic'}</span>
      ) : null}
    </section>
  )
}

export function SidebarDesktopLocalNodeStatus() {
  const { language } = useTranslation()
  const isDesktop = useIsDesktopNative()
  const progress = useDesktopLocalNodeProgress()
  if (!isDesktop || progress.phase === 'idle') {
    return null
  }
  const view = describeDesktopLocalNodeProgress(progress, language === 'zh' ? 'zh' : 'en')
  return (
    <div
      data-testid="sidebar-local-node-status"
      data-phase={progress.phase}
      className={cn(
        'mt-1 flex items-center gap-2 rounded-md border px-2 py-1.5 text-[11px]',
        progress.phase === 'error'
          ? 'border-rose-500/20 bg-rose-500/5 text-rose-200'
          : progress.phase === 'online'
            ? 'border-emerald-500/15 bg-emerald-500/5 text-emerald-300'
            : 'border-sky-500/20 bg-sky-500/5 text-sky-200',
      )}
    >
      {progress.phase === 'error' ? (
        <AlertTriangle className="size-3 shrink-0" />
      ) : progress.phase === 'online' ? (
        <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
      ) : (
        <Loader2 className="size-3 shrink-0 animate-spin" />
      )}
      <span className="min-w-0 flex-1 truncate">{view.label}</span>
      {view.canRetry ? (
        <button
          type="button"
          onClick={() => { void retryDesktopLocalNodeOnline().catch(() => undefined) }}
          className="shrink-0 text-rose-200 underline-offset-2 hover:underline"
        >
          {language === 'zh' ? '重试' : 'Retry'}
        </button>
      ) : null}
    </div>
  )
}
