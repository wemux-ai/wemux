// [INPUT]: fileId (+ optional workspaceId via route search/current collaboration workspace), auth token in localStorage.
// [OUTPUT]: Collaborative BlockNote document page: realtime editing over Hocuspocus, role-aware read-only mode, Markdown export, version save/list/restore, audit panel, agent-delete confirmation.
// [POS]: Phase 1 docs MVP web page at /doc/$fileId, embedded in the main web app shell; Drive file rows for collab docs navigate here.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useState } from 'react'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { useCreateBlockNote } from '@blocknote/react'
import { withCollaboration } from '@blocknote/core/yjs'
import { BlockNoteView } from '@blocknote/mantine'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Download, History, Loader2, Save, X } from 'lucide-react'
import type { DocAuditEventRecord, DocConfirmationRecord, DocVersionRecord, DriveFileRecord, DrivePermissionRole } from '@shared/types'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/mantine/style.css'
import '@blocknote/core/style.css'
import { api } from '../../lib/api'
import { getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { Button } from '../ui/button'

const canEditRole = (role: DrivePermissionRole | undefined) => role === 'owner' || role === 'manage' || role === 'edit'

const storedUserName = () => {
  if (typeof window === 'undefined') return '我'
  try {
    const raw = localStorage.getItem('user')
    if (!raw) return '我'
    const parsed = JSON.parse(raw) as { name?: string }
    return parsed.name?.trim() || '我'
  } catch {
    return '我'
  }
}

const collectText = (node: any): string => {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node.text === 'string') return node.text
  if (Array.isArray(node.content)) return node.content.map(collectText).join('')
  return ''
}

function CollabEditor({
  ydoc,
  provider,
  userName,
  editable,
}: {
  ydoc: Y.Doc
  provider: HocuspocusProvider
  userName: string
  editable: boolean
}) {
  const editor = useCreateBlockNote(withCollaboration({
    collaboration: {
      provider: provider.awareness ? { awareness: provider.awareness } : undefined,
      fragment: ydoc.getXmlFragment('prosemirror'),
      user: { name: userName, color: '#2563eb' },
    },
  }), [provider])

  return (
    <div className="min-h-[480px] rounded-xl border border-zinc-800 bg-white p-3 text-zinc-900 shadow-sm">
      <BlockNoteView editor={editor} editable={editable} />
    </div>
  )
}

export function DocPage({ fileId }: { fileId: string }) {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { workspaceId?: string }
  const workspaceId = useMemo(() => {
    const fromSearch = typeof search?.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined
    return fromSearch ?? getStoredCollaborationWorkspaceId() ?? null
  }, [search?.workspaceId])
  const [token, setToken] = useState<string | null>(null)
  const [file, setFile] = useState<DriveFileRecord | null>(null)
  const [role, setRole] = useState<DrivePermissionRole | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'synced' | 'error'>('idle')
  const [session, setSession] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null)
  const [versions, setVersions] = useState<DocVersionRecord[]>([])
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditEvents, setAuditEvents] = useState<DocAuditEventRecord[]>([])
  const [pendingConfirmations, setPendingConfirmations] = useState<DocConfirmationRecord[]>([])
  const [busy, setBusy] = useState(false)
  const userName = useMemo(() => storedUserName(), [])

  useEffect(() => {
    if (typeof window !== 'undefined') setToken(localStorage.getItem('auth_token'))
  }, [])

  const loadMeta = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const detail = await api.getDoc(workspaceId, fileId)
      setFile(detail.file)
      setRole(detail.role)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载文档失败')
    } finally {
      setLoading(false)
    }
  }, [fileId, workspaceId])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  useEffect(() => {
    if (!file || !token) return
    const ydoc = new Y.Doc()
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const provider = new HocuspocusProvider({
      url: `${wsProto}//${window.location.host}/api/collab/docs/${encodeURIComponent(fileId)}/ws`,
      name: fileId,
      document: ydoc,
      token,
      WebSocketPolyfill: WebSocket as any,
      onSynced: () => setStatus('synced'),
      onAuthenticationFailed: ({ reason }: { reason: string }) => {
        setStatus('error')
        setError(`无法访问此文档（${reason || 'permission-denied'}）`)
      },
      onStatus: ({ status: next }: { status: string }) => {
        setStatus((prev) => (prev === 'synced' ? prev : next === 'connected' ? 'connecting' : next as typeof prev))
      },
    } as any)
    setSession({ ydoc, provider })
    setStatus('connecting')
    return () => {
      setSession(null)
      try { provider.destroy() } catch { /* ignore */ }
      try { ydoc.destroy() } catch { /* ignore */ }
    }
  }, [file?.id, fileId, token])

  const canEdit = canEditRole(role)

  const loadConfirmations = useCallback(async () => {
    if (!canEdit) {
      setPendingConfirmations([])
      return
    }
    try {
      const res = await api.listDocConfirmations(workspaceId, fileId)
      setPendingConfirmations(res.confirmations)
    } catch {
      setPendingConfirmations([])
    }
  }, [canEdit, fileId, workspaceId])

  useEffect(() => {
    if (!file) return
    void loadConfirmations()
  }, [file?.id, loadConfirmations])

  const loadVersions = useCallback(async () => {
    try {
      const res = await api.listDocVersions(workspaceId, fileId)
      setVersions(res.versions)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '加载版本历史失败')
    }
  }, [fileId, workspaceId])

  const toggleVersions = () => {
    const next = !versionsOpen
    setVersionsOpen(next)
    if (next) {
      setAuditOpen(false)
      void loadVersions()
    }
  }

  const loadAudit = useCallback(async () => {
    try {
      const res = await api.listDocAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '加载审计失败')
    }
  }, [fileId, workspaceId])

  const toggleAudit = () => {
    const next = !auditOpen
    setAuditOpen(next)
    if (next) {
      setVersionsOpen(false)
      void loadAudit()
    }
  }

  const handleDecideConfirmation = async (confirmationId: string, decision: 'approve' | 'reject') => {
    try {
      setBusy(true)
      await api.decideDocConfirmation(confirmationId, decision)
      setMessage(decision === 'approve'
        ? '已批准。文档仍保留，待发起删除的 Agent 再次提交后才会进入回收站。'
        : '已拒绝该删除请求。')
      await loadConfirmations()
      if (auditOpen) await loadAudit()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '处理确认失败')
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async () => {
    try {
      setBusy(true)
      const markdown = await api.exportDoc(workspaceId, fileId, 'md')
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${(file?.name || 'document').replace(/[\\/:*?"<>|]+/g, '_')}.md`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setMessage('已导出 Markdown')
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveVersion = async () => {
    try {
      setBusy(true)
      const res = await api.saveDocVersion(workspaceId, fileId)
      setMessage(`已保存版本 v${res.version.version}`)
      setVersionsOpen(true)
      await loadVersions()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '保存版本失败')
    } finally {
      setBusy(false)
    }
  }

  const handleRestoreVersion = async (version: number) => {
    if (!window.confirm(`确认恢复到版本 v${version}？当前在线编辑会断开并重新加载该版本内容。`)) return
    try {
      setBusy(true)
      await api.restoreDocVersion(workspaceId, fileId, version)
      setMessage(`已恢复到版本 v${version}`)
      window.location.reload()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '恢复版本失败')
      setBusy(false)
    }
  }

  const statusText = status === 'synced' ? '已同步' : status === 'error' ? '连接失败' : status === 'connecting' ? '连接中…' : '等待中'
  const roleText = role === 'owner' ? '所有者' : role === 'manage' ? '可管理' : role === 'edit' ? '可编辑' : role === 'read' ? '只读' : ''

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-900 px-4 py-2.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate({ to: '/drive' })}
          className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
        >
          <ArrowLeft className="mr-1 h-3.5 w-3.5" />Drive
        </Button>
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold text-zinc-100" data-testid="doc-title">{file?.name ?? '协作文档'}</h1>
          {roleText ? <span className="shrink-0 rounded-md border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-400" data-testid="doc-role">{roleText}</span> : null}
          <span className="shrink-0 text-[11px] text-zinc-500" data-testid="doc-status">{statusText}</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {canEdit ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || status !== 'synced'}
              onClick={() => void handleSaveVersion()}
              className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Save className="mr-1 h-3.5 w-3.5" />保存版本
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleExport()}
            disabled={busy}
            className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <Download className="mr-1 h-3.5 w-3.5" />导出 Markdown
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleVersions}
            className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <History className="mr-1 h-3.5 w-3.5" />版本历史{versions.length > 0 ? ` (${versions.length})` : ''}
          </Button>
          {canEdit ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleAudit}
              className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
            >
              审计{auditEvents.length > 0 ? ` (${auditEvents.length})` : ''}
            </Button>
          ) : null}
        </div>
      </div>

      {message ? (
        <div className="border-b border-zinc-900 bg-zinc-950 px-4 py-1.5 text-xs text-zinc-400" data-testid="doc-message">{message}</div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-sm text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />加载中…
            </div>
          ) : error ? (
            <div className="mx-auto max-w-lg rounded-xl border border-red-900/60 bg-red-950/20 px-5 py-6 text-sm text-red-300" data-testid="doc-error">
              {error}
            </div>
          ) : session && file ? (
            <>
              {!canEdit ? (
                <div className="mb-3 rounded-lg border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-300">
                  当前为只读权限，编辑内容不会被保存。
                </div>
              ) : null}
              {canEdit && pendingConfirmations.length > 0 ? (
                <div className="mb-3 space-y-2" data-testid="doc-confirmations">
                  {pendingConfirmations.map((confirmation) => (
                    <div key={confirmation.id} className="rounded-lg border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-100">
                      <p>
                        Agent {confirmation.requestedByAgentId ?? confirmation.requestedById} 请求删除此文档。
                        批准后文档仍保留，需该 Agent 再次提交删除才会进入回收站。
                        {new Date(confirmation.expiresAt).toLocaleString('zh-CN')} 前有效。
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          data-testid="doc-confirm-approve"
                          disabled={busy}
                          className="rounded-md bg-amber-200 px-2 py-1 text-amber-950 disabled:opacity-50"
                          onClick={() => void handleDecideConfirmation(confirmation.id, 'approve')}
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          data-testid="doc-confirm-reject"
                          disabled={busy}
                          className="rounded-md border border-amber-800 px-2 py-1 text-amber-100 disabled:opacity-50"
                          onClick={() => void handleDecideConfirmation(confirmation.id, 'reject')}
                        >
                          拒绝
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
              <CollabEditor ydoc={session.ydoc} provider={session.provider} userName={userName} editable={canEdit} />
            </>
          ) : null}
        </div>

        {auditOpen ? (
          <aside className="w-72 shrink-0 overflow-auto border-l border-zinc-900 bg-[#060607] p-3" data-testid="doc-audit-panel">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300">审计</span>
              <button className="text-zinc-500 hover:text-zinc-200" onClick={() => setAuditOpen(false)} aria-label="关闭审计">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {auditEvents.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-600">暂无审计记录。</p>
            ) : (
              <div className="space-y-1.5">
                {auditEvents.map((event) => (
                  <div key={event.id} className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs">
                    <div className="font-medium text-zinc-200">{event.action}</div>
                    <div className="mt-1 text-[11px] text-zinc-500">
                      {event.actorType}:{event.actorId}
                    </div>
                    <div className="mt-1 text-[11px] text-zinc-600">{new Date(event.createdAt).toLocaleString('zh-CN')}</div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        ) : null}

        {versionsOpen ? (
          <aside className="w-72 shrink-0 overflow-auto border-l border-zinc-900 bg-[#060607] p-3" data-testid="doc-versions-panel">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-300">版本历史</span>
              <button className="text-zinc-500 hover:text-zinc-200" onClick={() => setVersionsOpen(false)} aria-label="关闭版本历史">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {versions.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-600">暂无版本快照。编辑保存或手动保存版本后出现。</p>
            ) : (
              <div className="space-y-1.5">
                {versions.map((version) => (
                  <div key={version.version} className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-zinc-200">v{version.version}</span>
                      <span className="text-[11px] text-zinc-500">{new Date(version.createdAt).toLocaleString('zh-CN')}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500">
                      <span>seq {version.lastSeq} · {Math.max(1, Math.round(version.sizeBytes / 1024))} KB</span>
                      {canEdit ? (
                        <button
                          className="rounded border border-zinc-800 px-1.5 py-0.5 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                          disabled={busy}
                          onClick={() => void handleRestoreVersion(version.version)}
                        >
                          恢复
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  )
}
