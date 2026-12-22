// [INPUT]: fileId (+ optional workspaceId via route search or the current collaboration workspace).
// [OUTPUT]: Univer OSS sheet page: save, csv/xlsx import and export, versions, audit, agent confirmation.
// [POS]: Sheet MVP web page at /sheet/$fileId. Commercial Univer plugins are not loaded.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Download, History, Loader2, Save, Upload } from 'lucide-react'
import type { BaseSheetSnapshotRecord, DriveFileRecord, DrivePermissionRole, SheetAuditEventRecord, SheetConfirmationAction, SheetConfirmationRecord, SheetVersionMeta } from '@shared/types'
import { api } from '../../lib/api'
import { getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { Button } from '../ui/button'

const canEditRole = (role: DrivePermissionRole | undefined) => role === 'owner' || role === 'manage' || role === 'edit'

const actionLabel = (action: SheetConfirmationAction) => {
  if (action === 'delete_sheet') return '删除'
  if (action === 'import_sheet') return '导入覆盖'
  if (action === 'restore_sheet') return '恢复版本'
  return '覆盖保存'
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
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [versions, setVersions] = useState<SheetVersionMeta[]>([])
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditEvents, setAuditEvents] = useState<SheetAuditEventRecord[]>([])
  const [confirmations, setConfirmations] = useState<SheetConfirmationRecord[]>([])

  const canEdit = canEditRole(role)

  const loadMeta = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const detail = await api.getSheet(workspaceId, fileId)
      setFile(detail.file)
      setRole(detail.role)
      setSnapshot(detail.snapshot)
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

  useEffect(() => {
    if (loading || !file || !containerRef.current) return
    let disposed = false
    let univer: { dispose?: () => void } | null = null
    setReady(false)
    const { univer: instance, univerAPI } = createUniver({
      locale: LocaleType.EN_US,
      locales: { [LocaleType.EN_US]: mergeLocales(UniverPresetSheetsCoreEnUS) },
      presets: [UniverSheetsCorePreset({ container: containerRef.current, header: true, toolbar: canEdit, footer: false })],
    })
    univer = instance
    const workbook = univerAPI.createWorkbook((snapshot?.snapshotJson ?? {}) as never)
    workbookRef.current = workbook as unknown as { save: () => Record<string, unknown> }
    if (!disposed) setReady(true)
    return () => {
      disposed = true
      workbookRef.current = null
      try { univer?.dispose?.() } catch { /* ignore */ }
    }
  }, [bootKey, canEdit, file?.id, loading])

  const reloadFromSnapshot = (next: BaseSheetSnapshotRecord) => {
    setSnapshot(next)
    setFile((current) => current ? { ...current, version: next.version, updatedAt: next.updatedAt } : current)
    setBootKey((key) => key + 1)
  }

  const save = async () => {
    if (!canEdit || !workbookRef.current) return
    setBusy(true)
    setMessage('')
    try {
      const saved = await api.saveSheetSnapshot(workspaceId, fileId, {
        snapshot: workbookRef.current.save(),
        expectedVersion: snapshot?.version,
      })
      setSnapshot(saved.snapshot)
      setFile((current) => current ? { ...current, version: saved.snapshot.version, updatedAt: saved.snapshot.updatedAt } : current)
      setMessage(`已保存，版本 ${saved.snapshot.version}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const onImport = async (list: FileList | null) => {
    const picked = list?.[0]
    if (!picked || !canEdit) return
    const format = picked.name.toLowerCase().endsWith('.csv') ? 'csv' : 'xlsx'
    setBusy(true)
    setMessage('')
    try {
      const contentBase64 = await fileToBase64(picked)
      const imported = await api.importSheet(workspaceId, fileId, {
        format,
        contentBase64,
        expectedVersion: snapshot?.version,
      })
      reloadFromSnapshot(imported.snapshot)
      setMessage(`已导入，版本 ${imported.snapshot.version}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy(false)
    }
  }

  const download = async (format: 'csv' | 'xlsx') => {
    setBusy(true)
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
      setError(err instanceof Error ? err.message : '导出失败')
    } finally {
      setBusy(false)
    }
  }

  const openVersions = async () => {
    setVersionsOpen(true)
    try {
      const res = await api.listSheetVersions(workspaceId, fileId)
      setVersions(res.versions)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取版本失败')
    }
  }

  const restore = async (version: number) => {
    if (!canEdit) return
    setBusy(true)
    try {
      const restored = await api.restoreSheetVersion(workspaceId, fileId, version)
      reloadFromSnapshot(restored.snapshot)
      setMessage(`已恢复版本 ${version}，当前版本 ${restored.snapshot.version}`)
      setVersionsOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally {
      setBusy(false)
    }
  }

  const openAudit = async () => {
    setAuditOpen(true)
    try {
      const res = await api.listSheetAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取审计失败')
    }
  }

  const decide = async (confirmationId: string, decision: 'approve' | 'reject') => {
    setBusy(true)
    try {
      await api.decideSheetConfirmation(confirmationId, decision)
      setMessage(decision === 'approve' ? '已批准。表格内容未变，需同一 Agent 再次提交后才会生效。' : '已拒绝该请求。')
      await loadConfirmations()
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理确认失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-zinc-400" onClick={() => navigate({ to: '/drive' })}>
          <ArrowLeft className="mr-1 h-3.5 w-3.5" />云盘
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{file?.name ?? '表格'}</p>
          <p className="text-[11px] text-zinc-500">版本 {snapshot?.version ?? file?.version ?? '—'} · {canEdit ? '可编辑' : '只读'} · {ready ? '编辑器已就绪' : '正在打开'}</p>
        </div>
        <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => void download('csv')}>CSV</Button>
        <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => void download('xlsx')}>
          <Download className="mr-1 h-3.5 w-3.5" />Excel
        </Button>
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void openVersions()}>
          <History className="mr-1 h-3.5 w-3.5" />版本
        </Button>
        {canEdit ? (
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void openAudit()}>审计</Button>
        ) : null}
        {canEdit ? (
          <>
            <input ref={importRef} type="file" accept=".csv,.xlsx,text/csv" className="hidden" onChange={(event) => { void onImport(event.target.files); event.target.value = '' }} />
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => importRef.current?.click()}>
              <Upload className="mr-1 h-3.5 w-3.5" />导入
            </Button>
            <Button size="sm" className="h-7 bg-zinc-100 text-xs text-zinc-950 hover:bg-zinc-200" disabled={busy || !ready} onClick={() => void save()}>
              {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}保存
            </Button>
          </>
        ) : null}
      </div>

      {error ? <p className="mx-4 mt-3 rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2 text-xs text-red-200">{error}</p> : null}
      {message ? <p className="mx-4 mt-3 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300">{message}</p> : null}

      {confirmations.length > 0 ? (
        <div className="mx-4 mt-3 rounded-lg border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-100" data-testid="sheet-confirmations">
          <p className="mb-2 font-medium">有 {confirmations.length} 个 Agent 操作等待确认。批准后不会立刻改表，需同一 Agent 再次提交。</p>
          <div className="space-y-1.5">
            {confirmations.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center gap-2">
                <span>{actionLabel(item.action)}</span>
                <span className="text-[11px] text-amber-200/70">Agent {item.requestedByAgentId ?? ''}</span>
                <button type="button" className="rounded bg-amber-200 px-1.5 py-0.5 text-amber-950" onClick={() => void decide(item.id, 'approve')}>批准</button>
                <button type="button" className="rounded border border-amber-800 px-1.5 py-0.5" onClick={() => void decide(item.id, 'reject')}>拒绝</button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 p-4">
        {loading ? (
          <div className="flex h-full items-center justify-center text-sm text-zinc-500"><Loader2 className="mr-2 h-4 w-4 animate-spin" />正在加载表格</div>
        ) : (
          <div ref={containerRef} className="h-[640px] w-full overflow-hidden rounded-xl border border-zinc-800 bg-white" data-testid="sheet-univer" />
        )}
      </div>

      {versionsOpen ? (
        <aside className="absolute right-4 top-16 z-20 w-72 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs shadow-xl" data-testid="sheet-versions">
          <div className="mb-2 flex items-center justify-between">
            <p className="font-medium">历史版本</p>
            <button type="button" className="text-zinc-500" onClick={() => setVersionsOpen(false)}>关闭</button>
          </div>
          <div className="max-h-80 space-y-2 overflow-auto">
            {versions.map((item) => (
              <div key={item.version} className="flex items-center justify-between gap-2">
                <span>v{item.version} · {item.byteSize} B</span>
                {canEdit ? <button type="button" className="text-zinc-200 underline" onClick={() => void restore(item.version)}>恢复</button> : null}
              </div>
            ))}
            {versions.length === 0 ? <p className="text-zinc-500">还没有历史版本</p> : null}
          </div>
        </aside>
      ) : null}

      {auditOpen ? (
        <aside className="absolute right-4 top-16 z-20 w-80 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs shadow-xl" data-testid="sheet-audit-panel">
          <div className="mb-2 flex items-center justify-between">
            <p className="font-medium">审计</p>
            <button type="button" className="text-zinc-500" onClick={() => setAuditOpen(false)}>关闭</button>
          </div>
          <div className="max-h-80 space-y-1.5 overflow-auto">
            {auditEvents.map((event) => (
              <p key={event.id} className="text-zinc-300">{event.action} · {event.actorType}</p>
            ))}
          </div>
        </aside>
      ) : null}
    </div>
  )
}
