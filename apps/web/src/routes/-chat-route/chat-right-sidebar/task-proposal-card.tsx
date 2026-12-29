// [INPUT]: Agent 在主聊天提出的 TaskProposal、项目名与确认/取消回调
// [OUTPUT]: 侧栏紧凑任务提案卡片，支持确认创建与取消
// [POS]: `/chat` 右栏“需要你处理”任务提案；确认走既有 /api/ai/confirm-task
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { Check, Loader2, Sparkles, X } from 'lucide-react'
import type { TaskProposal } from '@shared/types'
import type { Language } from '../../../lib/i18n'
import { text } from '../chat-route-helpers'
import { cn } from '../../../lib/utils'

const difficultyLabel = (difficulty: TaskProposal['difficulty'], language: Language) => {
  if (difficulty === 'easy') return text(language, '简单', 'Easy')
  if (difficulty === 'hard') return text(language, '困难', 'Hard')
  return text(language, '中等', 'Medium')
}

export function ChatRightTaskProposalCard({
  proposal,
  projectName,
  language,
  busy,
  onConfirm,
  onCancel,
}: {
  proposal: TaskProposal
  projectName?: string
  language: Language
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="rounded-lg border border-orange-400/25 bg-orange-500/[0.06] p-2.5 text-xs">
      <div className="flex min-w-0 items-start gap-2">
        <Sparkles className="mt-0.5 size-3.5 shrink-0 text-orange-300" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full border border-orange-400/25 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-medium text-orange-200">
              {text(language, '新任务提案', 'Task proposal')}
            </span>
            {projectName ? <span className="truncate text-[10px] text-zinc-500">{projectName}</span> : null}
          </div>
          <p className="mt-1.5 truncate text-[12px] font-medium text-zinc-100">{proposal.title || text(language, '新任务', 'New task')}</p>
          {proposal.description ? (
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-4 text-zinc-400">
              {proposal.description}
            </p>
          ) : null}
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            <span className={cn(
              'rounded-full border px-1.5 py-0.5 text-[10px]',
              proposal.difficulty === 'easy' && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
              proposal.difficulty === 'medium' && 'border-amber-500/25 bg-amber-500/10 text-amber-300',
              proposal.difficulty === 'hard' && 'border-rose-500/25 bg-rose-500/10 text-rose-300',
            )}
            >
              {difficultyLabel(proposal.difficulty, language)}
            </span>
            {proposal.agentManaged === 'ai' ? (
              <span className="rounded-full bg-blue-500/15 px-1.5 py-0.5 text-[10px] text-blue-300">
                {text(language, 'AI 自主', 'AI-managed')}
              </span>
            ) : null}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
              {text(language, '确认创建', 'Create task')}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-700 bg-transparent px-2 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X className="size-3" />
              {text(language, '取消', 'Dismiss')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
