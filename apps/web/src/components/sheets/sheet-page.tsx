// [INPUT]: fileId (+ optional workspaceId via route search/current collaboration workspace).
// [OUTPUT]: Full-canvas Univer (zh-CN) sheet page: shared topbar with inline rename, auto-save + dirty state + leave guard, grouped import/export, sheet tabs, version/activity side panel, agent confirmations, share dialog.
// [POS]: Sheet MVP web page at /sheet/$fileId. Commercial Univer plugins are not loaded.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN'
import '@univerjs/preset-sheets-core/lib/index.css'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Activity, ChevronDown, Download, History, Loader2, Save, Upload } from 'lucide-react'
import type { BaseSheetSnapshotRecord, DriveFileRecord, DrivePermissionRole, SheetAuditEventRecord, SheetConfirmationAction, SheetConfirmationRecord, SheetVersionMeta } from '@shared/types'
import { api } from '../../lib/api'
import { getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { actorLabel, formatBytes, formatDateTime, sheetAuditLabel, shortActorId } from '../../lib/editor-labels'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { EditorSidePanel } from '../editor/editor-side-panel'
import { EditorTopbar } from '../editor/editor-topbar'
import { DrivePermissionDialog } from '../drive/drive-share-permission-dialogs'

const canEditRole = (role: DrivePermissionRole | undefined) => role === 'owner' || role === 'manage' || role === 'edit'

const actionLabel = (action: SheetConfirmationAction) => {
  if (action === 'delete_sheet') return '删除表格'
  if (action === 'import_sheet') return '导入覆盖'
  if (action === 'restore_sheet') return '恢复版本'
  return '覆盖保存'
}

// Only real sheet data mutations should mark the document dirty. Univer emits many
// render/formula/doc-editor commands on load, focus and selection that must be ignored.
const isMutatingCommand = (id: string) => {
  if (!/^sheet\.(mutation|command)\./i.test(id)) return false
  return !/(selection|scroll|zoom|hover|focus|blur|activate|active|visible|set-cell-edit|contextmenu|copy|keyboard|shortcut|before|permission)/i.test(id)
}

const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onerror = () => reject(new Error('读取文件失败'))
  reader.onload = () => {
    const result = String(reader.result ?? '')
    const comma = result.indexOf(',')
    resolve(comma >= 0 ? result.slice(comma + 1) : result)
  }
  reader.readAsDataURL(file)
})

type SaveState = 'saved' | 'dirty' | 'saving' | 'error'
type Panel = 'versions' | 'audit' | null
type Notice = { text: string; tone: 'info' | 'error' }

export function SheetPage({ fileId }: { fileId: string }) {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { workspaceId?: string }
  const workspaceId = useMemo(() => {
    const fromSearch = typeof search?.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined
    return fromSearch ?? getStoredCollaborationWorkspaceId() ?? null
  }, [search?.workspaceId])
  const containerRef = useRef<HTMLDivElement | null>(null)
  const workbookRef = useRef<{ save: () => Record<string, unknown> } | null>(null)
  const importRef = useRef<HTMLInputElement | null>(null)
  const [file, setFile] = useState<DriveFileRecord | null>(null)
  const [role, setRole] = useState<DrivePermissionRole | undefined>(undefined)
  const [snapshot, setSnapshot] = useState<BaseSheetSnapshotRecord | null>(null)
  const [bootKey, setBootKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [panel, setPanel] = useState<Panel>(null)
  const [versions, setVersions] = useState<SheetVersionMeta[]>([])
  const [versionPreview, setVersionPreview] = useState<{ version: number; content: string } | null>(null)
  const [previewLoading, setPreviewLoading] = useState<number | null>(null)
  const [auditEvents, setAuditEvents] = useState<SheetAuditEventRecord[]>([])
  const [confirmations, setConfirmations] = useState<SheetConfirmationRecord[]>([])
  const [permissionOpen, setPermissionOpen] = useState(false)

  // Refs used by Univer command listener / auto-save so callbacks never read stale state.
  const canEditRef = useRef(false)
  const workspaceIdRef = useRef<string | null>(null)
  const fileIdRef = useRef(fileId)
  const versionRef = useRef<number | undefined>(undefined)
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const autoTimerRef = useRef<number | null>(null)
  const saveNowRef = useRef<(manual?: boolean) => Promise<void>>(async () => {})

  const canEdit = canEditRole(role)
  canEditRef.current = canEdit
  workspaceIdRef.current = workspaceId
  fileIdRef.current = fileId

  const loadMeta = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const detail = await api.getSheet(workspaceId, fileId)
      setFile(detail.file)
      setRole(detail.role)
      setSnapshot(detail.snapshot)
      versionRef.current = detail.snapshot?.version ?? detail.file.version
      dirtyRef.current = false
      setSaveState('saved')
      setBootKey((key) => key + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载表格失败')
    } finally {
      setLoading(false)
    }
  }, [fileId, workspaceId])

  useEffect(() => { void loadMeta() }, [loadMeta])

  const loadConfirmations = useCallback(async () => {
    if (!canEdit) {
      setConfirmations([])
      return
    }
    try {
      const res = await api.listSheetConfirmations(workspaceId, fileId)
      setConfirmations(res.confirmations)
    } catch {
      setConfirmations([])
    }
  }, [canEdit, fileId, workspaceId])

  useEffect(() => { void loadConfirmations() }, [loadConfirmations])

  const saveNow = useCallback(async (manual = false) => {
    if (!canEditRef.current || !workbookRef.current) return
    if (savingRef.current) return
    savingRef.current = true
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current)
      autoTimerRef.current = null
    }
    dirtyRef.current = false
    setSaveState('saving')
    try {
      const saved = await api.saveSheetSnapshot(workspaceIdRef.current, fileIdRef.current, {
        snapshot: workbookRef.current.save(),
        expectedVersion: versionRef.current,
      })
      versionRef.current = saved.snapshot.version
      setSnapshot(saved.snapshot)
      setFile((current) => current ? { ...current, version: saved.snapshot.version, updatedAt: saved.snapshot.updatedAt } : current)
      setError('')
      if (manual) setNotice({ text: `已保存，版本 ${saved.snapshot.version}`, tone: 'info' })
      if (dirtyRef.current) {
        setSaveState('dirty')
        autoTimerRef.current = window.setTimeout(() => { void saveNowRef.current(false) }, 1200)
      } else {
        setSaveState('saved')
      }
    } catch (err) {
      dirtyRef.current = true
      setSaveState('error')
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      savingRef.current = false
    }
  }, [])

  useEffect(() => {
    saveNowRef.current = saveNow
  }, [saveNow])

  // Warn before tab close / refresh when there are unsaved edits.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  useEffect(() => {
    if (loading || !file || !containerRef.current) return
    let disposed = false
    const footer = canEdit
      ? { sheetBar: true, statisticBar: true, menus: true, zoomSlider: true }
      : { sheetBar: false, statisticBar: false, menus: false, zoomSlider: true }
    const { univer, univerAPI } = createUniver({
      locale: LocaleType.ZH_CN,
      locales: { [LocaleType.ZH_CN]: mergeLocales(UniverPresetSheetsCoreZhCN) },
      presets: [UniverSheetsCorePreset({ container: containerRef.current, header: true, toolbar: canEdit, footer })],
    })
    const workbook = univerAPI.createWorkbook((snapshot?.snapshotJson ?? {}) as never)
    workbookRef.current = workbook as unknown as { save: () => Record<string, unknown> }
    if (!disposed) setReady(true)

    let commandDisposable: { dispose?: () => void } | null = null
    try {
      const apiAny = univerAPI as unknown as {
        Event?: { CommandExecuted?: string }
        addEvent?: (name: string, callback: (event: { id?: string }) => void) => { dispose?: () => void }
      }
      if (apiAny.addEvent) {
        commandDisposable = apiAny.addEvent(apiAny.Event?.CommandExecuted ?? 'CommandExecuted', (event) => {
          const commandId = String(event?.id ?? '')
          if (!canEditRef.current || !isMutatingCommand(commandId)) return
          dirtyRef.current = true
          setSaveState('dirty')
          if (autoTimerRef.current !== null) window.clearTimeout(autoTimerRef.current)
          autoTimerRef.current = window.setTimeout(() => { void saveNowRef.current(false) }, 2000)
        })
      }
    } catch {
      // Auto-save is best-effort; manual save stays available.
    }

    return () => {
      disposed = true
      commandDisposable?.dispose?.()
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }
      // Flush pending edits when leaving via in-app navigation (beforeunload covers tab close).
      if (dirtyRef.current && canEditRef.current && workbookRef.current) {
        try {
          const pendingSnapshot = workbookRef.current.save()
          dirtyRef.current = false
          void api.saveSheetSnapshot(workspaceIdRef.current, fileIdRef.current, {
            snapshot: pendingSnapshot,
            expectedVersion: versionRef.current,
          }).catch(() => {})
        } catch { /* ignore */ }
      }
      workbookRef.current = null
      try { univer?.dispose?.() } catch { /* ignore */ }
    }
  }, [bootKey, canEdit, file?.id, loading])

  const reloadFromSnapshot = (next: BaseSheetSnapshotRecord) => {
    dirtyRef.current = false
    versionRef.current = next.version
    setSaveState('saved')
    setSnapshot(next)
    setFile((current) => current ? { ...current, version: next.version, updatedAt: next.updatedAt } : current)
    setBootKey((key) => key + 1)
  }

  const handleRename = async (next: string) => {
    try {
      const res = await api.renameSheet(workspaceId, fileId, next)
      setFile((current) => (current ? res.file : current))
      setNotice(null)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '重命名失败', tone: 'error' })
      throw err
    }
  }

  const manualSave = async () => {
    setBusy(true)
    setNotice(null)
    await saveNow(true)
    setBusy(false)
  }

  const onImport = async (list: FileList | null) => {
    const picked = list?.[0]
    if (!picked || !canEdit) return
    const format = picked.name.toLowerCase().endsWith('.csv') ? 'csv' : 'xlsx'
    setBusy(true)
    setNotice(null)
    try {
      const contentBase64 = await fileToBase64(picked)
      const imported = await api.importSheet(workspaceId, fileId, {
        format,
        contentBase64,
        expectedVersion: versionRef.current,
      })
      reloadFromSnapshot(imported.snapshot)
      setNotice({ text: `已导入，版本 ${imported.snapshot.version}`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导入失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const download = async (format: 'csv' | 'xlsx') => {
    setBusy(true)
    setNotice(null)
    try {
      const exported = await api.exportSheet(workspaceId, fileId, format)
      const url = URL.createObjectURL(exported.blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = exported.filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导出失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const openPanel = async (next: Exclude<Panel, null>) => {
    setPanel((current) => (current === next ? null : next))
    setVersionPreview(null)
    if (panel === next) return
    try {
      if (next === 'versions') {
        const res = await api.listSheetVersions(workspaceId, fileId)
        setVersions(res.versions)
      } else {
        const res = await api.listSheetAudit(workspaceId, fileId)
        setAuditEvents(res.events)
      }
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '读取侧栏失败', tone: 'error' })
    }
  }

  const previewVersion = async (version: number) => {
    setPreviewLoading(version)
    try {
      const exported = await api.exportSheet(workspaceId, fileId, 'csv', version)
      const content = await exported.blob.text()
      setVersionPreview({ version, content })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '加载版本预览失败', tone: 'error' })
    } finally {
      setPreviewLoading(null)
    }
  }

  const restore = async (version: number) => {
    if (!canEdit) return
    if (!window.confirm(`确认恢复到版本 v${version}？当前表格内容会被该版本替换，历史版本仍会保留。`)) return
    setBusy(true)
    setNotice(null)
    try {
      const restored = await api.restoreSheetVersion(workspaceId, fileId, version)
      reloadFromSnapshot(restored.snapshot)
      setNotice({ text: `已恢复版本 ${version}，当前版本 ${restored.snapshot.version}`, tone: 'info' })
      setVersionPreview(null)
      setPanel(null)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '恢复失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const decide = async (confirmationId: string, decision: 'approve' | 'reject') => {
    setBusy(true)
    setNotice(null)
    try {
      await api.decideSheetConfirmation(confirmationId, decision)
      setNotice({
        text: decision === 'approve' ? '已批准。表格内容尚未改变，等待同一 Agent 再次提交后才会生效。' : '已拒绝该请求。',
        tone: 'info',
      })
      await loadConfirmations()
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '处理确认失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const statusView = !canEdit
    ? { label: '只读', tone: 'muted' as const }
    : saveState === 'saved'
      ? { label: `已保存 · v${snapshot?.version ?? file?.version ?? '—'}`, tone: 'ok' as const }
      : saveState === 'dirty'
        ? { label: '有未保存修改', tone: 'warn' as const }
        : saveState === 'saving'
          ? { label: '正在保存…', tone: 'muted' as const }
          : { label: '保存失败', tone: 'error' as const }

  const panelButtonClass = (active: boolean) => cn(
    'h-7 rounded-md px-2 text-xs',
    active
      ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-100'
      : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100',
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <EditorTopbar
        kind="sheet"
        title={file?.name ?? '表格'}
        onBack={() => navigate({ to: '/drive' })}
        onRename={canEdit && file ? handleRename : undefined}
        canEdit={canEdit && Boolean(file)}
        role={role}
        status={statusView}
        onShare={file ? () => setPermissionOpen(true) : undefined}
        actions={(
          <>
            {canEdit ? (
              <input ref={importRef} type="file" accept=".csv,.xlsx,text/csv" className="hidden" onChange={(event) => { void onImport(event.target.files); event.target.value = '' }} />
            ) : null}
            {canEdit ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => importRef.current?.click()}
                className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <Upload className="mr-1 h-3.5 w-3.5" />导入
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
                  data-testid="sheet-export"
                >
                  <Download className="mr-1 h-3.5 w-3.5" />导出
                  <ChevronDown className="ml-1 h-3 w-3 opacity-60" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onClick={() => void download('xlsx')}>导出 Excel (.xlsx)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void download('csv')}>导出 CSV (.csv)</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {canEdit ? (
              <Button
                size="sm"
                disabled={busy || !ready}
                onClick={() => void manualSave()}
                className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
              >
                {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}保存
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void openPanel('versions')}
              className={panelButtonClass(panel === 'versions')}
              title="版本历史"
            >
              <History className="mr-1 h-3.5 w-3.5" />版本
            </Button>
            {canEdit ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void openPanel('audit')}
                className={panelButtonClass(panel === 'audit')}
                title="活动与审计"
              >
                <Activity className="mr-1 h-3.5 w-3.5" />活动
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
          data-testid="sheet-message"
        >
          {notice.text}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {error ? (
            <div className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/20 px-3 py-2 text-xs text-red-200">
              <span>{error}</span>
              <button type="button" className="text-red-300/70 hover:text-red-100" onClick={() => setError('')}>关闭</button>
            </div>
          ) : null}
          {confirmations.length > 0 ? (
            <div className="mx-4 mt-3 shrink-0 rounded-lg border border-amber-900/60 bg-amber-950/25 px-3 py-2 text-xs text-amber-100" data-testid="sheet-confirmations">
              <p className="mb-1.5 flex items-center gap-2 font-medium">
                <span className="rounded bg-amber-200/10 px-1.5 py-0.5 text-[10px] text-amber-200">待批准</span>
                有 {confirmations.length} 个 Agent 操作等待你确认
              </p>
              <div className="space-y-1.5">
                {confirmations.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-2">
                    <span>{actionLabel(item.action)}</span>
                    <span className="text-[11px] text-amber-200/70">Agent {shortActorId(item.requestedByAgentId ?? item.requestedById)}</span>
                    <button type="button" className="rounded bg-amber-200 px-1.5 py-0.5 text-amber-950" onClick={() => void decide(item.id, 'approve')}>批准</button>
                    <button type="button" className="rounded border border-amber-800 px-1.5 py-0.5 text-amber-100" onClick={() => void decide(item.id, 'reject')}>拒绝</button>
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-amber-200/60">批准后内容不会立刻改变，需同一 Agent 再次提交才会生效。</p>
            </div>
          ) : null}

          <div className="min-h-0 flex-1 p-3">
            {loading ? (
              <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />正在加载表格
              </div>
            ) : (
              <div
                ref={containerRef}
                className="h-full w-full overflow-hidden rounded-xl border border-zinc-800 bg-white"
                data-testid="sheet-univer"
              />
            )}
          </div>
        </div>

        {panel === 'versions' ? (
          <EditorSidePanel
            title={versionPreview ? `版本 v${versionPreview.version} 预览` : '版本历史'}
            onClose={() => { setPanel(null); setVersionPreview(null) }}
            testId="sheet-versions"
          >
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
                  <p className="text-[11px] text-zinc-500">版本 v{versionPreview.version} 的 CSV 预览（首个工作表）</p>
                </div>
                <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-800 bg-white px-3 py-2 font-mono text-[11px] leading-5 text-zinc-900">
                  {versionPreview.content.trim() || '（该版本暂无内容）'}
                </pre>
                {canEdit ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void restore(versionPreview.version)}
                    className="mt-3 h-7 w-full rounded-md bg-zinc-100 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                  >
                    恢复到此版本
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <p className="mb-2 text-[11px] leading-4 text-zinc-500">每次保存或自动保存都会生成新版本，可预览或恢复到任一历史版本。</p>
                <div className="space-y-2">
                  {versions.map((item) => (
                    <div key={item.version} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-200">版本 v{item.version}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="rounded border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                            disabled={previewLoading === item.version}
                            onClick={() => void previewVersion(item.version)}
                          >
                            {previewLoading === item.version ? '加载中…' : '预览'}
                          </button>
                          {canEdit ? (
                            <button
                              type="button"
                              className="rounded border border-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                              disabled={busy}
                              onClick={() => void restore(item.version)}
                            >
                              恢复
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-500">
                        {formatDateTime(item.createdAt)} · {formatBytes(item.byteSize)}
                      </p>
                    </div>
                  ))}
                  {versions.length === 0 ? <p className="py-6 text-center text-[11px] text-zinc-600">还没有历史版本。</p> : null}
                </div>
              </>
            )}
          </EditorSidePanel>
        ) : null}

        {panel === 'audit' ? (
          <EditorSidePanel title="活动与审计" onClose={() => setPanel(null)} testId="sheet-audit-panel">
            {auditEvents.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-zinc-600">暂无活动记录。</p>
            ) : (
              <div className="space-y-2">
                {auditEvents.map((event) => (
                  <div key={event.id} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                    <p className="text-xs font-medium text-zinc-200">{sheetAuditLabel(event.action)}</p>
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
