// [INPUT]: 右侧栏各面板共享的轻量展示 props（标题、计数徽标、空状态）
// [OUTPUT]: 紧凑的深色侧栏小部件，保持扁平布局与统一色板
// [POS]: `/chat` 右栏展示原语；不承载业务状态
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ReactNode } from 'react'
import { cn } from '../../../lib/utils'

export function SidebarSectionTitle({
  children,
  count,
  action,
}: {
  children: ReactNode
  count?: number
  action?: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-2 px-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <h3 className="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">{children}</h3>
        {typeof count === 'number' && count > 0 ? (
          <span className="rounded-full bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">{count}</span>
        ) : null}
      </div>
      {action}
    </div>
  )
}

export function SidebarCountBadge({
  count,
  tone = 'neutral',
}: {
  count: number
  tone?: 'neutral' | 'attention' | 'success'
}) {
  if (count <= 0) return null
  return (
    <span
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none',
        tone === 'attention' && 'bg-amber-500/20 text-amber-200',
        tone === 'success' && 'bg-emerald-500/20 text-emerald-200',
        tone === 'neutral' && 'bg-zinc-800 text-zinc-300',
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

export function SidebarEmptyState({
  icon,
  title,
  description,
}: {
  icon?: ReactNode
  title: string
  description?: string
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800/80 bg-zinc-950/40 px-4 py-7 text-center">
      {icon ? <div className="text-zinc-600">{icon}</div> : null}
      <p className="text-xs font-medium text-zinc-300">{title}</p>
      {description ? <p className="max-w-[240px] text-[11px] leading-5 text-zinc-600">{description}</p> : null}
    </div>
  )
}

export function SidebarIconButton({
  label,
  onClick,
  disabled,
  children,
  className,
}: {
  label: string
  onClick?: () => void
  disabled?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
    >
      {children}
    </button>
  )
}
