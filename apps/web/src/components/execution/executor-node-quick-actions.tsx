// [INPUT]: Executor node, linked computer, managed-cloud start callback, and terminal open callback.
// [OUTPUT]: Prominent node-row quick actions for Remote Terminal, Remote Desktop, and managed-cloud wake.
// [POS]: Unified node list action surface shared by user computers and official cloud nodes.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { Monitor, PlayCircle, TerminalSquare } from 'lucide-react'
import type { ComputerDto, ExecutorRecord } from '@shared/types'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { resolveExecutorQuickActions } from './executor-node-actions'

const tr = (language: string, zh: string, en: string) => language === 'zh' ? zh : en

const secondaryActionClassName = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-900 hover:text-zinc-50'

export function ExecutorNodeQuickActions({
  executor,
  linkedComputer,
  canStartManagedCloud = false,
  waking = false,
  onOpenTerminal,
  onWakeManagedCloud,
}: {
  executor: ExecutorRecord
  linkedComputer?: ComputerDto | null
  canStartManagedCloud?: boolean
  waking?: boolean
  onOpenTerminal: (executorId: string) => void
  onWakeManagedCloud?: (executor: ExecutorRecord) => void | Promise<void>
}) {
  const { language } = useTranslation()
  const actions = resolveExecutorQuickActions({
    executor,
    linkedComputer,
    canStartManagedCloud,
  })

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      data-testid={`executor-quick-actions-${executor.executorId}`}
    >
      {actions.canOpenTerminal ? (
        <Button
          type="button"
          size="sm"
          onClick={() => onOpenTerminal(executor.executorId)}
          data-testid={`executor-open-terminal-${executor.executorId}`}
          className="h-8 gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 hover:bg-white"
        >
          <TerminalSquare className="size-3.5" />
          {tr(language, '远程终端', 'Remote Terminal')}
        </Button>
      ) : actions.canWakeManagedCloud ? (
        <Button
          type="button"
          size="sm"
          onClick={() => { void onWakeManagedCloud?.(executor) }}
          disabled={waking || !onWakeManagedCloud}
          data-testid={`executor-wake-managed-cloud-${executor.executorId}`}
          title={tr(language, '启动官方云节点后即可打开远程终端', 'Start the official cloud node to open a remote terminal')}
          className="h-8 gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <PlayCircle className="size-3.5" />
          {waking
            ? tr(language, '启动中...', 'Starting...')
            : tr(language, '启动节点', 'Start Node')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          disabled
          data-testid={`executor-open-terminal-${executor.executorId}`}
          title={tr(language, '节点在线后可打开远程终端', 'Remote terminal becomes available once the node is online')}
          className="h-8 gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-semibold text-zinc-950 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <TerminalSquare className="size-3.5" />
          {tr(language, '远程终端', 'Remote Terminal')}
        </Button>
      )}

      {actions.showRemoteDesktop && actions.remoteDesktopComputerId ? (
        actions.canOpenRemoteDesktop ? (
          <a
            href={`/computers/${encodeURIComponent(actions.remoteDesktopComputerId)}`}
            data-testid={`executor-open-remote-desktop-${executor.executorId}`}
            title={tr(language, '打开远程桌面', 'Open Remote Desktop')}
            className={secondaryActionClassName}
          >
            <Monitor className="size-3.5" />
            {tr(language, '远程桌面', 'Remote Desktop')}
          </a>
        ) : (
          <span
            aria-disabled="true"
            data-testid={`executor-open-remote-desktop-${executor.executorId}`}
            title={tr(language, '远程桌面当前不可用：需要电脑在线并开启远程桌面权限', 'Remote Desktop is currently unavailable: the computer must be online with remote desktop enabled')}
            className={cn(secondaryActionClassName, 'cursor-not-allowed opacity-45 hover:border-zinc-700 hover:bg-zinc-950 hover:text-zinc-200')}
          >
            <Monitor className="size-3.5" />
            {tr(language, '远程桌面', 'Remote Desktop')}
          </span>
        )
      ) : null}
    </div>
  )
}
