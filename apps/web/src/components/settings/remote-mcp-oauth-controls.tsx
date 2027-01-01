/**
 * [INPUT]: Selected MCP server policy + remote MCP OAuth API methods.
 * [OUTPUT]: Connect (DCR) / manual Client ID+Secret fallback / status badges / disconnect controls; never renders tokens or secrets.
 * [POS]: Additive MCP settings panel subcomponent for standard remote MCP OAuth 2.1 connections.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ExternalLink, KeyRound, Loader2, PlugZap, RefreshCw, Unplug } from 'lucide-react'
import { normalizeRemoteMcpServerUrl, type RemoteMcpConnectionPublic } from '@shared/remote-mcp-oauth'
import { api } from '../../lib/api'
import type { McpServerPolicy } from '../../lib/agent-config'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

const statusTone: Record<RemoteMcpConnectionPublic['status'], string> = {
  connected: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-200',
  pending: 'border-amber-500/20 bg-amber-500/10 text-amber-200',
  error: 'border-rose-500/20 bg-rose-500/10 text-rose-200',
}

const statusLabel: Record<RemoteMcpConnectionPublic['status'], string> = {
  connected: 'Connected',
  pending: 'Pending',
  error: 'Error',
}

const authModeLabel = (mode: RemoteMcpConnectionPublic['authMode']) => {
  if (mode === 'oauth_dcr') return 'OAuth · DCR'
  if (mode === 'oauth_manual') return 'OAuth · Manual client'
  return 'None'
}

const formatExpiresAt = (value?: string) => {
  if (!value) return ''
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) return ''
  return new Date(parsed).toLocaleString()
}

const openAuthorizeUrl = (url: string) => {
  const opened = window.open(url, '_blank', 'noopener,noreferrer')
  if (!opened) {
    window.location.assign(url)
  }
}

export function RemoteMcpOAuthControls({ server }: { server: McpServerPolicy }) {
  const [connections, setConnections] = useState<RemoteMcpConnectionPublic[]>([])
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState('')
  const [error, setError] = useState('')
  const [manualNeeded, setManualNeeded] = useState(false)
  const [manualMessage, setManualMessage] = useState('')
  const [manualClientId, setManualClientId] = useState('')
  const [manualClientSecret, setManualClientSecret] = useState('')

  const normalizedTarget = useMemo(() => normalizeRemoteMcpServerUrl(server.target), [server.target])
  const supportsRemoteOAuth = !server.managedBySystem
    && server.transport !== 'stdio'
    && /^https?:\/\//i.test(server.target.trim())

  const serverConnections = useMemo(() => (
    connections.filter((item) => (
      item.mcpServerId === server.id
      || normalizeRemoteMcpServerUrl(item.serverUrl) === normalizedTarget
    ))
  ), [connections, normalizedTarget, server.id])

  const loadConnections = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.listRemoteMcpOAuthConnections()
      setConnections(response.connections)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '加载远程 MCP 连接状态失败。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setManualNeeded(false)
    setManualMessage('')
    setManualClientId('')
    setManualClientSecret('')
    setError('')
    if (!supportsRemoteOAuth) {
      setConnections([])
      return
    }
    void loadConnections()
  }, [supportsRemoteOAuth, server.target, loadConnections])

  if (!supportsRemoteOAuth) {
    return null
  }

  const handleConnect = async () => {
    if (busyAction) return
    setBusyAction('connect')
    setError('')
    try {
      const result = await api.startRemoteMcpOAuth({
        serverUrl: server.target,
        mcpServerId: server.id,
        name: server.name,
      })
      if (result.status === 'needs_manual_client') {
        setManualNeeded(true)
        setManualMessage(result.message)
        return
      }
      setManualNeeded(false)
      openAuthorizeUrl(result.authorizeUrl)
      await loadConnections()
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : '发起远程 MCP OAuth 连接失败。')
    } finally {
      setBusyAction('')
    }
  }

  const handleManualSubmit = async () => {
    if (busyAction) return
    const clientId = manualClientId.trim()
    if (!clientId) {
      setError('请填写 Client ID。')
      return
    }
    setBusyAction('manual')
    setError('')
    try {
      const result = await api.completeRemoteMcpOAuthManual({
        serverUrl: server.target,
        mcpServerId: server.id,
        name: server.name,
        clientId,
        clientSecret: manualClientSecret.trim() || undefined,
      })
      openAuthorizeUrl(result.authorizeUrl)
      setManualNeeded(false)
      setManualMessage('')
      setManualClientSecret('')
      await loadConnections()
    } catch (manualError) {
      setError(manualError instanceof Error ? manualError.message : '保存手动 OAuth 客户端配置失败。')
    } finally {
      setBusyAction('')
    }
  }

  const handleDisconnect = async (connectionId: string) => {
    if (busyAction) return
    setBusyAction(`disconnect:${connectionId}`)
    setError('')
    try {
      await api.deleteRemoteMcpOAuthConnection(connectionId)
      await loadConnections()
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : '断开远程 MCP 连接失败。')
    } finally {
      setBusyAction('')
    }
  }

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4">
      <div className="flex items-start gap-3">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-2 text-zinc-300">
          <PlugZap className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold text-zinc-100">Remote MCP OAuth 2.1</h4>
          <p className="mt-1 text-xs leading-5 text-zinc-500">
            远程 http(s) MCP 支持标准 OAuth 授权。令牌只加密存储在服务端，不会回显到聊天或接口列表。
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={loading || Boolean(busyAction)}
          onClick={() => void loadConnections()}
          className="text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          title="刷新连接状态"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </Button>
      </div>

      <div className="mt-4 space-y-3">
        {serverConnections.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 px-4 py-4 text-xs leading-5 text-zinc-500">
            尚未连接。点击 Connect 后会先尝试 Dynamic Client Registration；若远端不支持 DCR，将显示 Client ID / Client Secret 表单。
          </div>
        ) : null}

        {serverConnections.map((connection) => (
          <div key={connection.connectionId} className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge className={statusTone[connection.status]}>{statusLabel[connection.status]}</Badge>
                <Badge className="border-zinc-700 bg-zinc-900 text-zinc-300">{authModeLabel(connection.authMode)}</Badge>
                {connection.accountLabel ? (
                  <span className="truncate text-xs text-zinc-400">{connection.accountLabel}</span>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={Boolean(busyAction)}
                onClick={() => void handleDisconnect(connection.connectionId)}
                className="text-rose-200 hover:bg-rose-500/10 hover:text-rose-100"
              >
                {busyAction === `disconnect:${connection.connectionId}`
                  ? <Loader2 size={12} className="animate-spin" />
                  : <Unplug size={12} />}
                Disconnect
              </Button>
            </div>
            <div className="mt-2 space-y-1 text-[11px] leading-5 text-zinc-500">
              <p className="break-all font-mono text-zinc-500">{connection.serverUrl}</p>
              {connection.expiresAt ? (
                <p>Token expires: {formatExpiresAt(connection.expiresAt)}
                  {connection.hasClientSecret ? ' · client secret stored' : ''}
                </p>
              ) : connection.hasClientSecret ? (
                <p>Client secret stored encrypted on server.</p>
              ) : null}
              {connection.status === 'error' && connection.error ? (
                <p className="text-rose-300">{connection.error}</p>
              ) : null}
            </div>
          </div>
        ))}

        {manualNeeded ? (
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-4">
            <div className="flex items-center gap-2 text-xs font-medium text-amber-200">
              <KeyRound size={14} />
              Manual OAuth client fallback
            </div>
            <p className="mt-2 text-xs leading-5 text-amber-100/70">
              {manualMessage || '远端未提供 Dynamic Client Registration，请填写预先注册的 OAuth Client 信息。'}
            </p>
            <div className="mt-3 space-y-2">
              <Input
                value={manualClientId}
                onChange={(event) => setManualClientId(event.target.value)}
                placeholder="Client ID"
                autoComplete="off"
                className="h-9 border-zinc-800 bg-zinc-950/80 font-mono text-xs text-zinc-100 placeholder:text-zinc-500"
              />
              <Input
                type="password"
                value={manualClientSecret}
                onChange={(event) => setManualClientSecret(event.target.value)}
                placeholder="Client Secret（可选，仅加密存储）"
                autoComplete="new-password"
                className="h-9 border-zinc-800 bg-zinc-950/80 font-mono text-xs text-zinc-100 placeholder:text-zinc-500"
              />
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={() => {
                  setManualNeeded(false)
                  setManualMessage('')
                  setManualClientSecret('')
                }}
                className="text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyAction) || !manualClientId.trim()}
                onClick={() => void handleManualSubmit()}
                className="bg-zinc-100 text-zinc-950 hover:bg-zinc-200"
              >
                {busyAction === 'manual' ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />}
                继续授权
              </Button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            disabled={Boolean(busyAction)}
            onClick={() => void handleConnect()}
            className="bg-zinc-100 text-zinc-950 hover:bg-zinc-200"
          >
            {busyAction === 'connect' ? <Loader2 size={12} className="animate-spin" /> : <PlugZap size={12} />}
            {serverConnections.some((item) => item.status === 'connected') ? 'Reconnect' : 'Connect'}
          </Button>
          <p className="text-[11px] leading-5 text-zinc-500">
            OAuth 2.1 + PKCE · 授权成功后自动回到 Wemux。
          </p>
        </div>

        {error ? (
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs leading-5 text-rose-200">
            {error}
          </div>
        ) : null}
      </div>
    </section>
  )
}
