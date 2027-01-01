// [INPUT]: Composio Connect 连接状态（服务端安全摘要）+ 当前 URL 回调提示
// [OUTPUT]: Integrations 页 Composio 卡片（一键 OAuth 连接、状态查看、刷新令牌、断开连接）
// [POS]: Composio 插件连接 UI —— 仅展示安全摘要，Composio token 永不进入前端状态
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useState } from 'react'
import { Link2, RefreshCw } from 'lucide-react'
import type { ComposioConnectionSummary } from '@shared/composio'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'
import { api } from '../../lib/api'

const connectedTone = 'border-emerald-500/20 bg-emerald-500/10 text-emerald-300'
const warningTone = 'border-amber-500/20 bg-amber-500/10 text-amber-300'
const idleTone = 'border-zinc-700 bg-zinc-900 text-zinc-300'

const readCallbackNotice = () => {
  if (typeof window === 'undefined') {
    return null
  }
  const params = new URLSearchParams(window.location.search)
  const state = params.get('composio')
  if (state === 'connected') {
    return { kind: 'success' as const, reason: '' }
  }
  if (state === 'error') {
    return { kind: 'error' as const, reason: params.get('reason') ?? '' }
  }
  return null
}

export function ComposioIntegrationCard() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<ComposioConnectionSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice] = useState(() => readCallbackNotice())

  const refreshStatus = useCallback(async () => {
    try {
      const response = await api.getComposioStatus()
      setStatus(response.status)
    } catch {
      // 状态加载失败不影响页面其它集成卡片。
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  const connected = Boolean(status?.connected)
  const needsReauth = Boolean(status?.needsReauth)

  const handleConnect = async () => {
    setConnecting(true)
    setError(null)
    try {
      const response = await api.connectComposio('/integrations')
      if (!response.url) {
        throw new Error(t('integrations.composio.connectFailed'))
      }
      window.location.assign(response.url)
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : t('integrations.composio.connectFailed'))
      setConnecting(false)
    }
  }

  const handleRefresh = async () => {
    setRefreshing(true)
    setError(null)
    try {
      const response = await api.refreshComposio()
      setStatus(response.status)
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : t('integrations.composio.refreshFailed'))
    } finally {
      setRefreshing(false)
    }
  }

  const handleDisconnect = async () => {
    setDisconnecting(true)
    setError(null)
    try {
      await api.disconnectComposio()
      setStatus({ connected: false, scopes: [] })
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : t('integrations.composio.disconnectFailed'))
    } finally {
      setDisconnecting(false)
    }
  }

  return (
    <div className="rounded-md border border-zinc-800 bg-zinc-950 p-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-800 bg-zinc-900">
            <Link2 className="h-4 w-4 text-zinc-300" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-zinc-200">{t('integrations.composio.name')}</span>
              <Badge className={cn(
                'rounded-md px-1.5 py-0 text-[10px] font-medium',
                connected && !needsReauth ? connectedTone : needsReauth ? warningTone : idleTone,
              )}>
                {loading
                  ? '…'
                  : connected && !needsReauth
                    ? t('integrations.composio.connected')
                    : needsReauth
                      ? t('integrations.composio.needsReauth')
                      : t('integrations.composio.notConnected')}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">{t('integrations.composio.desc')}</p>
            {connected && status?.connectedAt ? (
              <p className="mt-1 text-[11px] text-zinc-600">
                {t('integrations.composio.connectedSince', { time: new Date(status.connectedAt).toLocaleString() })}
                {status.tokenExpiresAt
                  ? ` · ${t('integrations.composio.tokenExpires', { time: new Date(status.tokenExpiresAt).toLocaleString() })}`
                  : ''}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {connected && !needsReauth ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleRefresh()}
                disabled={refreshing || disconnecting}
              >
                <RefreshCw className={cn('mr-1 h-3 w-3', refreshing && 'animate-spin')} />
                {t('integrations.composio.refresh')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleDisconnect()}
                disabled={disconnecting}
              >
                {t('integrations.composio.disconnect')}
              </Button>
            </>
          ) : (
            <>
              {connected ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => void handleDisconnect()}
                  disabled={disconnecting || connecting}
                >
                  {t('integrations.composio.disconnect')}
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleConnect()}
                disabled={connecting || loading}
              >
                {connecting ? t('integrations.composio.connecting') : t('integrations.composio.connect')}
              </Button>
            </>
          )}
        </div>
      </div>

      {notice?.kind === 'success' ? (
        <p className="mt-2 text-[11px] text-emerald-400">{t('integrations.composio.connectedNotice')}</p>
      ) : null}
      {notice?.kind === 'error' ? (
        <p className="mt-2 text-[11px] text-red-400">
          {notice.reason === 'invalid_state'
            ? t('integrations.composio.invalidStateNotice')
            : t('integrations.composio.errorNotice')}
        </p>
      ) : null}
      {error ? <p className="mt-2 text-[11px] text-red-400">{error}</p> : null}
    </div>
  )
}
