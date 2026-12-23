// [INPUT]: Drive file id of a base, plus optional workspaceId from the route search.
// [OUTPUT]: Productized base grid page: shared editor topbar, inline rename/share, editable cells, record detail panel, field add/rename/delete (auto key), multi-condition filter/sort panels + save view, CSV import/export, Chinese activity panel and agent confirmations.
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
  Save,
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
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

/** Text shown in the grid and detail summary; dates are rendered in local date form. */
const displayCellText = (field: BaseFieldRecord, value: unknown): string => {
  if (field.type === 'date') {
    const raw = displayText(value)
    const parsed = Date.parse(raw)
    if (raw && !Number.isNaN(parsed)) return new Date(parsed).toLocaleDateString('zh-CN')
    return raw
  }
  return displayText(value)
}

/** Value loaded into an edit input (date inputs need YYYY-MM-DD). */
const inputDraftFor = (field: BaseFieldRecord, value: unknown): string => {
  if (field.type === 'date') {
    const raw = displayText(value)
    const parsed = Date.parse(raw)
    if (raw && !Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10)
    return ''
  }
  return displayText(value)
}

const parseCsvRows = (input: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  const text = input.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1
      row.push(cell)
      cell = ''
      if (row.some((value) => value.trim() !== '')) rows.push(row)
      row = []
    } else {
      cell += ch
    }
  }
  row.push(cell)
  if (row.some((value) => value.trim() !== '')) rows.push(row)
  return rows
}

const csvEscape = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)

const encodeBase64Utf8 = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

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

type FilterCondition = { fieldKey: string; operator: BaseFilterOperator; value: string }
type FilterDraft = { conjunction: 'and' | 'or'; conditions: FilterCondition[] }
type SortDraft = { fieldKey: string; direction: 'asc' | 'desc' }
type Notice = { text: string; tone: 'info' | 'error' }
type FieldPanel = { mode: 'add' } | { mode: 'edit'; key: string } | null
type ImportWizard = { filename: string; headers: string[]; rows: string[][]; mapping: string[] }

const emptyFilter = (): FilterDraft => ({ conjunction: 'and', conditions: [{ fieldKey: '', operator: 'eq', value: '' }] })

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
  const text = displayCellText(field, value)
  const numeric = isNumericField(field)
  const editableText = inputDraftFor(field, value)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const start = () => {
    if (!canEdit) return
    if (field.type === 'checkbox') {
      const next = value === true || value === 'true' ? 'false' : 'true'
      void onSave(next).catch(() => {})
      return
    }
    setDraft(editableText)
    setEditing(true)
  }

  const commit = async () => {
    if (!editing) return
    setEditing(false)
    if (draft === editableText) return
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
            field.type === 'checkbox' && 'text-center',
          )}
          title={canEdit ? (field.type === 'checkbox' ? '点击切换' : '点击编辑') : undefined}
        >
          {text || <span className="text-zinc-700">{field.type === 'checkbox' ? '否' : '—'}</span>}
        </button>
      </td>
    )
  }

  return (
    <td className="border-b border-zinc-900 px-0 py-0 align-middle">
      <input
        ref={inputRef}
        type={field.type === 'date' ? 'date' : 'text'}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void commit()
          } else if (event.key === 'Escape') {
            setDraft(editableText)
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
  const [saveViewOpen, setSaveViewOpen] = useState(false)
  const [viewName, setViewName] = useState('')
  const [fieldPanel, setFieldPanel] = useState<FieldPanel>(null)
  const [fieldName, setFieldName] = useState('')
  const [fieldType, setFieldType] = useState<BaseFieldType>('text')
  const [filterDraft, setFilterDraft] = useState<FilterDraft>(emptyFilter)
  const [appliedFilter, setAppliedFilter] = useState<FilterDraft | null>(null)
  const [sortDraft, setSortDraft] = useState<SortDraft>({ fieldKey: '', direction: 'asc' })
  const [appliedSort, setAppliedSort] = useState<SortDraft | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [confirmations, setConfirmations] = useState<BaseConfirmationRecord[]>([])
  const [auditOpen, setAuditOpen] = useState(false)
  const [auditEvents, setAuditEvents] = useState<BaseAuditEventRecord[]>([])
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null)
  const [detailDraft, setDetailDraft] = useState<Record<string, string>>({})
  const [importWizard, setImportWizard] = useState<ImportWizard | null>(null)
  const [permissionOpen, setPermissionOpen] = useState(false)

  const canEdit = canEditRole(role)
  const detailRecord = detailRecordId ? records.find((record) => record.id === detailRecordId) ?? null : null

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

  /** Convert the filter draft into the server contract (throws on invalid number value). */
  const buildFilterConfig = useCallback((nextFilter: FilterDraft | null) => {
    if (!nextFilter) return undefined
    const active = nextFilter.conditions.filter((condition) => condition.fieldKey)
    if (active.length === 0) return undefined
    const conditions = active.map((condition) => {
      const field = fields.find((item) => item.key === condition.fieldKey)
      const blankOperator = condition.operator === 'is_empty' || condition.operator === 'is_not_empty'
      let value: unknown = condition.value
      if (!blankOperator) {
        if (field && (field.type === 'number' || field.type === 'duration')) {
          const parsed = Number(condition.value)
          if (!Number.isFinite(parsed)) throw new Error(`筛选值「${condition.value}」不是有效数字`)
          value = parsed
        } else if (field?.type === 'checkbox') {
          value = condition.value === 'true'
        }
      }
      return {
        fieldKey: condition.fieldKey,
        operator: condition.operator,
        ...(blankOperator ? {} : { value }),
      }
    })
    return { conjunction: nextFilter.conjunction, conditions }
  }, [fields])

  const fetchRecords = useCallback(async (
    nextPage: number,
    nextFilter: FilterDraft | null,
    nextSort: SortDraft | null,
    nextViewId: string,
  ) => {
    const filter = buildFilterConfig(nextFilter)
    const sort = nextSort?.fieldKey ? [{ fieldKey: nextSort.fieldKey, direction: nextSort.direction }] : undefined
    const result = await api.queryBaseRecords(workspaceId, fileId, {
      page: nextPage,
      pageSize: 50,
      ...(nextViewId ? { viewId: nextViewId } : {}),
      ...(filter ? { filter } : {}),
      ...(sort ? { sort } : {}),
    })
    setRecords(result.records)
    setTotal(result.total)
    setPage(result.page)
  }, [buildFilterConfig, fileId, workspaceId])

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

  useEffect(() => {
    if (detailRecordId && !records.some((record) => record.id === detailRecordId)) {
      setDetailRecordId(null)
    }
  }, [detailRecordId, records])

  const refreshAudit = useCallback(async () => {
    try {
      const res = await api.listBaseAudit(workspaceId, fileId)
      setAuditEvents(res.events)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '读取活动记录失败', tone: 'error' })
    }
  }, [fileId, workspaceId])

  const runQuery = async (nextFilter: FilterDraft | null, nextSort: SortDraft | null, opts: { keepView?: boolean } = {}) => {
    setBusy(true)
    setNotice(null)
    try {
      const targetView = opts.keepView ? viewId : ''
      if (!opts.keepView) setViewId('')
      await fetchRecords(1, nextFilter, nextSort, targetView)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '筛选或排序失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const applyFilter = async () => {
    const active = filterDraft.conditions.filter((condition) => condition.fieldKey)
    if (active.length === 0) {
      setNotice({ text: '请先选择筛选字段', tone: 'error' })
      return
    }
    for (const condition of active) {
      if (condition.operator !== 'is_empty' && condition.operator !== 'is_not_empty' && condition.value.trim() === '') {
        setNotice({ text: '请填写筛选值', tone: 'error' })
        return
      }
    }
    const next: FilterDraft = { conjunction: filterDraft.conjunction, conditions: filterDraft.conditions.map((condition) => ({ ...condition })) }
    setAppliedFilter(next)
    setFilterOpen(false)
    await runQuery(next, appliedSort)
  }

  const clearFilter = async () => {
    setAppliedFilter(null)
    setFilterDraft(emptyFilter())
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
    setAppliedFilter(null)
    setAppliedSort(null)
    setFilterDraft(emptyFilter())
    setSortDraft({ fieldKey: '', direction: 'asc' })
    setBusy(true)
    setNotice(null)
    try {
      await fetchRecords(1, null, null, nextViewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '切换视图失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const saveAsView = async () => {
    const name = viewName.trim()
    if (!name) {
      setNotice({ text: '请填写视图名称', tone: 'error' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const filter = buildFilterConfig(appliedFilter)
      const sort = appliedSort?.fieldKey ? [{ fieldKey: appliedSort.fieldKey, direction: appliedSort.direction }] : undefined
      const res = await api.createBaseView(workspaceId, fileId, {
        name,
        config: {
          ...(filter ? { filter } : {}),
          ...(sort ? { sort } : {}),
        },
      })
      setViews((current) => [...current, res.view])
      setViewName('')
      setSaveViewOpen(false)
      setAppliedFilter(null)
      setAppliedSort(null)
      setFilterDraft(emptyFilter())
      setSortDraft({ fieldKey: '', direction: 'asc' })
      setViewId(res.view.id)
      await fetchRecords(1, null, null, res.view.id)
      setNotice({ text: `已保存视图「${name}」`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '保存视图失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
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
      if (detailRecordId === record.id) setDetailRecordId(null)
      const nextPage = records.length === 1 && page > 1 ? page - 1 : page
      await fetchRecords(nextPage, appliedFilter, appliedSort, viewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '删除记录失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const openDetail = (record: BaseRecordRecord) => {
    setAuditOpen(false)
    setDetailRecordId(record.id)
    setDetailDraft(Object.fromEntries(fields.map((field) => [field.key, inputDraftFor(field, record.values[field.key])])))
  }

  const saveDetailField = async (record: BaseRecordRecord, field: BaseFieldRecord) => {
    const raw = detailDraft[field.key] ?? ''
    if (raw === inputDraftFor(field, record.values[field.key])) return
    try {
      await saveCell(record, field, raw)
    } catch {
      setDetailDraft((current) => ({ ...current, [field.key]: inputDraftFor(field, record.values[field.key]) }))
    }
  }

  const openAddField = () => {
    setFilterOpen(false)
    setSortOpen(false)
    setSaveViewOpen(false)
    setFieldPanel((current) => (current?.mode === 'add' ? null : { mode: 'add' }))
    setFieldName('')
    setFieldType('text')
  }

  const openEditField = (field: BaseFieldRecord) => {
    if (!canEdit) return
    setFilterOpen(false)
    setSortOpen(false)
    setSaveViewOpen(false)
    setFieldPanel({ mode: 'edit', key: field.key })
    setFieldName(field.name)
  }

  const addField = async () => {
    const name = fieldName.trim()
    if (!name) {
      setNotice({ text: '请填写字段名称', tone: 'error' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const key = generatedFieldKey(name, fields)
      const res = await api.addBaseField(workspaceId, fileId, { key, name, type: fieldType })
      setFields((current) => [...current, res.field])
      setFieldPanel(null)
      setFieldName('')
      setFieldType('text')
      setNotice({ text: `已添加字段「${name}」`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '添加字段失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const renameField = async (field: BaseFieldRecord) => {
    const name = fieldName.trim()
    if (!name) {
      setNotice({ text: '请填写字段名称', tone: 'error' })
      return
    }
    if (name === field.name) {
      setFieldPanel(null)
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const res = await api.updateBaseField(workspaceId, fileId, field.key, { name })
      setFields((current) => current.map((item) => (item.key === field.key ? res.field : item)))
      setFieldPanel(null)
      setFieldName('')
      setNotice({ text: `字段已重命名为「${name}」`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '重命名字段失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const deleteField = async (field: BaseFieldRecord) => {
    if (fields.length <= 1) return
    if (!window.confirm(`确认删除字段「${field.name}」？该列已填的数据将不再显示。`)) return
    setBusy(true)
    setNotice(null)
    try {
      await api.deleteBaseField(workspaceId, fileId, field.key)
      setFields((current) => current.filter((item) => item.key !== field.key))
      setFieldPanel(null)
      setFieldName('')
      setNotice({ text: `已删除字段「${field.name}」`, tone: 'info' })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '删除字段失败', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const onImport = async (list: FileList | null) => {
    const csv = list?.[0]
    if (!csv) return
    if (csv.size > 1024 * 1024) {
      setNotice({ text: '单个 CSV 不能超过 1MB', tone: 'error' })
      if (importRef.current) importRef.current.value = ''
      return
    }
    setNotice(null)
    try {
      const text = await csv.text()
      const rows = parseCsvRows(text)
      if (rows.length < 2) throw new Error('CSV 至少需要表头和一行数据')
      const headers = rows[0].map((header) => header.trim())
      if (headers.every((header) => !header)) throw new Error('未识别到 CSV 表头')
      const mapping = headers.map((header) => {
        const lower = header.toLowerCase()
        return fields.find((field) => field.key.toLowerCase() === lower)?.key
          ?? fields.find((field) => field.name === header)?.key
          ?? ''
      })
      const dataRows = rows.slice(1).filter((row) => row.some((cell) => cell.trim() !== ''))
      if (dataRows.length === 0) throw new Error('CSV 里没有可导入的数据行')
      setImportWizard({ filename: csv.name, headers, rows: dataRows.slice(0, 2000), mapping })
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '读取 CSV 失败', tone: 'error' })
    } finally {
      if (importRef.current) importRef.current.value = ''
    }
  }

  const confirmImport = async () => {
    if (!importWizard) return
    const mapped = importWizard.mapping
      .map((key, index) => ({ key, index }))
      .filter((item): item is { key: string; index: number } => Boolean(item.key))
    if (mapped.length === 0) {
      setNotice({ text: '请至少将一个 CSV 列映射到字段', tone: 'error' })
      return
    }
    if (new Set(mapped.map((item) => item.key)).size !== mapped.length) {
      setNotice({ text: '同一字段不能被多个 CSV 列同时映射', tone: 'error' })
      return
    }
    const headerLine = mapped.map((item) => csvEscape(item.key)).join(',')
    const lines = importWizard.rows.map((row) => mapped.map((item) => csvEscape(String(row[item.index] ?? '').trim())).join(','))
    const csvText = [headerLine, ...lines].join('\n')
    setBusy(true)
    setNotice(null)
    try {
      const imported = await api.importBaseCsv(workspaceId, fileId, encodeBase64Utf8(csvText))
      setImportWizard(null)
      setNotice({ text: `已追加 ${imported.created} 条记录`, tone: 'info' })
      await fetchRecords(1, appliedFilter, appliedSort, viewId)
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : '导入失败', tone: 'error' })
    } finally {
      setBusy(false)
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
    if (next) setDetailRecordId(null)
    if (next) await refreshAudit()
  }

  const openField = (key: string | undefined) => fields.find((field) => field.key === key)

  const confirmationTarget = (item: BaseConfirmationRecord): string => {
    if (item.action === 'delete_base') return file?.name ?? ''
    if (item.targetType === 'record') {
      const record = records.find((entry) => entry.id === item.targetId)
      const primary = fields[0]
      return record && primary ? displayText(record.values[primary.key]) : ''
    }
    return ''
  }

  const filterChip = appliedFilter && appliedFilter.conditions.some((condition) => condition.fieldKey)
    ? appliedFilter.conditions
        .filter((condition) => condition.fieldKey)
        .map((condition) => {
          const field = openField(condition.fieldKey)
          const operator = OPERATORS.find((item) => item.value === condition.operator)?.label ?? ''
          const blank = condition.operator === 'is_empty' || condition.operator === 'is_not_empty'
          return `${field?.name ?? '字段'} ${operator}${blank ? '' : ` ${condition.value}`}`
        })
        .join(appliedFilter.conjunction === 'and' ? ' 且 ' : ' 或 ')
    : ''
  const sortChip = appliedSort?.fieldKey && openField(appliedSort.fieldKey)
    ? `${openField(appliedSort.fieldKey)?.name} ${appliedSort.direction === 'asc' ? '升序' : '降序'}`
    : ''
  const hasUnsavedQuery = Boolean(appliedFilter || appliedSort)
  const editingField = fieldPanel?.mode === 'edit' ? openField(fieldPanel.key) : null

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
                    onClick={() => { setSortOpen(false); setFieldPanel(null); setSaveViewOpen(false); setFilterOpen((open) => !open) }}
                    className={panelButtonClass(filterOpen || Boolean(appliedFilter))}
                  >
                    <SlidersHorizontal className="mr-1 h-3.5 w-3.5" />筛选{appliedFilter ? ` · ${appliedFilter.conditions.filter((condition) => condition.fieldKey).length}` : ''}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => { setFilterOpen(false); setFieldPanel(null); setSaveViewOpen(false); setSortOpen((open) => !open) }}
                    className={panelButtonClass(sortOpen || Boolean(appliedSort))}
                  >
                    <ArrowUpDown className="mr-1 h-3.5 w-3.5" />排序{appliedSort ? ' · 1' : ''}
                  </Button>
                  {canEdit && hasUnsavedQuery ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => { setFilterOpen(false); setSortOpen(false); setFieldPanel(null); setSaveViewOpen((open) => !open) }}
                      className={panelButtonClass(saveViewOpen)}
                    >
                      <Save className="mr-1 h-3.5 w-3.5" />保存为视图
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={openAddField}
                      className={panelButtonClass(fieldPanel?.mode === 'add')}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />添加字段
                    </Button>
                  ) : null}
                </div>
              </div>

              {filterChip || sortChip ? (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {filterChip ? (
                    <span className="flex max-w-full items-center gap-1 truncate rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300">
                      <span className="truncate">筛选：{filterChip}</span>
                      <button type="button" className="shrink-0 text-zinc-500 hover:text-zinc-200" onClick={() => void clearFilter()} aria-label="清除筛选"><X className="h-3 w-3" /></button>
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
                <div className="mb-2 space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs" data-testid="base-filter-panel">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-zinc-500">筛选条件</span>
                    {filterDraft.conditions.length > 1 ? (
                      <select
                        className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                        value={filterDraft.conjunction}
                        onChange={(event) => setFilterDraft((current) => ({ ...current, conjunction: event.target.value as 'and' | 'or' }))}
                      >
                        <option value="and">满足全部</option>
                        <option value="or">满足任一</option>
                      </select>
                    ) : null}
                  </div>
                  {filterDraft.conditions.map((condition, index) => (
                    <div key={index} className="flex flex-wrap items-center gap-1.5">
                      {index > 0 ? <span className="w-6 text-center text-[11px] text-zinc-500">{filterDraft.conjunction === 'and' ? '且' : '或'}</span> : null}
                      <select
                        className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                        value={condition.fieldKey}
                        onChange={(event) => setFilterDraft((current) => ({
                          ...current,
                          conditions: current.conditions.map((item, i) => (i === index ? { ...item, fieldKey: event.target.value } : item)),
                        }))}
                      >
                        <option value="">选择字段</option>
                        {fields.map((field) => <option key={field.key} value={field.key}>{field.name}</option>)}
                      </select>
                      <select
                        className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                        value={condition.operator}
                        onChange={(event) => setFilterDraft((current) => ({
                          ...current,
                          conditions: current.conditions.map((item, i) => (i === index ? { ...item, operator: event.target.value as BaseFilterOperator } : item)),
                        }))}
                      >
                        {OPERATORS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </select>
                      {condition.operator !== 'is_empty' && condition.operator !== 'is_not_empty' ? (
                        <input
                          className="h-7 w-32 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700"
                          placeholder="筛选值"
                          value={condition.value}
                          onChange={(event) => setFilterDraft((current) => ({
                            ...current,
                            conditions: current.conditions.map((item, i) => (i === index ? { ...item, value: event.target.value } : item)),
                          }))}
                        />
                      ) : null}
                      {filterDraft.conditions.length > 1 ? (
                        <button
                          type="button"
                          className="text-zinc-600 hover:text-zinc-200"
                          aria-label="移除条件"
                          onClick={() => setFilterDraft((current) => ({
                            ...current,
                            conditions: current.conditions.filter((_, i) => i !== index),
                          }))}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="flex h-7 items-center gap-1 rounded border border-dashed border-zinc-700 px-2 text-[11px] text-zinc-400 hover:border-zinc-500 hover:text-zinc-200"
                      onClick={() => setFilterDraft((current) => ({
                        ...current,
                        conditions: [...current.conditions, { fieldKey: '', operator: 'eq', value: '' }],
                      }))}
                    >
                      <Plus className="h-3 w-3" />添加条件
                    </button>
                    <Button size="sm" disabled={busy} onClick={() => void applyFilter()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">应用</Button>
                    <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => { setFilterDraft(emptyFilter()); setFilterOpen(false) }}>取消</button>
                  </div>
                </div>
              ) : null}

              {sortOpen ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs" data-testid="base-sort-panel">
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

              {saveViewOpen && hasUnsavedQuery ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs" data-testid="base-save-view-panel">
                  <span className="text-[11px] text-zinc-500">保存为视图</span>
                  <input
                    className="h-7 w-40 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700"
                    placeholder="视图名称"
                    value={viewName}
                    autoFocus
                    onChange={(event) => setViewName(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') void saveAsView() }}
                  />
                  <Button size="sm" disabled={busy || !viewName.trim()} onClick={() => void saveAsView()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">保存</Button>
                  <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => { setSaveViewOpen(false); setViewName('') }}>取消</button>
                </div>
              ) : null}

              {fieldPanel ? (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs" data-testid="base-field-panel">
                  <span className="text-[11px] text-zinc-500">{fieldPanel.mode === 'add' ? '新字段' : `编辑字段 · ${editingField?.name ?? ''}`}</span>
                  <input
                    className="h-7 w-36 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700"
                    placeholder="字段名称"
                    value={fieldName}
                    autoFocus
                    onChange={(event) => setFieldName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        if (fieldPanel.mode === 'add') void addField()
                        else if (editingField) void renameField(editingField)
                      }
                    }}
                  />
                  {fieldPanel.mode === 'add' ? (
                    <select
                      className="h-7 rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 outline-none"
                      value={fieldType}
                      onChange={(event) => setFieldType(event.target.value as BaseFieldType)}
                    >
                      {BASE_FIELD_TYPES.map((type) => <option key={type} value={type}>{FIELD_LABELS[type]}</option>)}
                    </select>
                  ) : editingField ? (
                    <span className="text-[11px] text-zinc-500">类型：{FIELD_LABELS[editingField.type]}（创建后不可修改）</span>
                  ) : null}
                  {fieldPanel.mode === 'add' ? (
                    <Button size="sm" disabled={busy || !fieldName.trim()} onClick={() => void addField()} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">添加</Button>
                  ) : editingField ? (
                    <>
                      <Button size="sm" disabled={busy || !fieldName.trim()} onClick={() => void renameField(editingField)} className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200">保存</Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || fields.length <= 1}
                        onClick={() => void deleteField(editingField)}
                        className="h-7 rounded-md border border-red-900/60 px-2.5 text-xs text-red-300 hover:bg-red-950/30 hover:text-red-200"
                        title={fields.length <= 1 ? '至少保留一个字段' : '删除字段'}
                      >
                        删除字段
                      </Button>
                    </>
                  ) : null}
                  <button type="button" className="text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => { setFieldPanel(null); setFieldName('') }}>取消</button>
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
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() => openEditField(field)}
                              title={canEdit ? '点击编辑字段' : field.name}
                              className={cn(
                                'inline-flex max-w-full items-center gap-1.5 rounded px-0.5 text-left text-xs font-medium text-zinc-400 outline-none transition-colors enabled:hover:text-zinc-100 disabled:cursor-default',
                                isNumericField(field) && 'flex-row-reverse',
                              )}
                            >
                              <Icon className="h-3 w-3 shrink-0 text-zinc-600" />
                              <span className="truncate">{field.name}</span>
                              {field.required ? <span className="text-rose-400">*</span> : null}
                            </button>
                          </th>
                        )
                      })}
                      {canEdit ? <th className="w-24 border-b border-zinc-800 px-3 py-2 text-right font-normal text-zinc-600">操作</th> : null}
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
                      <tr key={record.id} className={cn('group hover:bg-zinc-900/30', detailRecordId === record.id && 'bg-zinc-900/40')}>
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
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                className="text-[11px] text-zinc-500 opacity-0 transition-opacity hover:text-zinc-200 group-hover:opacity-100"
                                onClick={() => openDetail(record)}
                              >
                                详情
                              </button>
                              <button
                                type="button"
                                className="text-[11px] text-zinc-600 opacity-0 transition-opacity hover:text-rose-300 group-hover:opacity-100"
                                disabled={busy}
                                onClick={() => void removeRecord(record)}
                              >
                                删除
                              </button>
                            </div>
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
        ) : detailRecord ? (
          <EditorSidePanel title="记录详情" onClose={() => setDetailRecordId(null)} testId="base-record-detail">
            <p className="mb-3 text-[11px] text-zinc-500">
              记录 {shortActorId(detailRecord.id)} · 最后更新 {formatDateTime(detailRecord.updatedAt)}
            </p>
            <div className="space-y-3">
              {fields.map((field) => (
                <label key={field.key} className="block space-y-1">
                  <span className="flex items-center gap-1 text-[11px] text-zinc-500">
                    {field.name}
                    {field.required ? <span className="text-rose-400">*</span> : null}
                  </span>
                  <input
                    type={field.type === 'date' ? 'date' : 'text'}
                    className={cn(
                      'h-8 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-zinc-600',
                      isNumericField(field) && 'text-right tabular-nums',
                    )}
                    value={detailDraft[field.key] ?? ''}
                    disabled={!canEdit || busy}
                    onChange={(event) => setDetailDraft((current) => ({ ...current, [field.key]: event.target.value }))}
                    onBlur={() => void saveDetailField(detailRecord, field)}
                    onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                    aria-label={`详情 ${field.name}`}
                  />
                </label>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-4 text-zinc-600">修改后移出输入框或按回车自动保存。</p>
          </EditorSidePanel>
        ) : null}
      </div>

      <Dialog open={Boolean(importWizard)} onOpenChange={(open) => { if (!open) setImportWizard(null) }}>
        <DialogContent className="border-zinc-800 bg-[#09090b] text-zinc-100 shadow-2xl shadow-black/40 sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>导入 CSV</DialogTitle>
            <p className="text-[11px] text-zinc-500">
              {importWizard ? `${importWizard.filename} · ${importWizard.rows.length} 行数据 · 把 CSV 列对应到字段；未映射的列会被忽略。` : ''}
            </p>
          </DialogHeader>
          {importWizard ? (
            <>
              <div className="max-h-[45vh] overflow-auto px-5 py-2">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-left text-[11px] text-zinc-500">
                      <th className="py-1.5 pr-3 font-medium">CSV 列</th>
                      <th className="py-1.5 pr-3 font-medium">示例值</th>
                      <th className="py-1.5 font-medium">对应字段</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importWizard.headers.map((header, index) => (
                      <tr key={`${header}-${index}`} className="border-b border-zinc-900">
                        <td className="py-1.5 pr-3 text-zinc-300">{header || `第 ${index + 1} 列`}</td>
                        <td className="max-w-[180px] truncate py-1.5 pr-3 text-zinc-500">{importWizard.rows[0]?.[index] ?? ''}</td>
                        <td className="py-1.5">
                          <select
                            className="h-7 w-full max-w-[220px] rounded border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-200 outline-none"
                            value={importWizard.mapping[index] ?? ''}
                            onChange={(event) => {
                              const value = event.target.value
                              setImportWizard((current) => current ? {
                                ...current,
                                mapping: current.mapping.map((item, i) => (i === index ? value : item)),
                              } : current)
                            }}
                            aria-label={`CSV 列 ${header || index + 1} 对应字段`}
                          >
                            <option value="">不导入</option>
                            {fields.map((field) => (
                              <option key={field.key} value={field.key}>{field.name}（{FIELD_LABELS[field.type]}）</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <DialogFooter className="px-5 pb-4">
                <p className="mr-auto text-[11px] leading-4 text-zinc-600">导入只追加记录，不会覆盖已有行。</p>
                <Button
                  variant="ghost"
                  onClick={() => setImportWizard(null)}
                  className="h-8 rounded-md border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-400"
                >取消</Button>
                <Button
                  disabled={busy || !importWizard.mapping.some(Boolean)}
                  onClick={() => void confirmImport()}
                  className="h-8 rounded-md bg-zinc-100 px-3 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                >导入 {importWizard.rows.length} 行</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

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
