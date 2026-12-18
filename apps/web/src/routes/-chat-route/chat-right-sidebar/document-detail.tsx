// [INPUT]: 选中的 Drive 文档、所属空间、当前用户与审批更新回调
// [OUTPUT]: 右栏文档详情：预览 / 评论时间线+输入 / 审批记录+提交表单+审批人决定
// [POS]: `/chat` 右栏文档详情视图；复用 DriveFilePreview 与既有 Drive/文档协作 API
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useState } from 'react'
import {
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react'
import type { DocumentApprovalView, DocumentCommentRecord, DriveFileRecord } from '@shared/types'
import { toast } from 'sonner'
import { api } from '../../../lib/api'
import { downloadDriveFile } from '../../../lib/api/methods/drive'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { DriveFilePreview } from '../../../components/drive/drive-file-preview'
import { TaskCommentMarkdown } from '../../../components/kanban/task-comment-markdown'
import { text } from '../chat-route-helpers'
import { DocumentApprovalCard, DocumentApprovalCreateForm } from './document-approval'
import { formatSidebarTimestamp, upsertApprovalView } from './model'
import { SidebarEmptyState, SidebarIconButton } from './shared'

export type DocumentDetailTab = 'preview' | 'comments' | 'approvals'

export function ChatRightDocumentDetail({
  file,
  workspaceId,
  language,
  currentUserId,
  initialTab = 'preview',
  onApprovalUpsert,
  onBack,
}: {
  file: DriveFileRecord
  workspaceId: string | null
  language: Language
  currentUserId?: string
  initialTab?: DocumentDetailTab
  onApprovalUpsert: (approval: DocumentApprovalView) => void
  onBack: () => void
}) {
  const [tab, setTab] = useState<DocumentDetailTab>(initialTab)
  const [comments, setComments] = useState<DocumentCommentRecord[]>([])
  const [commentsLoading, setCommentsLoading] = useState(true)
  const [commentsError, setCommentsError] = useState('')
  const [commentText, setCommentText] = useState('')
  const [commentSubmitting, setCommentSubmitting] = useState(false)
  const [commentSubmitError, setCommentSubmitError] = useState('')
  const [fileApprovals, setFileApprovals] = useState<DocumentApprovalView[]>([])
  const [approvalsLoading, setApprovalsLoading] = useState(true)
  const [approvalsError, setApprovalsError] = useState('')
  const [showApprovalForm, setShowApprovalForm] = useState(false)

  const reloadComments = useCallback(async () => {
    setCommentsLoading(true)
    setCommentsError('')
    try {
      const response = await api.listDocumentComments(file.id)
      setComments(response.comments)
    } catch (error) {
      setComments([])
      setCommentsError(error instanceof Error ? error.message : String(error))
    } finally {
      setCommentsLoading(false)
    }
  }, [file.id])

  const reloadApprovals = useCallback(async () => {
    setApprovalsLoading(true)
    setApprovalsError('')
    try {
      const response = await api.listDocumentApprovalsForFile(file.id)
      setFileApprovals(response.approvals)
    } catch (error) {
      setFileApprovals([])
      setApprovalsError(error instanceof Error ? error.message : String(error))
    } finally {
      setApprovalsLoading(false)
    }
  }, [file.id])

  useEffect(() => {
    setTab(initialTab)
    setCommentText('')
    setShowApprovalForm(false)
    void reloadComments()
    void reloadApprovals()
  }, [file.id, initialTab, reloadApprovals, reloadComments])

  const submitComment = async () => {
    const content = commentText.trim()
    if (!content || commentSubmitting) return
    setCommentSubmitting(true)
    setCommentSubmitError('')
    try {
      const response = await api.addDocumentComment(file.id, content)
      setComments((current) => [...current, response.comment])
      setCommentText('')
    } catch (error) {
      setCommentSubmitError(error instanceof Error ? error.message : String(error))
    } finally {
      setCommentSubmitting(false)
    }
  }

  const handleApprovalCreated = (approval: DocumentApprovalView) => {
    setFileApprovals((current) => upsertApprovalView(current, approval))
    onApprovalUpsert(approval)
    setShowApprovalForm(false)
    setTab('approvals')
  }

  const handleApprovalDecision = (approval: DocumentApprovalView) => {
    setFileApprovals((current) => upsertApprovalView(current, approval))
    onApprovalUpsert(approval)
  }

  const openApprovalForm = () => {
    setShowApprovalForm(true)
    setTab('approvals')
  }

  const pendingApprovalsCount = fileApprovals.filter((item) => item.status === 'pending').length

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-zinc-900 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1">
          <SidebarIconButton label={text(language, '返回文档列表', 'Back to documents')} onClick={onBack}>
            <ArrowLeft className="size-3.5" />
          </SidebarIconButton>
          <FileText className="size-3.5 shrink-0 text-zinc-500" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200" title={file.name}>{file.name}</span>
          <SidebarIconButton
            label={text(language, '刷新评论与审批', 'Refresh comments and approvals')}
            onClick={() => {
              void reloadComments()
              void reloadApprovals()
            }}
          >
            <RefreshCw className="size-3.5" />
          </SidebarIconButton>
          <SidebarIconButton
            label={text(language, '下载', 'Download')}
            onClick={() => void downloadDriveFile(workspaceId, file.id, file.name).catch(() => toast.error(text(language, '下载失败。', 'Download failed.')))}
          >
            <Download className="size-3.5" />
          </SidebarIconButton>
          <a
            href="/drive"
            target="_blank"
            rel="noreferrer"
            title={text(language, '在云盘中打开', 'Open in Drive')}
            aria-label={text(language, '在云盘中打开', 'Open in Drive')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
          >
            <ExternalLink className="size-3.5" />
          </a>
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 pl-1">
          <span className="truncate text-[10px] text-zinc-500">
            {workspaceId
              ? text(language, '协作空间文档', 'Workspace document')
              : text(language, '个人文档', 'Personal document')}
          </span>
          <button
            type="button"
            onClick={openApprovalForm}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/20"
          >
            <ShieldCheck className="size-3" />
            {text(language, '提交审批', 'Submit for approval')}
          </button>
        </div>
        <div className="mt-2 flex items-center gap-1 border-t border-zinc-900 pt-1.5">
          {([
            { id: 'preview' as const, label: text(language, '预览', 'Preview'), count: 0 },
            { id: 'comments' as const, label: text(language, '评论', 'Comments'), count: comments.length },
            { id: 'approvals' as const, label: text(language, '审批', 'Approvals'), count: pendingApprovalsCount || fileApprovals.length },
          ]).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
                tab === item.id
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:bg-zinc-900 hover:text-zinc-300',
              )}
            >
              {item.label}
              {item.count > 0 ? (
                <span className="rounded-full bg-zinc-900 px-1 text-[9px] text-zinc-400">{item.count}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      {tab === 'preview' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <DriveFilePreview
            file={file}
            workspaceId={workspaceId}
            onClose={onBack}
            embedded
          />
        </div>
      ) : null}

      {tab === 'comments' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-subtle px-3 py-3">
            {commentsLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" />
                {text(language, '加载评论…', 'Loading comments…')}
              </div>
            ) : commentsError ? (
              <div className="space-y-2 py-6 text-center">
                <p className="text-xs text-rose-300">{commentsError}</p>
                <button
                  type="button"
                  onClick={() => void reloadComments()}
                  className="rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  {text(language, '重试', 'Retry')}
                </button>
              </div>
            ) : comments.length === 0 ? (
              <SidebarEmptyState
                icon={<MessageSquare className="size-5" />}
                title={text(language, '还没有评论', 'No comments yet')}
                description={text(language, '在这里留下对文档的反馈，审批人和同事都能看到。', 'Leave feedback on this document for reviewers and teammates.')}
              />
            ) : (
              <div className="space-y-2.5">
                {comments.map((comment) => {
                  const authorName = comment.authorName?.trim() || text(language, '成员', 'Member')
                  const initial = authorName.slice(0, 2).toUpperCase()
                  return (
                    <div key={comment.id} className="rounded-lg border border-zinc-900 bg-zinc-950/60 p-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-[9px] font-semibold text-zinc-300">
                          {initial}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-300">{authorName}</span>
                        <span className="shrink-0 text-[10px] text-zinc-600">{formatSidebarTimestamp(comment.createdAt, language)}</span>
                      </div>
                      <TaskCommentMarkdown content={comment.content} />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          <div className="shrink-0 border-t border-zinc-900 bg-[#0b0b0d] p-2">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 focus-within:border-zinc-700">
              <textarea
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    void submitComment()
                  }
                }}
                rows={2}
                placeholder={text(language, '写评论…', 'Write a comment…')}
                className="max-h-32 min-h-[40px] w-full resize-none bg-transparent px-1 py-0.5 text-xs leading-5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="min-w-0 flex-1 truncate pl-1 text-[10px] text-rose-300">{commentSubmitError}</span>
                <button
                  type="button"
                  onClick={() => void submitComment()}
                  disabled={!commentText.trim() || commentSubmitting}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 px-2 text-[11px] font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {commentSubmitting ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
                  {text(language, '发送', 'Send')}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'approvals' ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-subtle px-3 py-3">
          <div className="space-y-2.5">
            {showApprovalForm ? (
              <DocumentApprovalCreateForm
                fileId={file.id}
                fileName={file.name}
                workspaceId={workspaceId}
                language={language}
                currentUserId={currentUserId}
                onCreated={handleApprovalCreated}
                onCancel={() => setShowApprovalForm(false)}
              />
            ) : null}
            {approvalsLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" />
                {text(language, '加载审批记录…', 'Loading approvals…')}
              </div>
            ) : approvalsError ? (
              <div className="space-y-2 py-6 text-center">
                <p className="text-xs text-rose-300">{approvalsError}</p>
                <button
                  type="button"
                  onClick={() => void reloadApprovals()}
                  className="rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  {text(language, '重试', 'Retry')}
                </button>
              </div>
            ) : fileApprovals.length === 0 && !showApprovalForm ? (
              <SidebarEmptyState
                icon={<ShieldCheck className="size-5" />}
                title={text(language, '暂无审批记录', 'No approval requests yet')}
                description={text(language, '提交审批后，指定审批人会在右侧栏看到并同意或拒绝。', 'Submit for approval and your chosen reviewer can approve or reject it here.')}
              />
            ) : (
              fileApprovals.map((approval) => (
                <DocumentApprovalCard
                  key={approval.id}
                  approval={approval}
                  currentUserId={currentUserId}
                  language={language}
                  onDecision={handleApprovalDecision}
                />
              ))
            )}
            {!showApprovalForm && fileApprovals.length > 0 ? (
              <button
                type="button"
                onClick={openApprovalForm}
                className="w-full rounded-md border border-dashed border-zinc-800 px-2 py-1.5 text-[11px] text-zinc-500 transition-colors hover:border-zinc-700 hover:text-zinc-300"
              >
                {text(language, '+ 发起新的审批', '+ New approval request')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
