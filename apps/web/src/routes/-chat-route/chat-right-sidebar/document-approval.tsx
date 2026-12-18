// [INPUT]: 文档审批记录、当前用户、创建/响应 API 回调
// [OUTPUT]: 审批状态徽标、审批卡片（审批人可填写意见并同意/拒绝）、提交审批表单（选择审批人）
// [POS]: `/chat` 右栏文档面板的审批交互组件；写入走 document-collaboration API
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2, ShieldCheck, UserPlus, X } from 'lucide-react'
import type { DocumentApprovalStatus, DocumentApprovalView } from '@shared/types'
import { toast } from 'sonner'
import { api } from '../../../lib/api'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { text } from '../chat-route-helpers'
import { documentApprovalStatusLabel, formatSidebarTimestamp } from './model'

const STATUS_CLASS: Record<DocumentApprovalStatus, string> = {
  pending: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
  approved: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  rejected: 'border-rose-500/30 bg-rose-500/10 text-rose-200',
  cancelled: 'border-zinc-700 bg-zinc-900 text-zinc-400',
}

export function DocumentApprovalStatusPill({
  status,
  language,
}: {
  status: DocumentApprovalStatus
  language: Language
}) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium', STATUS_CLASS[status])}>
      {documentApprovalStatusLabel(status, language)}
    </span>
  )
}

export function DocumentApprovalCard({
  approval,
  currentUserId,
  language,
  onDecision,
}: {
  approval: DocumentApprovalView
  currentUserId?: string
  language: Language
  onDecision: (approval: DocumentApprovalView) => void
}) {
  const [comment, setComment] = useState('')
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState('')
  const canDecide = approval.status === 'pending' && Boolean(currentUserId) && approval.approverId === currentUserId

  useEffect(() => {
    setError('')
  }, [approval.id, approval.status])

  const respond = async (decision: 'approve' | 'reject') => {
    if (submitting) return
    setSubmitting(decision)
    setError('')
    try {
      const response = await api.respondDocumentApproval(approval.id, {
        decision,
        comment: comment.trim() || undefined,
      })
      onDecision(response.approval)
      setComment('')
      if (response.message) toast.success(response.message)
    } catch (respondError) {
      setError(respondError instanceof Error ? respondError.message : String(respondError))
    } finally {
      setSubmitting(null)
    }
  }

  return (
    <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words text-[12px] font-medium text-zinc-100">{approval.title}</p>
          <p className="mt-0.5 truncate text-[10px] text-zinc-500">
            {approval.fileName} · {text(language, '提交人', 'Requested by')} {approval.requestedByName}
          </p>
        </div>
        <DocumentApprovalStatusPill status={approval.status} language={language} />
      </div>

      {approval.note ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-md border border-zinc-800/70 bg-zinc-900/40 px-2 py-1.5 text-[11px] leading-4 text-zinc-400">
          {approval.note}
        </p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-zinc-500">
        <span>
          {text(language, '审批人', 'Approver')}：{approval.approverName || approval.approverId}
        </span>
        <span>{formatSidebarTimestamp(approval.createdAt, language)}</span>
      </div>

      {approval.decidedAt || approval.decisionComment ? (
        <div className="mt-2 rounded-md border border-zinc-800/70 bg-zinc-900/40 px-2 py-1.5">
          <p className="text-[10px] text-zinc-500">
            {approval.decidedByName || approval.approverName || approval.approverId}
            {' · '}
            {formatSidebarTimestamp(approval.decidedAt || approval.updatedAt, language)}
          </p>
          {approval.decisionComment ? (
            <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-4 text-zinc-300">{approval.decisionComment}</p>
          ) : null}
        </div>
      ) : null}

      {canDecide ? (
        <div className="mt-2.5 space-y-1.5">
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            rows={2}
            placeholder={text(language, '审批意见（可选）', 'Approval comment (optional)')}
            className="w-full resize-none rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-[11px] leading-4 text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-700 focus:outline-none"
          />
          <div className="flex flex-wrap items-center gap-1.5">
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
          {error ? <p className="text-[11px] text-rose-300">{error}</p> : null}
        </div>
      ) : approval.status === 'pending' && currentUserId && approval.requestedBy === currentUserId ? (
        <p className="mt-2 text-[10px] text-amber-200/70">
          {text(language, `等待 ${approval.approverName || approval.approverId} 审批`, `Waiting for ${approval.approverName || approval.approverId}`)}
        </p>
      ) : null}
    </div>
  )
}

type ApproverCandidate = {
  id: string
  name: string
  email?: string
  avatarUrl?: string | null
}

export function DocumentApprovalCreateForm({
  fileId,
  fileName,
  workspaceId,
  language,
  currentUserId,
  onCreated,
  onCancel,
}: {
  fileId: string
  fileName: string
  workspaceId: string | null
  language: Language
  currentUserId?: string
  onCreated: (approval: DocumentApprovalView) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(() => text(language, `审批文档《${fileName}》`, `Approve "${fileName}"`))
  const [note, setNote] = useState('')
  const [approverId, setApproverId] = useState('')
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<ApproverCandidate[]>([])
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [candidatesError, setCandidatesError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      setCandidatesLoading(true)
      setCandidatesError('')
      const load = workspaceId
        ? api.getCollaborationWorkspaceMembers(workspaceId).then((response) => (
            response.members.map((member) => ({
              id: member.id,
              name: member.name,
              email: member.email,
              avatarUrl: member.avatarUrl,
            }))
          ))
        : api.searchDrivePermissionCandidates(query).then((response) => (
            response.users.map((candidate) => ({
              id: candidate.id,
              name: candidate.name,
              email: candidate.email,
              avatarUrl: candidate.avatarUrl,
            }))
          ))
      void load
        .then((items) => {
          if (cancelled) return
          setCandidates(items.filter((item) => item.id !== currentUserId))
        })
        .catch((loadError) => {
          if (cancelled) return
          setCandidates([])
          setCandidatesError(loadError instanceof Error ? loadError.message : String(loadError))
        })
        .finally(() => {
          if (!cancelled) setCandidatesLoading(false)
        })
    }, workspaceId ? 0 : 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [workspaceId, query, currentUserId])

  const filteredCandidates = useMemo(() => {
    if (!workspaceId) return candidates
    const normalized = query.trim().toLowerCase()
    if (!normalized) return candidates
    return candidates.filter((candidate) => (
      candidate.name.toLowerCase().includes(normalized)
      || (candidate.email ?? '').toLowerCase().includes(normalized)
    ))
  }, [candidates, query, workspaceId])

  const submit = async () => {
    if (!approverId || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const response = await api.createDocumentApproval(fileId, {
        title: title.trim() || undefined,
        note: note.trim() || undefined,
        approverId,
      })
      toast.success(text(language, '审批请求已提交', 'Approval request submitted'))
      onCreated(response.approval)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="rounded-lg border border-sky-500/25 bg-sky-500/[0.04] p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-sky-200">
          <ShieldCheck className="size-3.5" />
          {text(language, '提交文档审批', 'Submit for approval')}
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label={text(language, '关闭', 'Close')}
          className="text-zinc-500 transition-colors hover:text-zinc-200"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mt-2 space-y-2">
        <label className="block">
          <span className="mb-1 block text-[10px] text-zinc-500">{text(language, '审批标题', 'Title')}</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            className="h-7 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-700 focus:outline-none"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[10px] text-zinc-500">{text(language, '审批说明', 'Note')}</span>
          <textarea
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={text(language, '补充上下文，帮助审批人快速决策', 'Add context for the approver')}
            className="w-full resize-none rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-[11px] leading-4 text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-700 focus:outline-none"
          />
        </label>
        <div>
          <span className="mb-1 block text-[10px] text-zinc-500">{text(language, '审批人', 'Approver')}</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={workspaceId
              ? text(language, '按姓名/邮箱筛选空间成员', 'Filter workspace members')
              : text(language, '按姓名/邮箱搜索协作伙伴', 'Search collaborators')}
            className="mb-1.5 h-7 w-full rounded-md border border-zinc-800 bg-zinc-950 px-2 text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-700 focus:outline-none"
          />
          {candidatesLoading ? (
            <div className="flex items-center gap-1.5 py-1 text-[11px] text-zinc-500">
              <Loader2 className="size-3 animate-spin" />
              {text(language, '加载可选审批人…', 'Loading approvers…')}
            </div>
          ) : candidatesError ? (
            <p className="text-[11px] text-rose-300">{candidatesError}</p>
          ) : filteredCandidates.length === 0 ? (
            <p className="text-[11px] text-zinc-600">
              {text(language, '没有可选审批人；请确认对方与你在同一协作空间或已建立联系。', 'No eligible approvers. Make sure they share a workspace or connection with you.')}
            </p>
          ) : (
            <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-950 p-1">
              {filteredCandidates.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  onClick={() => setApproverId(candidate.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] transition-colors',
                    approverId === candidate.id
                      ? 'bg-sky-500/15 text-sky-100'
                      : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200',
                  )}
                >
                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[9px] font-medium text-zinc-300">
                    {(candidate.name.trim().slice(0, 2) || '?').toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{candidate.name}</span>
                    {candidate.email ? <span className="block truncate text-[10px] text-zinc-600">{candidate.email}</span> : null}
                  </span>
                  {approverId === candidate.id ? <Check className="size-3 shrink-0" /> : null}
                </button>
              ))}
            </div>
          )}
        </div>
        {error ? <p className="text-[11px] text-rose-300">{error}</p> : null}
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="inline-flex h-6 items-center rounded-md border border-zinc-700 px-2 text-[11px] text-zinc-300 transition-colors hover:bg-zinc-800 disabled:opacity-50"
          >
            {text(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!approverId || submitting}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[11px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? <Loader2 className="size-3 animate-spin" /> : <UserPlus className="size-3" />}
            {text(language, '提交审批', 'Submit')}
          </button>
        </div>
      </div>
    </div>
  )
}
