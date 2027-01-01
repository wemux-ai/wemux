// [INPUT]: TanStack Router history actions/location plus optional presentational props for static rendering.
// [OUTPUT]: In-app Back/Forward titlebar buttons with truthful disabled states and explicit no-drag hit targets; navigation never leaves the app's own history entries.
// [POS]: Native Mac titlebar controls in the window-fixed titlebar chrome.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useSyncExternalStore } from 'react'
import { useRouter } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import {
  canNavigateInAppBack,
  canNavigateInAppForward,
  getInAppHistoryTracker,
} from '../lib/in-app-history'
import { useTranslation } from '../lib/i18n/react'
import { cn } from '../lib/utils'
import { Button } from './ui/button'

type AppHistoryNavButtonsProps = {
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
  className?: string
}

const historyButtonClassName =
  'h-[26px] w-[26px] rounded-md text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100 disabled:text-zinc-600 disabled:opacity-45 [-webkit-app-region:no-drag] [app-region:no-drag]'

export function AppHistoryNavButtons({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  className,
}: AppHistoryNavButtonsProps) {
  const { t } = useTranslation()

  return (
    <div
      role="group"
      aria-label={t('history.label')}
      data-testid="app-history-nav"
      className={cn('flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag] [app-region:no-drag]', className)}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onBack}
        disabled={!canGoBack}
        aria-label={t('history.back')}
        title={t('history.back')}
        data-testid="app-history-back"
        className={historyButtonClassName}
      >
        <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onForward}
        disabled={!canGoForward}
        aria-label={t('history.forward')}
        title={t('history.forward')}
        data-testid="app-history-forward"
        className={historyButtonClassName}
      >
        <ArrowRight size={15} strokeWidth={1.8} aria-hidden="true" />
      </Button>
    </div>
  )
}

/** Track only the entries created inside this app document; index 0 is the first in-app entry. */
export function useInAppHistoryNavigation() {
  const router = useRouter()
  // The tracker lives on the router history, so remounting AppHistoryNav keeps Forward history.
  const tracker = getInAppHistoryTracker(router.history)
  const historyState = useSyncExternalStore(tracker.subscribe, tracker.getSnapshot, tracker.getSnapshot)

  const canGoBack = canNavigateInAppBack(historyState)
  const canGoForward = canNavigateInAppForward(historyState)

  const onBack = useCallback(() => {
    if (!canGoBack) return
    router.history.back()
  }, [canGoBack, router])

  const onForward = useCallback(() => {
    if (!canGoForward) return
    router.history.forward()
  }, [canGoForward, router])

  return { canGoBack, canGoForward, onBack, onForward }
}

export function AppHistoryNav({ className }: { className?: string }) {
  const { canGoBack, canGoForward, onBack, onForward } = useInAppHistoryNavigation()
  return (
    <AppHistoryNavButtons
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onBack={onBack}
      onForward={onForward}
      className={className}
    />
  )
}
