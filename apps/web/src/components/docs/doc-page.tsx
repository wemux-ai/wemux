// [INPUT]: fileId (+ optional workspaceId via route search/current collaboration workspace), auth token in localStorage.
// [OUTPUT]: Full-canvas BlockNote collaborative document page: shared editor topbar, inline rename, presence, export menu, version/activity side panel, agent-delete confirmation, share/permission dialog.
// [POS]: Phase 1 docs MVP web page at /doc/$fileId inside the main web app shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { useCreateBlockNote } from '@blocknote/react'
import { withCollaboration } from '@blocknote/core/yjs'
import { BlockNoteView } from '@blocknote/mantine'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Activity, ChevronDown, Download, History, ListTree, Loader2, Save } from 'lucide-react'
import type { DocAuditEventRecord, DocConfirmationRecord, DocVersionRecord, DriveFileRecord, DrivePermissionRole } from '@shared/types'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/mantine/style.css'
import '@blocknote/core/style.css'
import { api } from '../../lib/api'
import { getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { actorLabel, docAuditLabel, formatBytes, formatDateTime, shortActorId } from '../../lib/editor-labels'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { EditorSidePanel } from '../editor/editor-side-panel'
import { EditorTopbar, type EditorPresence } from '../editor/editor-topbar'
import { DrivePermissionDialog } from '../drive/drive-share-permission-dialogs'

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

function CollabEditor({
  ydoc,
  provider,
  userName,
  editable,
  onDocStats,
}: {
  ydoc: Y.Doc
  provider: HocuspocusProvider
  userName: string
  editable: boolean
  onDocStats?: (stats: DocStats) => void
}) {
  const editor = useCreateBlockNote(withCollaboration({
    collaboration: {
      provider: provider.awareness ? { awareness: provider.awareness } : undefined,
      fragment: ydoc.getXmlFragment('prosemirror'),
      user: { name: userName, color: '#2563eb' },
    },
  }), [provider])
  const statsCallbackRef = useRef(onDocStats)
  statsCallbackRef.current = onDocStats

  useEffect(() => {
    const editorAny = editor as unknown as { onChange?: (cb: () => void) => (() => void) | void }
    const publish = () => {
      const blocks = (editor.document ?? []) as unknown[]
      const outline: DocOutlineItem[] = []
      for (const raw of blocks) {
        const block = raw as { id?: string; type?: string; props?: { level?: number }; content?: unknown }
        if (block.type !== 'heading') continue
        const text = inlineText(block.content).trim()
        if (!text) continue
        outline.push({ id: String(block.id ?? outline.length), level: Number(block.props?.level ?? 1), text })
      }
      const plain = blocks.map((block) => blockPlainText(block)).join('\n')
      const words = (plain.match(/[\u4e00-\u9fff]/g)?.length ?? 0) + (plain.match(/[A-Za-z0-9_]+/g)?.length ?? 0)
      statsCallbackRef.current?.({ outline, words })
    }
    publish()
    const unsubscribe = editorAny.onChange?.(publish)
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [editor])

  return (
    <div className="h-full min-h-[420px] overflow-auto rounded-xl border border-zinc-800 bg-white px-2 py-5 text-zinc-900 shadow-sm">
      <BlockNoteView editor={editor} editable={editable} />
    </div>
  )
}

type DocStats = { outline: DocOutlineItem[]; words: number }
type DocOutlineItem = { id: string; level: number; text: string }

const inlineText = (node: unknown): string => {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(inlineText).join('')
  if (typeof node === 'object') {
    const value = node as { text?: unknown; content?: unknown; children?: unknown }
    if (typeof value.text === 'string') return value.text
    if (Array.isArray(value.content)) return value.content.map(inlineText).join('')
  }
  return ''
}

const blockPlainText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return ''
  const block = node as { content?: unknown; children?: unknown }
  const own = inlineText(block.content)
  const nested = Array.isArray(block.children) ? block.children.map(blockPlainText).join('\n') : ''
  return nested ? `${own}\n${nested}` : own
}

type Panel = 'versions' | 'audit' | 'outline' | null
type Notice = { text: string; tone: 'info' | 'error' }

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
  const [notice, setNotice] = useState<Notice | null>(null)
  const [status, setStatus] = useState<'idle' | 'connecting' | 'synced' | 'error'>('idle')
  const [session, setSession] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null)
  const [presence, setPresence] = useState<EditorPresence[]>([])
  const [panel, setPanel] = useState<Panel>(null)
  const [docStats, setDocStats] = useState<DocStats>({ outline: [], words: 0 })
  const [versionPreview, setVersionPreview] = useState<{ version: number; content: string } | null>(null)
  const [previewLoading, setPreviewLoading] = useState<number | null>(null)
  const [versions, setVersions] = useState<DocVersionRecord[]>([])
  const [auditEvents, setAuditEvents] = useState<DocAuditEventRecord[]>([])
  const [pendingConfirmations, setPendingConfirmations] = useState<DocConfirmationRecord[]>([])
  const [busy, setBusy] = useState(false)
  const [permissionOpen, setPermissionOpen] = useState(false)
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

  useEffect(() => {
    const awareness = session?.provider.awareness
    if (!awareness) {
      setPresence([])
      return
    }
    const update = () => {
      const seen = new Set<string>()
      const next: EditorPresence[] = []
      for (const state of awareness.getStates().values() as Iterable<Record<string, unknown>>) {
        const user = state?.user as { name?: string; color?: string } | undefined
        const name = user?.name?.trim()
        if (!name || seen.has(name)) continue
        seen.add(name)
        next.push({ name, color: user?.color })
      }
      setPresence(next)
    }
    awareness.on('change', update)
    update()
    return () => {
      awareness.off('change', update)
    }
  }, [session])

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
      setNotice({ text: err instanceof Error ? err.message : '加载版本历史失败', tone: 'error' })
    }
  }, [fileId, workspaceId])

  const toggleVersions = () => {
    const next = panel === 'versions' ? null : 'versions'
    setPanel(next)
    setVersionPreview(null)
    if (next) void loadVersions()
  }

  const toggleOutline = () => {
    setPanel((current) => (current === 'outline' ? null : 'outline'))
  }

  const loadAudit = useCallback(async () => {
    try {
      const res = await api.listDocAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '加载活动记录失败', tone: 'error' })
    }
  }, [fileId, workspaceId])

  const toggleAudit = () => {
    const next = panel === 'audit' ? null : 'audit'
    setPanel(next)
    if (next) void loadAudit()
  }

  const handleRename = async (next: string) => {
    try {
      const res = await api.renameDoc(workspaceId, fileId, next)
      setFile((current) => (current ? res.file : current))
      setNotice(null)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '重命名失败', tone: 'error' })
      throw err
    }
  }

  const handleDecideConfirmation = async (confirmationId: string, decision: 'approve' | 'reject') => {
    try {
      setBusy(true)
      await api.decideDocConfirmation(confirmationId, decision)
      setNotice({
        text: decision === 'approve'
          ? '已批准。文档仍保留，待发起删除的 Agent 再次提交后才会进入回收站。'
          : '已拒绝该删除请求。',
        tone: 'info',
      })
      await loadConfirmations()
      if (panel === 'audit') await loadAudit()
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '处理确认失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async (format: 'md' | 'txt') => {
    try {
      setBusy(true)
      const content = await api.exportDoc(workspaceId, fileId, format)
      const blob = new Blob([content], { type: format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${(file?.name || 'document').replace(/[\\/:*?"<>|]+/g, '_')}.${format}`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice({ text: format === 'md' ? '已导出 Markdown' : '已导出纯文本', tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导出失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveVersion = async () => {
    try {
      setBusy(true)
      const res = await api.saveDocVersion(workspaceId, fileId)
      setNotice({ text: `已保存版本 v${res.version.version}`, tone: 'info' })
      setPanel('versions')
      await loadVersions()
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '保存版本失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const handlePreviewVersion = async (version: number) => {
    setPreviewLoading(version)
    try {
      const content = await api.exportDoc(workspaceId, fileId, 'md', version)
      setVersionPreview({ version, content })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '加载版本预览失败', tone: 'error' })
    } finally {
      setPreviewLoading(null)
    }
  }

  const handleRestoreVersion = async (version: number) => {
    if (!window.confirm(`确认恢复到版本 v${version}？当前在线编辑会断开并重新加载该版本内容。`)) return
    try {
      setBusy(true)
      await api.restoreDocVersion(workspaceId, fileId, version)
      setNotice({ text: `已恢复到版本 v${version}`, tone: 'info' })
      window.location.reload()
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '恢复版本失败', tone: 'error' })
      setBusy(false)
    }
  }

  const statusView = status === 'synced'
    ? { label: canEdit ? `已保存 · 刚刚 · ${docStats.words} 字` : `已同步 · ${docStats.words} 字`, tone: 'ok' as const }
    : status === 'error'
      ? { label: '连接失败', tone: 'error' as const }
      : { label: status === 'connecting' ? '正在连接…' : '等待连接', tone: 'warn' as const }

  const panelButtonClass = (active: boolean) => cn(
    'h-7 rounded-md px-2 text-xs',
    active
      ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-100'
      : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100',
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <EditorTopbar
        kind="doc"
        title={file?.name ?? '协作文档'}
        onBack={() => navigate({ to: '/drive' })}
        onRename={canEdit && file ? handleRename : undefined}
        canEdit={canEdit && Boolean(file)}
        role={role}
        status={statusView}
        presence={presence}
        onShare={file ? () => setPermissionOpen(true) : undefined}
        actions={(
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || !file}
                  className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  导出
                  <ChevronDown className="ml-1 h-3 w-3 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuItem onClick={() => void handleExport('md')}>Markdown (.md)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void handleExport('txt')}>纯文本 (.txt)</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleOutline}
              className={panelButtonClass(panel === 'outline')}
              title="大纲"
            >
              <ListTree className="mr-1 h-3.5 w-3.5" />
              大纲
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleVersions}
              className={panelButtonClass(panel === 'versions')}
              title="版本历史"
            >
              <History className="mr-1 h-3.5 w-3.5" />
              版本
            </Button>
            {canEdit ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleAudit}
                className={panelButtonClass(panel === 'audit')}
                title="活动与审计"
              >
                <Activity className="mr-1 h-3.5 w-3.5" />
                活动
              </Button>
            ) : null}
          </>
        )}
      />

      {notice ? (
        <div
          className={cn(
            'flex shrink-0 items-center border-b px-4 py-1.5 text-[11px]',
            notice.tone === 'error'
              ? 'border-red-900/50 bg-red-950/20 text-red-200'
              : 'border-zinc-800 bg-zinc-950 text-zinc-400',
          )}
          data-testid="doc-message"
        >
          {notice.text}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-hidden p-3">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />加载中…
            </div>
          ) : error ? (
            <div className="mx-auto mt-10 max-w-lg rounded-xl border border-red-900/60 bg-red-950/20 px-5 py-6 text-sm text-red-300" data-testid="doc-error">
              {error}
            </div>
          ) : session && file ? (
            <div className="flex h-full min-h-0 flex-col gap-2">
              {!canEdit ? (
                <div className="shrink-0 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-[11px] text-zinc-400">
                  只读模式 · 你可以查看内容，但不能编辑。
                </div>
              ) : null}
              {canEdit && pendingConfirmations.length > 0 ? (
                <div className="shrink-0 space-y-2" data-testid="doc-confirmations">
                  {pendingConfirmations.map((confirmation) => (
                    <div key={confirmation.id} className="rounded-lg border border-amber-900/60 bg-amber-950/25 px-3 py-2 text-xs text-amber-100">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-amber-200/10 px-1.5 py-0.5 text-[10px] text-amber-200">待批准</span>
                        <span className="flex-1">
                          Agent {shortActorId(confirmation.requestedByAgentId ?? confirmation.requestedById)} 请求删除此文档
                        </span>
                        <button
                          type="button"
                          data-testid="doc-confirm-approve"
                          disabled={busy}
                          className="rounded-md bg-amber-200 px-2 py-0.5 text-amber-950 disabled:opacity-50"
                          onClick={() => void handleDecideConfirmation(confirmation.id, 'approve')}
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          data-testid="doc-confirm-reject"
                          disabled={busy}
                          className="rounded-md border border-amber-800 px-2 py-0.5 text-amber-100 disabled:opacity-50"
                          onClick={() => void handleDecideConfirmation(confirmation.id, 'reject')}
                        >
                          拒绝
                        </button>
                      </div>
                      <p className="mt-1.5 text-[11px] leading-4 text-amber-200/60">
                        批准后文档仍保留，需该 Agent 再次提交才会进入回收站。{formatDateTime(confirmation.expiresAt)} 前有效。
                      </p>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="min-h-0 flex-1">
                <CollabEditor ydoc={session.ydoc} provider={session.provider} userName={userName} editable={canEdit} onDocStats={setDocStats} />
              </div>
            </div>
          ) : null}
        </div>

        {panel === 'outline' ? (
          <EditorSidePanel title="大纲" onClose={() => setPanel(null)} testId="doc-outline-panel">
            <p className="mb-3 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-[11px] text-zinc-500">
              全文约 <span className="text-zinc-200">{docStats.words}</span> 字
            </p>
            {docStats.outline.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-zinc-600">还没有标题。插入标题后会自动出现在大纲里。</p>
            ) : (
              <div className="space-y-1">
                {docStats.outline.map((item) => (
                  <div
                    key={item.id}
                    className="truncate rounded-md px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
                    style={{ paddingLeft: `${8 + Math.max(0, Math.min(item.level, 6) - 1) * 12}px` }}
                    title={item.text}
                  >
                    {item.text}
                  </div>
                ))}
              </div>
            )}
          </EditorSidePanel>
        ) : null}

        {panel === 'versions' ? (
          <EditorSidePanel title={versionPreview ? `版本 v${versionPreview.version} 预览` : '版本历史'} onClose={() => { setPanel(null); setVersionPreview(null) }} testId="doc-versions-panel">
            {versionPreview ? (
              <>
                <button
                  type="button"
                  className="mb-2 text-[11px] text-zinc-400 underline-offset-2 hover:text-zinc-100 hover:underline"
                  onClick={() => setVersionPreview(null)}
                >
                  ← 返回版本列表
                </button>
                <div className="mb-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                  <p className="text-[11px] text-zinc-500">版本 v{versionPreview.version} 的内容预览</p>
                </div>
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-zinc-800 bg-white px-3 py-2 font-sans text-xs leading-5 text-zinc-900">
                  {versionPreview.content || '（该版本暂无文本内容）'}
                </pre>
                {canEdit ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleRestoreVersion(versionPreview.version)}
                    className="mt-3 h-7 w-full rounded-md bg-zinc-100 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                  >
                    恢复到此版本
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                {canEdit ? (
                  <Button
                    size="sm"
                    disabled={busy || status !== 'synced'}
                    onClick={() => void handleSaveVersion()}
                    className="mb-3 h-7 w-full rounded-md bg-zinc-100 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                  >
                    <Save className="mr-1.5 h-3.5 w-3.5" />保存当前版本
                  </Button>
                ) : null}
                {versions.length === 0 ? (
                  <p className="py-6 text-center text-[11px] text-zinc-600">暂无版本快照。编辑保存或手动保存版本后出现。</p>
                ) : (
                  <div className="space-y-2">
                    {versions.map((version) => (
                      <div key={version.version} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-200">版本 v{version.version}</span>
                          <div className="flex items-center gap-1.5">
                            <button
                              className="rounded border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                              disabled={previewLoading === version.version}
                              onClick={() => void handlePreviewVersion(version.version)}
                            >
                              {previewLoading === version.version ? '加载中…' : '预览'}
                            </button>
                            {canEdit ? (
                              <button
                                className="rounded border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                                disabled={busy}
                                onClick={() => void handleRestoreVersion(version.version)}
                              >
                                恢复
                              </button>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500">
                          {formatDateTime(version.createdAt)} · {formatBytes(version.sizeBytes)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </EditorSidePanel>
        ) : null}

        {panel === 'audit' ? (
          <EditorSidePanel title="活动与审计" onClose={() => setPanel(null)} testId="doc-audit-panel">
            {auditEvents.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-zinc-600">暂无活动记录。</p>
            ) : (
              <div className="space-y-2">
                {auditEvents.map((event) => (
                  <div key={event.id} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                    <p className="text-xs font-medium text-zinc-200">{docAuditLabel(event.action)}</p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      {actorLabel(event.actorType, event.actorId)} · {formatDateTime(event.createdAt)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </EditorSidePanel>
        ) : null}
      </div>

      {permissionOpen && file ? (
        <DrivePermissionDialog
          file={file}
          scope={workspaceId ? { kind: 'team', workspaceId } : { kind: 'personal' }}
          onClose={() => setPermissionOpen(false)}
        />
      ) : null}
    </div>
  )
}
