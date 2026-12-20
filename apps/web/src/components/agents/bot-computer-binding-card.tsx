// [INPUT]: BOT agent id and /api/bots/:botId/computer binding summary.
// [OUTPUT]: Compact read-only bound Computer status with workspace isolation root and manage link.
// [POS]: BOT settings side of the Computer binding entrypoint (P2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Monitor, Unplug } from 'lucide-react'
import type { BotComputerBindingSummary } from '@shared/types'
import { useTranslation } from '../../lib/i18n/react'
import { api } from '../../lib/api'
import { Button } from '../ui/button'
import { readErrorMessage } from '../computers/computer-desktop-protocol'

export function BotComputerBindingCard({ agentId }: { agentId: string }) {
  const { t } = useTranslation()
  const [summary, setSummary] = useState<BotComputerBindingSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api.getBotComputer(agentId)
      .then((response) => {
        if (cancelled) return
        setSummary(response)
        setError(null)
      })
      .catch((loadError) => {
        if (cancelled) return
        setError(readErrorMessage(loadError))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [agentId])

  return (
    <div className="rounded-lg border border-border bg-background/60 px-3 py-2.5" data-bot-computer-card="true">
      <div className="flex flex-wrap items-center gap-2">
        <Monitor className="h-4 w-4 text-muted-foreground" />
        <span className="text-sm font-medium">{t('agents.custom.detail.computer.title', { defaultValue: '绑定的电脑' })}</span>
        <div className="ml-auto">
          <Button asChild type="button" size="sm" variant="outline">
            <Link to={'/computers' as never}>
              {summary?.bound
                ? t('agents.custom.detail.computer.manage', { defaultValue: '管理绑定' })
                : t('agents.custom.detail.computer.bind', { defaultValue: '前往绑定电脑' })}
            </Link>
          </Button>
        </div>
      </div>
      {loading ? (
        <p className="mt-2 text-xs text-muted-foreground">{t('agents.custom.detail.computer.loading', { defaultValue: '读取绑定状态…' })}</p>
      ) : error ? (
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : summary?.bound && summary.computer ? (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p className="text-foreground">
            {summary.computer.name}
            <span className="ml-2 text-muted-foreground">
              {summary.computer.platform} · {summary.computer.online
                ? t('computers.status.online', { defaultValue: '在线' })
                : t('computers.status.offline', { defaultValue: '离线' })}
            </span>
          </p>
          {!summary.computer.allowAgentControl ? (
            <p className="text-amber-700 dark:text-amber-300">
              {t('agents.custom.detail.computer.agentControlOff', { defaultValue: '电脑尚未开启「允许 BOT 操作」。' })}
            </p>
          ) : null}
          {summary.botWorkspaceRoot ? (
            <p className="truncate font-mono text-[11px]" title={summary.botWorkspaceRoot}>{summary.botWorkspaceRoot}</p>
          ) : null}
          <p>{t('agents.custom.detail.computer.sharedNote', { defaultValue: '本机磁盘、工具与浏览器登录态与同账号共享；工作区/worktree/记忆按 BOT 隔离。' })}</p>
        </div>
      ) : (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Unplug className="h-3.5 w-3.5" />
          {t('agents.custom.detail.computer.unbound', { defaultValue: '未绑定电脑；绑定后可调用 computer.* 工具。' })}
        </p>
      )}
    </div>
  )
}
