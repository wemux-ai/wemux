// [INPUT]: Drive file id of a base, plus optional workspaceId from the route search.
// [OUTPUT]: Grid page: fields, filter/sort, records, CSV import/export, audit, and agent confirmation.
// [POS]: Base MVP web page at /base/$fileId. Approve does not mutate; the same Agent must resubmit.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Download, Loader2, Upload } from 'lucide-react'
import type {
  BaseAuditEventRecord,
  BaseConfirmationAction,
  BaseConfirmationRecord,
  BaseFieldRecord,
  BaseFieldType,
  BaseFilterOperator,
  BaseRecordRecord,
  BaseViewRecord,
  DriveFileRecord,
  DrivePermissionRole,
} from '@shared/types'
import { BASE_FIELD_TYPES } from '@shared/types'
import { api } from '../../lib/api'
import { getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { Button } from '../ui/button'

const canEditRole = (role: DrivePermissionRole | undefined) => role === 'owner' || role === 'manage' || role === 'edit'

const FIELD_LABELS: Record<BaseFieldType, string> = {
  text: '文本',
  number: '数字',
  select: '单选',
  multi_select: '多选',
  date: '日期',
  user: '成员',
  duration: '时长',
  checkbox: '勾选',
  url: '链接',
}

const OPERATORS: Array<{ value: BaseFilterOperator; label: string }> = [
  { value: 'eq', label: '等于' },
  { value: 'neq', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'gt', label: '大于' },
  { value: 'lt', label: '小于' },
  { value: 'is_empty', label: '为空' },
  { value: 'is_not_empty', label: '非空' },
]

const actionLabel = (action: BaseConfirmationAction) => {
  if (action === 'delete_record') return '删除记录'
  if (action === 'replace_record') return '覆盖记录'
  return '删除多维表格'
}

const displayValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.join('、')
  return String(value)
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

export function BasePage({ fileId }: { fileId: string }) {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { workspaceId?: string }
  const workspaceId = useMemo(() => {
    const fromSearch = typeof search?.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined
    return fromSearch ?? getStoredCollaborationWorkspaceId() ?? null
  }, [search?.workspaceId])
  const importRef = useRef<HTMLInputElement | null>(null)
  const [file, setFile] = useState<DriveFileRecord | null>(null)
  const [role, setRole] = useState<DrivePermissionRole | undefined>(undefined)
  const [fields, setFields] = useState<BaseFieldRecord[]>([])
  const [views, setViews] = useState<BaseViewRecord[]>([])
  const [records, setRecords] = useState<BaseRecordRecord[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [filterField, setFilterField] = useState('')
  const [filterOp, setFilterOp] = useState<BaseFilterOperator>('eq')
  const [filterValue, setFilterValue] = useState('')
  const [sortField, setSortField] = useState('')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [viewId, setViewId] = useState('')
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [fieldKey, setFieldKey] = useState('')
  const [fieldName, setFieldName] = useState('')
  const [fieldType, setFieldType] = useState<BaseFieldType>('text')
  const [confirmations, setConfirmations] = useState<BaseConfirmationRecord[]>([])
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditEvents, setAuditEvents] = useState<BaseAuditEventRecord[]>([])

  const canEdit = canEditRole(role)

  const loadConfirmations = useCallback(async () => {
    if (!canEdit) {
      setConfirmations([])
      return
    }
    try {
      const res = await api.listBaseConfirmations(workspaceId, fileId)
      setConfirmations(res.confirmations)
    } catch {
      setConfirmations([])
    }
  }, [canEdit, fileId, workspaceId])

  const loadRecords = useCallback(async (nextPage: number) => {
    const field = fields.find((item) => item.key === filterField)
    const filter = filterField
      ? {
          conjunction: 'and' as const,
          conditions: [{
            fieldKey: filterField,
            operator: filterOp,
            value: filterOp === 'is_empty' || filterOp === 'is_not_empty'
              ? undefined
              : field && (field.type === 'number' || field.type === 'duration')
                ? Number(filterValue)
                : field?.type === 'checkbox'
                  ? filterValue === 'true'
                  : filterValue,
          }],
        }
      : undefined
    const sort = sortField ? [{ fieldKey: sortField, direction: sortDir }] : undefined
    const result = await api.queryBaseRecords(workspaceId, fileId, {
      page: nextPage,
      pageSize: 50,
      ...(viewId ? { viewId } : {}),
      ...(filter ? { filter } : {}),
      ...(sort ? { sort } : {}),
    })
    setRecords(result.records)
    setTotal(result.total)
    setPage(result.page)
  }, [fields, fileId, filterField, filterOp, filterValue, sortDir, sortField, viewId, workspaceId])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const detail = await api.getBase(workspaceId, fileId)
      setFile(detail.file)
      setRole(detail.role)
      setFields(detail.fields)
      setViews(detail.views)
      const result = await api.queryBaseRecords(workspaceId, fileId, { page: 1, pageSize: 50 })
      setRecords(result.records)
      setTotal(result.total)
      setPage(result.page)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载多维表格失败')
    } finally {
      setLoading(false)
    }
  }, [fileId, workspaceId])

  useEffect(() => { void load() }, [load])
  useEffect(() => { void loadConfirmations() }, [loadConfirmations])

  const applyQuery = async () => {
    setBusy(true)
    setError('')
    try {
      await loadRecords(1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '筛选失败')
    } finally {
      setBusy(false)
    }
  }

  const addRecord = async () => {
    const values: Record<string, unknown> = {}
    for (const field of fields) {
      const raw = (draft[field.key] ?? '').trim()
      if (!raw) continue
      if (field.type === 'number' || field.type === 'duration') values[field.key] = Number(raw)
      else if (field.type === 'checkbox') values[field.key] = raw === 'true' || raw === '1'
      else if (field.type === 'multi_select') values[field.key] = raw.split('|').map((item) => item.trim()).filter(Boolean)
      else values[field.key] = raw
    }
    setBusy(true)
    setError('')
    try {
      await api.createBaseRecord(workspaceId, fileId, values)
      setDraft({})
      setMessage('已新增记录')
      await loadRecords(1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增记录失败')
    } finally {
      setBusy(false)
    }
  }

  const removeRecord = async (recordId: string) => {
    setBusy(true)
    setError('')
    try {
      await api.deleteBaseRecord(workspaceId, fileId, recordId)
      setMessage('已删除记录')
      await loadRecords(page)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除记录失败')
    } finally {
      setBusy(false)
    }
  }

  const addField = async () => {
    setBusy(true)
    setError('')
    try {
      await api.addBaseField(workspaceId, fileId, { key: fieldKey.trim(), name: fieldName.trim(), type: fieldType })
      setFieldKey('')
      setFieldName('')
      setMessage('已添加字段')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加字段失败')
    } finally {
      setBusy(false)
    }
  }

  const onImport = async (list: FileList | null) => {
    const csv = list?.[0]
    if (!csv) return
    setBusy(true)
    setError('')
    try {
      const contentBase64 = await fileToBase64(csv)
      const imported = await api.importBaseCsv(workspaceId, fileId, contentBase64)
      setMessage(`已追加 ${imported.created} 条记录`)
      await loadRecords(1)
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败')
    } finally {
      setBusy(false)
      if (importRef.current) importRef.current.value = ''
    }
  }

  const onExport = async () => {
    setBusy(true)
    setError('')
    try {
      const exported = await api.exportBaseCsv(workspaceId, fileId)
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

  const decide = async (confirmationId: string, decision: 'approve' | 'reject') => {
    setBusy(true)
    setError('')
    try {
      await api.decideBaseConfirmation(confirmationId, decision)
      setMessage(decision === 'approve' ? '已批准。记录尚未改变，待同一 Agent 再次提交后才会生效。' : '已拒绝该请求。')
      await loadConfirmations()
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理确认失败')
    } finally {
      setBusy(false)
    }
  }

  const toggleAudit = async () => {
    const next = !auditOpen
    setAuditOpen(next)
    if (!next) return
    try {
      const res = await api.listBaseAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取审计失败')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-900 px-4 py-2">
        <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-zinc-400" onClick={() => navigate({ to: '/drive' })}>
          <ArrowLeft className="mr-1 h-3.5 w-3.5" />云盘
        </Button>
        <h1 className="truncate text-sm font-medium">{file?.name ?? '多维表格'}</h1>
        <span className="text-[11px] text-zinc-500">{total} 条</span>
        <div className="ml-auto flex items-center gap-2">
          <input ref={importRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => void onImport(event.target.files)} />
          {canEdit ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => importRef.current?.click()}>
              <Upload className="mr-1 h-3.5 w-3.5" />导入 CSV
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void onExport()} data-testid="base-export">
            <Download className="mr-1 h-3.5 w-3.5" />导出 CSV
          </Button>
          {canEdit ? (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => void toggleAudit()}>审计</Button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />加载中…
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {error ? <p className="mb-2 text-xs text-red-300">{error}</p> : null}
          {message ? <p className="mb-2 text-xs text-emerald-300">{message}</p> : null}
          <p className="mb-3 text-[11px] text-zinc-500">导入只追加记录，不会覆盖已有行。批准 Agent 的删除或覆盖后，内容不会立刻变化。</p>

          {confirmations.length > 0 ? (
            <div className="mb-3 rounded-lg border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-xs text-amber-100" data-testid="base-confirmations">
              {confirmations.map((item) => (
                <div key={item.id} className="flex flex-wrap items-center gap-2 py-1">
                  <span>{actionLabel(item.action)} · Agent {item.requestedByAgentId ?? ''}</span>
                  <button type="button" className="rounded bg-amber-200 px-1.5 py-0.5 text-amber-950" onClick={() => void decide(item.id, 'approve')}>批准</button>
                  <button type="button" className="rounded border border-amber-800 px-1.5 py-0.5" onClick={() => void decide(item.id, 'reject')}>拒绝</button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={viewId} onChange={(event) => setViewId(event.target.value)}>
              <option value="">全部记录</option>
              {views.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
            </select>
            <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={filterField} onChange={(event) => setFilterField(event.target.value)}>
              <option value="">不筛选</option>
              {fields.map((field) => <option key={field.key} value={field.key}>{field.name}</option>)}
            </select>
            <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={filterOp} onChange={(event) => setFilterOp(event.target.value as BaseFilterOperator)}>
              {OPERATORS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            {filterOp !== 'is_empty' && filterOp !== 'is_not_empty' ? (
              <input className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" placeholder="筛选值" value={filterValue} onChange={(event) => setFilterValue(event.target.value)} />
            ) : null}
            <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={sortField} onChange={(event) => setSortField(event.target.value)}>
              <option value="">不排序</option>
              {fields.map((field) => <option key={field.key} value={field.key}>{field.name}</option>)}
            </select>
            <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={sortDir} onChange={(event) => setSortDir(event.target.value as 'asc' | 'desc')}>
              <option value="asc">升序</option>
              <option value="desc">降序</option>
            </select>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void applyQuery()}>应用</Button>
          </div>

          {canEdit ? (
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
              <input className="h-7 w-28 rounded border border-zinc-800 bg-zinc-950 px-2" placeholder="字段 key" value={fieldKey} onChange={(event) => setFieldKey(event.target.value)} />
              <input className="h-7 w-28 rounded border border-zinc-800 bg-zinc-950 px-2" placeholder="字段名" value={fieldName} onChange={(event) => setFieldName(event.target.value)} />
              <select className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2" value={fieldType} onChange={(event) => setFieldType(event.target.value as BaseFieldType)}>
                {BASE_FIELD_TYPES.map((type) => <option key={type} value={type}>{FIELD_LABELS[type]}</option>)}
              </select>
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy || !fieldKey.trim() || !fieldName.trim()} onClick={() => void addField()}>添加字段</Button>
            </div>
          ) : null}

          <div className="overflow-auto rounded-lg border border-zinc-800" data-testid="base-grid">
            <table className="min-w-full border-collapse text-xs">
              <thead className="bg-zinc-950 text-zinc-400">
                <tr>
                  {fields.map((field) => <th key={field.key} className="border-b border-zinc-800 px-2 py-1.5 text-left font-medium">{field.name}</th>)}
                  {canEdit ? <th className="border-b border-zinc-800 px-2 py-1.5" /> : null}
                </tr>
              </thead>
              <tbody>
                {canEdit ? (
                  <tr>
                    {fields.map((field) => (
                      <td key={field.key} className="border-b border-zinc-900 px-2 py-1">
                        <input
                          className="h-7 w-full min-w-24 rounded border border-zinc-800 bg-zinc-950 px-1.5"
                          placeholder={field.name}
                          value={draft[field.key] ?? ''}
                          onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                        />
                      </td>
                    ))}
                    <td className="border-b border-zinc-900 px-2 py-1">
                      <button type="button" className="text-zinc-200" disabled={busy} onClick={() => void addRecord()}>新增</button>
                    </td>
                  </tr>
                ) : null}
                {records.map((record) => (
                  <tr key={record.id}>
                    {fields.map((field) => (
                      <td key={field.key} className="border-b border-zinc-900 px-2 py-1.5 text-zinc-200">{displayValue(record.values[field.key])}</td>
                    ))}
                    {canEdit ? (
                      <td className="border-b border-zinc-900 px-2 py-1.5">
                        <button type="button" className="text-zinc-500 hover:text-red-300" disabled={busy} onClick={() => void removeRecord(record.id)}>删除</button>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {records.length === 0 ? (
                  <tr>
                    <td className="px-2 py-6 text-center text-zinc-500" colSpan={Math.max(fields.length, 1)}>还没有记录。</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {total > 50 ? (
            <div className="mt-2 flex items-center gap-2 text-xs text-zinc-400">
              <button type="button" disabled={busy || page <= 1} onClick={() => void loadRecords(page - 1).catch((err) => setError(err instanceof Error ? err.message : '翻页失败'))}>上一页</button>
              <span>第 {page} 页</span>
              <button type="button" disabled={busy || page * 50 >= total} onClick={() => void loadRecords(page + 1).catch((err) => setError(err instanceof Error ? err.message : '翻页失败'))}>下一页</button>
            </div>
          ) : null}

          {auditOpen ? (
            <div className="mt-3 rounded-lg border border-zinc-800 px-3 py-2 text-xs" data-testid="base-audit-panel">
              {auditEvents.length === 0 ? <p className="text-zinc-500">暂无审计。</p> : auditEvents.map((event) => (
                <p key={event.id} className="py-0.5 text-zinc-300">{event.action} · {event.actorType}</p>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}
