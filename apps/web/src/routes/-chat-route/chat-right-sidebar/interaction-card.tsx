// [INPUT]: 主聊天待处理 interaction（approval/permission/question）与响应回调
// [OUTPUT]: 侧栏紧凑确认卡片，支持同意/拒绝并显示提交错误
// [POS]: `/chat` 右栏“需要你处理”交互提示；复用主聊天 respondToInteraction 协议
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useEffect, useState } from 'react'
import { Check, Loader2, MessageSquare, X } from 'lucide-react'
import type { ChatTimelineInteraction } from '@shared/timeline'
import type { Language } from '../../../lib/i18n'
import { text } from '../chat-route-helpers'

export function ChatRightInteractionCard({
  interaction,
  language,
  onRespond,
}: {
  interaction: ChatTimelineInteraction
  language: Language
  onRespond: (interactionId: string, decision: 'approve' | 'reject') => Promise<void> | void
}) {
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setError('')
  }, [interaction.id, interaction.status])

  const respond = async (decision: 'approve' | 'reject') => {
    if (submitting) return
    setSubmitting(decision)
    setError('')
    try {
      await onRespond(interaction.id, decision)
    } catch (respondError) {
      setError(respondError instanceof Error ? respondError.message : String(respondError))
    } finally {
      setSubmitting(null)
    }
  }

  const kindLabel = interaction.type === 'question'
    ? text(language, '等待回答', 'Waiting for answer')
    : interaction.type === 'permission'
      ? text(language, '等待权限', 'Waiting for permission')
      : text(language, '等待确认', 'Waiting for approval')
  const prompt = interaction.prompt?.trim()

  return (
    <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.07] p-2.5 text-xs text-amber-50">
      <div className="flex min-w-0 items-start gap-2">
        <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 rounded-full border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
              {kindLabel}
            </span>
            {interaction.provider ? (
              <span className="truncate text-[10px] text-amber-200/60">{interaction.provider}</span>
            ) : null}
          </div>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] font-medium leading-5 text-amber-50">
            {interaction.title}
          </p>
          {prompt && prompt !== interaction.title ? (
            <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-amber-100/70">{prompt}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void respond('approve')}
              disabled={Boolean(submitting)}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 text-[11px] font-medium text-emerald-100 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting === 'approve' ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" />}
              {text(language, '同意', 'Approve')}
            </button>
            <button
              type="button"
              onClick={() => void respond('reject')}
              disabled={Boolean(submitting)}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/15 px-2 text-[11px] font-medium text-rose-100 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting === 'reject' ? <Loader2 className="size-3 animate-spin" /> : <X className="size-3" />}
              {text(language, '拒绝', 'Reject')}
            </button>
          </div>
          {error ? <p className="mt-1.5 text-[11px] text-rose-200">{error}</p> : null}
        </div>
      </div>
    </div>
  )
}
