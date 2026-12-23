// [INPUT]: Panel title, close callback, optional test id and children.
// [OUTPUT]: Shared right-side editor panel used for versions, activity/audit and other context.
// [POS]: Sits next to the editor canvas in doc/sheet/base pages instead of floating over the topbar.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export function EditorSidePanel({
  title,
  onClose,
  testId,
  children,
}: {
  title: string
  onClose: () => void
  testId?: string
  children: ReactNode
}) {
  return (
    <aside
      className="flex w-80 shrink-0 flex-col border-l border-zinc-800 bg-[#0b0b0d]"
      data-testid={testId}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
        <span className="text-xs font-medium text-zinc-200">{title}</span>
        <button
          type="button"
          className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
          onClick={onClose}
          aria-label={`关闭${title}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">{children}</div>
    </aside>
  )
}
