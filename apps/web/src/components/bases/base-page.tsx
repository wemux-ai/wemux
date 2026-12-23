// [INPUT]: Drive file id of a base, plus optional workspaceId from the route search.
// [OUTPUT]: Productized base grid page: shared editor topbar, inline rename/share, editable cells, auto-keyed fields, collapsed filter/sort panels, CSV import/export, human delete confirm, Chinese activity panel and agent confirmations.
// [POS]: Base MVP web page at /base/$fileId. Approve does not mutate; the same Agent must resubmit.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import {
  Activity,
  ArrowUpDown,
  CalendarDays,
  CheckSquare,
  CircleDot,
  Clock3,
  Download,
  Hash,
  Link2,
  ListChecks,
  Loader2,
  Plus,
  SlidersHorizontal,
  Type as TypeIcon,
  Upload,
  User as UserIcon,
  X,
} from 'lucide-react'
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
import { actorLabel, baseAuditLabel, formatDateTime, shortActorId } from '../../lib/editor-labels'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { EditorSidePanel } from '../editor/editor-side-panel'
import { EditorTopbar } from '../editor/editor-topbar'
import { DrivePermissionDialog } from '../drive/drive-share-permission-dialogs'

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

const FIELD_ICONS: Record<BaseFieldType, ComponentType<{ className?: string }>> = {
  text: TypeIcon,
  number: Hash,
  select: CircleDot,
  multi_select: ListChecks,
  date: CalendarDays,
  user: UserIcon,
  duration: Clock3,
  checkbox: CheckSquare,
  url: Link2,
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

const displayText = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.join(' / ')
  return String(value)
}

const isNumericField = (field: BaseFieldRecord) => field.type === 'number' || field.type === 'duration'

const convertCellValue = (field: BaseFieldRecord, raw: string): unknown => {
  const text = raw.trim()
  if (text === '') {
    if (field.required) throw new Error(`「${field.name}」为必填项`)
    if (field.type === 'text' || field.type === 'url' || field.type === 'user' || field.type === 'select') return ''
    return null
  }
  if (field.type === 'number' || field.type === 'duration') {
    const parsed = Number(text)
    if (!Number.isFinite(parsed)) throw new Error(`「${field.name}」需要填写数字`)
    return parsed
  }
  if (field.type === 'checkbox') {
    return ['true', '1', '是', 'yes', 'on'].includes(text.toLowerCase())
  }
  if (field.type === 'multi_select') {
    return text.split(/[,，|]/).map((item) => item.trim()).filter(Boolean)
  }
  if (field.type === 'date') {
    const parsed = Date.parse(text)
    if (Number.isNaN(parsed)) throw new Error(`「${field.name}」需要填写有效日期`)
    return new Date(parsed).toISOString()
  }
  return text
}

const buildRecordValues = (fields: BaseFieldRecord[], draft: Record<string, string>): Record<string, unknown> => {
  const values: Record<string, unknown> = {}
  for (const field of fields) {
    const raw = draft[field.key] ?? ''
    if (raw.trim() === '') {
      if (field.required) throw new Error(`「${field.name}」为必填项`)
      continue
    }
    values[field.key] = convertCellValue(field, raw)
  }
  return values
}

const generatedFieldKey = (name: string, fields: BaseFieldRecord[]): string => {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  let base = slug && /^[a-z]/.test(slug) ? slug : `f_${Math.random().toString(36).slice(2, 8)}`
  base = base.slice(0, 40)
  let key = base
  let suffix = 2
  while (fields.some((field) => field.key === key)) {
    key = `${base}_${suffix}`
    suffix += 1
  }
  return key
}

type FilterDraft = { fieldKey: string; operator: BaseFilterOperator; value: string }
type SortDraft = { fieldKey: string; direction: 'asc' | 'desc' }
type Notice = { text: string; tone: 'info' | 'error' }

type BaseCellProps = {
  field: BaseFieldRecord
  value: unknown
  canEdit: boolean
  onSave: (raw: string) => Promise<void>
}

function BaseCell({ field, value, canEdit, onSave }: BaseCellProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const text = displayText(value)
  const numeric = isNumericField(field)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const start = () => {
    if (!canEdit) return
    setDraft(text)
    setEditing(true)
  }

  const commit = async () => {
    if (!editing) return
    setEditing(false)
    if (draft === text) return
    try {
      await onSave(draft)
    } catch {
      // The parent shows the error; the cell falls back to the persisted value.
    }
  }

  if (!editing) {
    return (
      <td className="border-b border-zinc-900 px-0 py-0 align-middle">
        <button
          type="button"
          disabled={!canEdit}
          onClick={start}
          className={cn(
            'block min-h-9 w-full cursor-text px-3 py-2 text-left text-xs text-zinc-200 outline-none transition-colors hover:bg-zinc-800/40 focus:bg-zinc-800/50 disabled:cursor-default disabled:hover:bg-transparent',
            numeric && 'text-right tabular-nums',
          )}
          title={canEdit ? '点击编辑' : undefined}
        >
          {text || <span className="text-zinc-700">—</span>}
        </button>
      </td>
    )
  }

  return (
    <td className="border-b border-zinc-900 px-0 py-0 align-middle">
      <input
        ref={inputRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void commit()
          } else if (event.key === 'Escape') {
            setDraft(text)
            setEditing(false)
          }
        }}
        className={cn(
          'h-9 w-full border-0 bg-zinc-800/60 px-3 py-2 text-xs text-zinc-100 outline-none ring-1 ring-inset ring-sky-500/60',
          numeric && 'text-right tabular-nums',
        )}
        aria-label={field.name}
      />
    </td>
  )
}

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
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [viewId, setViewId] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [fieldOpen, setFieldOpen] = useState(false)
  const [filterDraft, setFilterDraft] = useState<FilterDraft>({ fieldKey: '', operator: 'eq', value: '' })
  const [appliedFilter, setAppliedFilter] = useState<FilterDraft | null>(null)
  const [sortDraft, setSortDraft] = useState<SortDraft>({ fieldKey: '', direction: 'asc' })
  const [appliedSort, setAppliedSort] = useState<SortDraft | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [newFieldName, setNewFieldName] = useState('')
  const [newFieldType, setNewFieldType] = useState<BaseFieldType>('text')
  const [confirmations, setConfirmations] = useState<BaseConfirmationRecord[]>([])
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditEvents, setAuditEvents] = useState<BaseAuditEventRecord[]>([])
  const [permissionOpen, setPermissionOpen] = useState(false)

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

  const queryConfig = useCallback((nextFilter: FilterDraft | null, nextSort: SortDraft | null, nextViewId: string) => {
    const fieldOf = (key: string) => fields.find((field) => field.key === key)
    const filter = nextFilter?.fieldKey
      ? (() => {
          const field = fieldOf(nextFilter.fieldKey)
          let value: unknown = nextFilter.value
          if (nextFilter.operator !== 'is_empty' && nextFilter.operator !== 'is_not_empty') {
            if (field && (field.type === 'number' || field.type === 'duration')) {
              const parsed = Number(nextFilter.value)
              if (!Number.isFinite(parsed)) throw new Error(`筛选值「${nextFilter.value}」不是有效数字`)
              value = parsed
            } else if (field?.type === 'checkbox') {
              value = nextFilter.value === 'true'
            }
          }
          return {
            conjunction: 'and' as const,
            conditions: [{
              fieldKey: nextFilter.fieldKey,
              operator: nextFilter.operator,
              ...(nextFilter.operator === 'is_empty' || nextFilter.operator === 'is_not_empty' ? {} : { value }),
            }],
          }
        })()
      : undefined
    const sort = nextSort?.fieldKey
      ? [{ fieldKey: nextSort.fieldKey, direction: nextSort.direction }]
      : undefined
    return {
      page: 1,
      pageSize: 50,
      ...(nextViewId ? { viewId: nextViewId } : {}),
      ...(filter ? { filter } : {}),
      ...(sort ? { sort } : {}),
    }
  }, [fields])

  const fetchRecords = useCallback(async (
    nextPage: number,
    nextFilter: FilterDraft | null,
    nextSort: SortDraft | null,
    nextViewId: string,
  ) => {
    const config = queryConfig(nextFilter, nextSort, nextViewId)
    const result = await api.queryBaseRecords(workspaceId, fileId, { ...config, page: nextPage })
    setRecords(result.records)
    setTotal(result.total)
    setPage(result.page)
  }, [fileId, queryConfig, workspaceId])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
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
      setLoadError(err instanceof Error ? err.message : '加载多维表格失败')
    } finally {
      setLoading(false)
    }
  }, [fileId, workspaceId])

  useEffect(() => { void load() }, [load])
  useEffect(() => { void loadConfirmations() }, [loadConfirmations])

  const refreshAudit = useCallback(async () => {
    try {
      const res = await api.listBaseAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '读取活动记录失败', tone: 'error' })
    }
  }, [fileId, workspaceId])

  const runQuery = async (nextFilter: FilterDraft | null, nextSort: SortDraft | null, nextViewId = viewId) => {
    setBusy(true)
    setNotice(null)
    try {
      await fetchRecords(1, nextFilter, nextSort, nextViewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '筛选或排序失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const applyFilter = async () => {
    if (!filterDraft.fieldKey) {
      setNotice({ text: '请先选择筛选字段', tone: 'error' })
      return
    }
    if (filterDraft.operator !== 'is_empty' && filterDraft.operator !== 'is_not_empty' && filterDraft.value.trim() === '') {
      setNotice({ text: '请填写筛选值', tone: 'error' })
      return
    }
    const next = { ...filterDraft }
    setAppliedFilter(next)
    setFilterOpen(false)
    await runQuery(next, appliedSort)
  }

  const clearFilter = async () => {
    setAppliedFilter(null)
    setFilterDraft({ fieldKey: '', operator: 'eq', value: '' })
    setFilterOpen(false)
    await runQuery(null, appliedSort)
  }

  const applySort = async () => {
    if (!sortDraft.fieldKey) {
      setNotice({ text: '请先选择排序字段', tone: 'error' })
      return
    }
    const next = { ...sortDraft }
    setAppliedSort(next)
    setSortOpen(false)
    await runQuery(appliedFilter, next)
  }

  const clearSort = async () => {
    setAppliedSort(null)
    setSortDraft({ fieldKey: '', direction: 'asc' })
    setSortOpen(false)
    await runQuery(appliedFilter, null)
  }

  const changeView = async (nextViewId: string) => {
    setViewId(nextViewId)
    await runQuery(appliedFilter, appliedSort, nextViewId)
  }

  const handleRename = async (next: string) => {
    try {
      const res = await api.renameBase(workspaceId, fileId, next)
      setFile((current) => (current ? res.file : current))
      setNotice(null)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '重命名失败', tone: 'error' })
      throw err
    }
  }

  const addRecord = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const values = buildRecordValues(fields, draft)
      await api.createBaseRecord(workspaceId, fileId, values)
      setDraft({})
      setNotice({ text: '已新增记录', tone: 'info' })
      await fetchRecords(1, appliedFilter, appliedSort, viewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '新增记录失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const saveCell = async (record: BaseRecordRecord, field: BaseFieldRecord, raw: string) => {
    let value: unknown
    try {
      value = convertCellValue(field, raw)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '内容不符合字段类型', tone: 'error' })
      throw err
    }
    setNotice(null)
    try {
      const res = await api.updateBaseRecord(workspaceId, fileId, record.id, { [field.key]: value }, record.version)
      setRecords((current) => current.map((item) => (item.id === record.id ? res.record : item)))
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '保存修改失败', tone: 'error' })
      throw err
    }
  }

  const removeRecord = async (record: BaseRecordRecord) => {
    const primaryKey = fields[0]?.key
    const label = primaryKey ? displayText(record.values[primaryKey]) : ''
    if (!window.confirm(`确认删除记录${label ? `「${label}」` : ''}？删除后不可恢复。`)) return
    setBusy(true)
    setNotice(null)
    try {
      await api.deleteBaseRecord(workspaceId, fileId, record.id)
      setNotice({ text: '已删除记录', tone: 'info' })
      const nextPage = records.length === 1 && page > 1 ? page - 1 : page
      await fetchRecords(nextPage, appliedFilter, appliedSort, viewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '删除记录失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const addField = async () => {
    const name = newFieldName.trim()
    if (!name) {
      setNotice({ text: '请填写字段名称', tone: 'error' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const key = generatedFieldKey(name, fields)
      const res = await api.addBaseField(workspaceId, fileId, { key, name, type: newFieldType })
      setFields((current) => [...current, res.field])
      setNewFieldName('')
      setNewFieldType('text')
      setFieldOpen(false)
      setNotice({ text: `已添加字段「${name}」`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '添加字段失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const onImport = async (list: FileList | null) => {
    const csv = list?.[0]
    if (!csv) return
    setBusy(true)
    setNotice(null)
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('读取文件失败'))
        reader.onload = () => {
          const result = String(reader.result ?? '')
          const comma = result.indexOf(',')
          resolve(comma >= 0 ? result.slice(comma + 1) : result)
        }
        reader.readAsDataURL(csv)
      })
      const imported = await api.importBaseCsv(workspaceId, fileId, contentBase64)
      setNotice({ text: `已追加 ${imported.created} 条记录`, tone: 'info' })
      await fetchRecords(1, appliedFilter, appliedSort, viewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导入失败', tone: 'error' })
    } finally {
      setBusy(false)
      if (importRef.current) importRef.current.value = ''
    }
  }

  const onExport = async () => {
    setBusy(true)
    setNotice(null)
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
      setNotice({ text: err instanceof Error ? err.message : '导出失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const decide = async (confirmationId: string, decision: 'approve' | 'reject') => {
    setBusy(true)
    setNotice(null)
    try {
      await api.decideBaseConfirmation(confirmationId, decision)
      setNotice({
        text: decision === 'approve'
          ? '已批准。记录尚未改变，等待同一 Agent 再次提交后才会生效。'
          : '已拒绝该请求。',
        tone: 'info',
      })
      await loadConfirmations()
      if (auditOpen) await refreshAudit()
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '处理确认失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const toggleAudit = async () => {
    const next = !auditOpen
    setAuditOpen(next)
    if (next) await refreshAudit()
  }

  const fieldOf = (key: string | undefined) => fields.find((field) => field.key === key)
  const confirmationTarget = (item: BaseConfirmationRecord): string => {
    if (item.action === 'delete_base') return file?.name ?? ''
    if (item.targetType === 'record') {
      const record = records.find((entry) => entry.id === item.targetId)
      const primary = fields[0]
      return record && primary ? displayText(record.values[primary.key]) : ''
    }
    return ''
  }

  const filterField = fieldOf(appliedFilter?.fieldKey)
  const filterChip = appliedFilter && filterField
    ? `${filterField.name} ${OPERATORS.find((item) => item.value === appliedFilter.operator)?.label ?? ''}${appliedFilter.operator === 'is_empty' || appliedFilter.operator === 'is_not_empty' ? '' : ` ${appliedFilter.value}`}`
    : ''
  const sortField = fieldOf(appliedSort?.fieldKey)
  const sortChip = appliedSort && sortField
    ? `${sortField.name} ${appliedSort.direction === 'asc' ? '升序' : '降序'}`
    : ''

  const panelButtonClass = (active: boolean) => cn(
    'h-7 rounded-md px-2 text-xs',
    active
      ? 'bg-zinc-800 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-100'
      : 'border border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100',
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#09090b] text-zinc-100">
      <EditorTopbar
        kind="base"
        title={file?.name ?? '多维表格'}
        onBack={() => navigate({ to: '/drive' })}
        onRename={canEdit && file ? handleRename : undefined}
        canEdit={canEdit && Boolean(file)}
        role={role}
        status={{ label: busy ? '正在保存…' : '已保存', tone: busy ? 'muted' : 'ok' }}
        onShare={file ? () => setPermissionOpen(true) : undefined}
        actions={(
          <>
            {canEdit ? (
              <>
                <input ref={importRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => void onImport(event.target.files)} />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => importRef.current?.click()}
                  className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
                >
                  <Upload className="mr-1 h-3.5 w-3.5" />导入
                </Button>
              </>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void onExport()}
              data-testid="base-export"
              className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Download className="mr-1 h-3.5 w-3.5" />导出
            </Button>
            {canEdit ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void toggleAudit()}
                className={panelButtonClass(auditOpen)}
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
            'flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-[11px]',
            notice.tone === 'error'
              ? 'border-red-900/50 bg-red-950/20 text-red-200'
              : 'border-zinc-800 bg-zinc-950 text-zinc-400',
          )}
          data-testid="base-message"
        >
          <span>{notice.text}</span>
          <button type="button" className="text-zinc-500 hover:text-zinc-200" onClick={() => setNotice(null)}>关闭</button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto px-4 py-3">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-zinc-500">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />加载中…
            </div>
          ) : loadError ? (
            <div className="mx-auto mt-10 max-w-lg rounded-xl border border-red-900/60 bg-red-950/20 px-5 py-6 text-sm text-red-300">{loadError}</div>
          ) : (
            <>
              {confirmations.length > 0 ? (
                <div className="mb-3 rounded-lg border border-amber-900/60 bg-amber-950/25 px-3 py-2 text-xs text-amber-100" data-testid="base-confirmations">
                  <p className="mb-1.5 flex items-center gap-2 font-medium">
                    <span className="rounded bg-amber-200/10 px-1.5 py-0.5 text-[10px] text-amber-200">待批准</span>
                    等待你确认
                  </p>
                  <div className="space-y-1.5">
                    {confirmations.map((item) => {
                      const target = confirmationTarget(item)
                      return (
                        <div key={item.id} className="flex flex-wrap items-center gap-2">
                          <span>Agent {shortActorId(item.requestedByAgentId ?? item.requestedById)} 请求{actionLabel(item.action)}{target ? `「${target}」` : ''}</span>
                          <button type="button" className="rounded bg-amber-200 px-1.5 py-0.5 text-amber-950" onClick={() => void decide(item.id, 'approve')}>批准</button>
                          <button type="button" className="rounded border border-amber-800 px-1.5 py-0.5 text-amber-100" onClick={() => void decide(item.id, 'reject')}>拒绝</button>
                        </div>
                      )
                    })}
                  </div>
                  <p className="mt-1.5 text-[11px] leading-4 text-amber-200/60">批准后内容不会立刻改变，需同一 Agent 再次提交才会生效。</p>
                </div>
              ) : null}

              <div className="mb-2 flex flex-wrap items-center gap-2">
                {views.length > 0 ? (
                  <select
                    className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={viewId}
                    onChange={(event) => void changeView(event.target.value)}
                    title="视图"
                  >
                    <option value="">全部记录</option>
                    {views.map((view) => <option key={view.id} value={view.id}>{view.name}</option>)}
                  </select>
                ) : (
                  <span className="text-xs font-medium text-zinc-300">全部记录</span>
                )}
                <span className="text-[11px] text-zinc-600">共 {total} 条</span>
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => { setSortOpen(false); setFieldOpen(false); setFilterOpen((open) => !open) }}
                    className={panelButtonClass(filterOpen || Boolean(appliedFilter))}
                  >
                    <SlidersHorizontal className="mr-1 h-3.5 w-3.5" />筛选{appliedFilter ? ' · 1' : ''}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => { setFilterOpen(false); setFieldOpen(false); setSortOpen((open) => !open) }}
                    className={panelButtonClass(sortOpen || Boolean(appliedSort))}
                  >
                    <ArrowUpDown className="mr-1 h-3.5 w-3.5" />排序{appliedSort ? ' · 1' : ''}
                  </Button>
                  {canEdit ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => { setFilterOpen(false); setSortOpen(false); setFieldOpen((open) => !open) }}
                      className={panelButtonClass(fieldOpen)}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />添加字段
                    </Button>
                  ) : null}
                </div>
              </div>

              {filterChip || sortChip ? (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {filterChip ? (
                    <span className="flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300">
                      筛选：{filterChip}
                      <button type="button" className="text-zinc-500 hover:text-zinc-200" onClick={() => void clearFilter()} aria-label="清除筛选"><X className="h-3 w-3" /></button>
                    </span>
                  ) : null}
                  {sortChip ? (
                    <span className="flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300">
                      排序：{sortChip}
                      <button type="button" className="text-zinc-500 hover:text-zinc-200" onClick={() => void clearSort()} aria-label="清除排序"><X className="h-3 w-3" /></button>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {filterOpen ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs">
                  <span className="text-[11px] text-zinc-500">筛选条件</span>
                  <select
                    className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={filterDraft.fieldKey}
                    onChange={(event) => setFilterDraft((current) => ({ ...current, fieldKey: event.target.value }))}
                  >
                    <option value="">选择字段</option>
                    {fields.map((field) => <option key={field.key} value={field.key}>{field.name}</option>)}
                  </select>
                  <select
                    className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={filterDraft.operator}
                    onChange={(event) => setFilterDraft((current) => ({ ...current, operator: event.target.value as BaseFilterOperator }))}
                  >
                    {OPERATORS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  {filterDraft.operator !== 'is_empty' && filterDraft.operator !== 'is_not_empty' ? (
                    <input
                      className="h-7 w-32 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700"
                      placeholder="筛选值"
                      value={filterDraft.value}
                      onChange={(event) => setFilterDraft((current) => ({ ...current, value: event.target.value }))}
                    />
                  ) : null}
                  <Button size="sm" disabled={busy} onClick={() => void applyFilter()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">应用</Button>
                  <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => { setFilterDraft({ fieldKey: '', operator: 'eq', value: '' }); setFilterOpen(false) }}>取消</button>
                </div>
              ) : null}

              {sortOpen ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs">
                  <span className="text-[11px] text-zinc-500">排序方式</span>
                  <select
                    className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={sortDraft.fieldKey}
                    onChange={(event) => setSortDraft((current) => ({ ...current, fieldKey: event.target.value }))}
                  >
                    <option value="">选择字段</option>
                    {fields.map((field) => <option key={field.key} value={field.key}>{field.name}</option>)}
                  </select>
                  <select
                    className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={sortDraft.direction}
                    onChange={(event) => setSortDraft((current) => ({ ...current, direction: event.target.value as 'asc' | 'desc' }))}
                  >
                    <option value="asc">升序</option>
                    <option value="desc">降序</option>
                  </select>
                  <Button size="sm" disabled={busy} onClick={() => void applySort()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">应用</Button>
                  <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => { setSortDraft({ fieldKey: '', direction: 'asc' }); setSortOpen(false) }}>取消</button>
                </div>
              ) : null}

              {fieldOpen && canEdit ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs">
                  <span className="text-[11px] text-zinc-500">新字段</span>
                  <input
                    className="h-7 w-36 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700"
                    placeholder="字段名称"
                    value={newFieldName}
                    onChange={(event) => setNewFieldName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') void addField() }}
                  />
                  <select
                    className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                    value={newFieldType}
                    onChange={(event) => setNewFieldType(event.target.value as BaseFieldType)}
                  >
                    {BASE_FIELD_TYPES.map((type) => <option key={type} value={type}>{FIELD_LABELS[type]}</option>)}
                  </select>
                  <Button size="sm" disabled={busy || !newFieldName.trim()} onClick={() => void addField()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">添加</Button>
                  <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => setFieldOpen(false)}>取消</button>
                </div>
              ) : null}

              <div className="overflow-auto rounded-lg border border-zinc-800 bg-[#0b0b0d]" data-testid="base-grid">
                <table className="min-w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-[#0f0f12] text-zinc-400">
                    <tr>
                      {fields.map((field) => {
                        const Icon = FIELD_ICONS[field.type] ?? TypeIcon
                        return (
                          <th key={field.key} className={cn('border-b border-zinc-800 px-3 py-2 text-left font-medium', isNumericField(field) && 'text-right')}>
                            <span className={cn('inline-flex items-center gap-1.5', isNumericField(field) && 'flex-row-reverse')}>
                              <Icon className="h-3 w-3 shrink-0 text-zinc-600" />
                              <span>{field.name}</span>
                              {field.required ? <span className="text-rose-400">*</span> : null}
                            </span>
                          </th>
                        )
                      })}
                      {canEdit ? <th className="w-20 border-b border-zinc-800 px-3 py-2 text-right font-normal text-zinc-600">操作</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {canEdit ? (
                      <tr className="bg-zinc-950/50">
                        {fields.map((field) => (
                          <td key={field.key} className="border-b border-zinc-900 px-2 py-1.5">
                            <input
                              className={cn(
                                'h-7 w-full min-w-24 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-zinc-700',
                                isNumericField(field) && 'text-right',
                              )}
                              placeholder={field.name}
                              value={draft[field.key] ?? ''}
                              onChange={(event) => setDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                            />
                          </td>
                        ))}
                        <td className="border-b border-zinc-900 px-3 py-1.5 text-right">
                          <button type="button" className="text-xs font-medium text-zinc-200 hover:text-white disabled:opacity-50" disabled={busy} onClick={() => void addRecord()}>新增</button>
                        </td>
                      </tr>
                    ) : null}
                    {records.map((record) => (
                      <tr key={record.id} className="group hover:bg-zinc-900/30">
                        {fields.map((field) => (
                          <BaseCell
                            key={field.key}
                            field={field}
                            value={record.values[field.key]}
                            canEdit={canEdit && !busy}
                            onSave={(raw) => saveCell(record, field, raw)}
                          />
                        ))}
                        {canEdit ? (
                          <td className="border-b border-zinc-900 px-3 py-2 text-right">
                            <button
                              type="button"
                              className="text-[11px] text-zinc-600 opacity-0 transition-opacity hover:text-rose-300 group-hover:opacity-100"
                              disabled={busy}
                              onClick={() => void removeRecord(record)}
                            >
                              删除
                            </button>
                          </td>
                        ) : null}
                      </tr>
                    ))}
                    {records.length === 0 ? (
                      <tr>
                        <td className="px-3 py-10 text-center text-xs text-zinc-600" colSpan={Math.max(fields.length, 1) + (canEdit ? 1 : 0)}>
                          还没有记录{canEdit ? '，填写上一行后点“新增”，或导入 CSV。' : '。'}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              {total > 50 ? (
                <div className="mt-2 flex items-center gap-2 text-xs text-zinc-400">
                  <button type="button" className="rounded border border-zinc-800 px-2 py-0.5 text-[11px] disabled:opacity-40" disabled={busy || page <= 1} onClick={() => void fetchRecords(page - 1, appliedFilter, appliedSort, viewId).catch((err) => setNotice({ text: err instanceof Error ? err.message : '翻页失败', tone: 'error' }))}>上一页</button>
                  <span className="text-[11px] text-zinc-500">第 {page} 页</span>
                  <button type="button" className="rounded border border-zinc-800 px-2 py-0.5 text-[11px] disabled:opacity-40" disabled={busy || page * 50 >= total} onClick={() => void fetchRecords(page + 1, appliedFilter, appliedSort, viewId).catch((err) => setNotice({ text: err instanceof Error ? err.message : '翻页失败', tone: 'error' }))}>下一页</button>
                </div>
              ) : null}
            </>
          )}
        </div>

        {auditOpen ? (
          <EditorSidePanel title="活动与审计" onClose={() => setAuditOpen(false)} testId="base-audit-panel">
            {auditEvents.length === 0 ? (
              <p className="py-6 text-center text-[11px] text-zinc-600">暂无活动记录。</p>
            ) : (
              <div className="space-y-2">
                {auditEvents.map((event) => (
                  <div key={event.id} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                    <p className="text-xs font-medium text-zinc-200">{baseAuditLabel(event.action)}</p>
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
