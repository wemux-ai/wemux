// [INPUT]: Object identity, editable title callback, role/status, presence and right-side actions.
// [OUTPUT]: Shared full-width editor topbar (cloud breadcrumb + object type + inline title + save state + presence + share).
// [POS]: Used by /doc, /sheet and /base pages so all three editors share one chrome.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Cloud, FileText, Grid2x2, Pencil, Share2, Table2 } from 'lucide-react'
import type { DrivePermissionRole } from '@shared/types'
import { roleLabel } from '../../lib/editor-labels'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'

export type EditorFileKind = 'doc' | 'sheet' | 'base'
export type EditorSaveTone = 'ok' | 'warn' | 'error' | 'muted'
export type EditorPresence = { name: string; color?: string }

const KIND_META = {
  doc: { label: '文档', Icon: FileText, color: 'text-sky-400' },
  sheet: { label: '表格', Icon: Grid2x2, color: 'text-emerald-400' },
  base: { label: '多维表格', Icon: Table2, color: 'text-violet-400' },
} as const

const TONE_CLASS: Record<EditorSaveTone, string> = {
  ok: 'text-emerald-400',
  warn: 'text-amber-300',
  error: 'text-red-300',
  muted: 'text-zinc-500',
}

function EditableTitle({
  title,
  canEdit,
  onRename,
}: {
  title: string
  canEdit: boolean
  onRename?: (next: string) => Promise<void> | void
}) {
  const [value, setValue] = useState(title)
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) setValue(title)
  }, [title, editing])

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [editing])

  const commit = async () => {
    const next = value.trim()
    setEditing(false)
    if (!next || next === title) {
      setValue(title)
      return
    }
    try {
      await onRename?.(next)
    } catch {
      setValue(title)
    }
  }

  if (!canEdit || !onRename) {
    return (
      <h1 className="min-w-0 truncate text-sm font-medium text-zinc-100" data-testid="editor-title" title={title}>
        {title}
      </h1>
    )
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void commit()
          } else if (event.key === 'Escape') {
            setValue(title)
            setEditing(false)
          }
        }}
        className="h-7 min-w-[120px] max-w-[420px] flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm font-medium text-zinc-100 outline-none focus:border-zinc-500"
        data-testid="editor-title"
        aria-label="文档标题"
      />
    )
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="group flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm font-medium text-zinc-100 transition-colors hover:bg-zinc-800/70"
      title="点击重命名"
      data-testid="editor-title"
    >
      <span className="truncate">{title}</span>
      <Pencil className="h-3 w-3 shrink-0 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  )
}

export function EditorTopbar({
  kind,
  title,
  onBack,
  onRename,
  canEdit,
  role,
  status,
  presence = [],
  actions,
  onShare,
}: {
  kind: EditorFileKind
  title: string
  onBack: () => void
  onRename?: (next: string) => Promise<void> | void
  canEdit: boolean
  role?: DrivePermissionRole
  status?: { label: string; tone?: EditorSaveTone }
  presence?: EditorPresence[]
  actions?: ReactNode
  onShare?: () => void
}) {
  const meta = KIND_META[kind]
  const roleText = roleLabel(role)
  const tone = status?.tone ?? 'muted'

  return (
    <header
      className="flex h-12 shrink-0 items-center gap-1.5 border-b border-zinc-800 bg-[#0b0b0d] px-3"
      data-testid="editor-topbar"
    >
      <button
        type="button"
        onClick={onBack}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100"
        title="返回云盘"
      >
        <Cloud className="h-3.5 w-3.5" />
        云盘
      </button>
      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-700" />
      <span className={cn('flex shrink-0 items-center gap-1 text-xs', meta.color)}>
        <meta.Icon className="h-3.5 w-3.5" />
        {meta.label}
      </span>
      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-700" />
      <EditableTitle title={title} canEdit={canEdit} onRename={onRename} />
      {roleText ? (
        <span
          className="shrink-0 rounded-md border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-400"
          data-testid="editor-role"
        >
          {roleText}
        </span>
      ) : null}
      {status ? (
        <span className={cn('flex shrink-0 items-center gap-1.5 text-[11px]', TONE_CLASS[tone])} data-testid="editor-status">
          <span className={cn('h-1.5 w-1.5 rounded-full bg-current', tone === 'ok' && 'animate-pulse')} />
          {status.label}
        </span>
      ) : null}

      <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5">
        {presence.length > 0 ? (
          <div className="mr-1 flex items-center -space-x-1.5" title={`在线协作者：${presence.map((item) => item.name).join('、')}`}>
            {presence.slice(0, 3).map((item, index) => (
              <span
                key={`${item.name}-${index}`}
                className="flex h-6 w-6 items-center justify-center rounded-full border border-[#0b0b0d] text-[10px] font-medium text-white"
                style={{ backgroundColor: item.color || '#2563eb' }}
              >
                {item.name.trim().slice(0, 1).toUpperCase() || '?'}
              </span>
            ))}
            {presence.length > 3 ? (
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-[#0b0b0d] bg-zinc-700 text-[10px] text-zinc-200">
                +{presence.length - 3}
              </span>
            ) : null}
          </div>
        ) : null}
        {actions}
        {onShare ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onShare}
            className="h-7 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-xs text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100"
            data-testid="editor-share"
          >
            <Share2 className="mr-1 h-3.5 w-3.5" />
            分享
          </Button>
        ) : null}
      </div>
    </header>
  )
}
