// [INPUT]: 当前用户相关的文档审批列表、审批刷新/更新回调与可选聚焦审批 id
// [OUTPUT]: 右栏“文档”面板：待我审批 / 我提交的审批 + 个人/协作空间 Drive 文档列表 + 文档详情
// [POS]: `/chat` 右栏文档面板；文档来源为 Wemux Drive（个人 + 当前用户所属协作空间）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  FileCheck2,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react'
import type { CollaborationWorkspace, DocumentApprovalView, DriveFileRecord } from '@shared/types'
import { toast } from 'sonner'
import { api } from '../../../lib/api'
import { useAuth } from '../../../lib/auth-context'
import { getStoredCollaborationWorkspaceId } from '../../../lib/collaboration-workspace'
import type { Language } from '../../../lib/i18n'
import { cn } from '../../../lib/utils'
import { text } from '../chat-route-helpers'
import { ChatRightDocumentDetail, type DocumentDetailTab } from './document-detail'
import { DocumentApprovalStatusPill } from './document-approval'
import {
  filterTextDocuments,
  formatSidebarTimestamp,
  splitDocumentApprovals,
} from './model'
import { SidebarCountBadge, SidebarEmptyState, SidebarIconButton, SidebarSectionTitle } from './shared'

type SelectedDocumentState = {
  file: DriveFileRecord
  workspaceId: string | null
  initialTab: DocumentDetailTab
}

export function ChatRightDocsPanel({
  language,
  approvals,
  approvalsLoading,
  approvalsError,
  refreshApprovals,
  onApprovalUpsert,
  focusApprovalId,
  onFocusApprovalHandled,
}: {
  language: Language
  approvals: DocumentApprovalView[]
  approvalsLoading: boolean
  approvalsError?: string
  refreshApprovals: () => Promise<void>
  onApprovalUpsert: (approval: DocumentApprovalView) => void
  focusApprovalId?: string | null
  onFocusApprovalHandled?: () => void
}) {
  const { user } = useAuth()
  const currentUserId = user?.id
  const [workspaces, setWorkspaces] = useState<CollaborationWorkspace[]>([])
  const [scopeKey, setScopeKey] = useState<string>(() => getStoredCollaborationWorkspaceId() || 'personal')
  const [files, setFiles] = useState<DriveFileRecord[]>([])
  const [filesLoading, setFilesLoading] = useState(true)
  const [filesError, setFilesError] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [selectedDocument, setSelectedDocument] = useState<SelectedDocumentState | null>(null)

  const loadWorkspaces = useCallback(async () => {
    try {
      const response = await api.listCollaborationWorkspaces()
      setWorkspaces(response.workspaces)
      setScopeKey((current) => {
        if (current === 'personal') return current
        return response.workspaces.some((workspace) => workspace.id === current) ? current : 'personal'
      })
    } catch {
      // 协作空间列表失败时仍可使用个人文档。
    }
  }, [])

  useEffect(() => {
    void loadWorkspaces()
  }, [loadWorkspaces])

  const loadFiles = useCallback(async () => {
    setFilesLoading(true)
    setFilesError('')
    try {
      const response = scopeKey === 'personal'
        ? await api.listMyDriveTree()
        : await api.listTeamDriveTree(scopeKey)
      setFiles(filterTextDocuments(response.files))
    } catch (error) {
      setFiles([])
      setFilesError(error instanceof Error ? error.message : String(error))
    } finally {
      setFilesLoading(false)
    }
  }, [scopeKey])

  useEffect(() => {
    let cancelled = false
    setFilesLoading(true)
    setFilesError('')
    const load = async () => {
      try {
        const response = scopeKey === 'personal'
          ? await api.listMyDriveTree()
          : await api.listTeamDriveTree(scopeKey)
        if (cancelled) return
        setFiles(filterTextDocuments(response.files))
      } catch (error) {
        if (cancelled) return
        setFiles([])
        setFilesError(error instanceof Error ? error.message : String(error))
      } finally {
        if (!cancelled) setFilesLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [scopeKey])

  const refreshAll = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await Promise.all([loadFiles(), loadWorkspaces(), refreshApprovals()])
    } finally {
      setRefreshing(false)
    }
  }

  const approvalBuckets = useMemo(
    () => splitDocumentApprovals(approvals, currentUserId),
    [approvals, currentUserId],
  )

  const filteredFiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return files
    return files.filter((file) => file.name.toLowerCase().includes(query))
  }, [files, searchQuery])

  const openApproval = useCallback((approval: DocumentApprovalView) => {
    if (!approval.file) {
      toast.error(text(language, '关联文档已删除或不可访问。', 'The linked document is no longer available.'))
      return
    }
    setSelectedDocument({
      file: approval.file,
      workspaceId: approval.workspaceId,
      initialTab: 'approvals',
    })
  }, [language])

  useEffect(() => {
    if (!focusApprovalId) return
    if (approvalsLoading && approvals.length === 0) return
    const approval = approvals.find((item) => item.id === focusApprovalId)
    onFocusApprovalHandled?.()
    if (!approval) return
    openApproval(approval)
  }, [approvals, approvalsLoading, focusApprovalId, onFocusApprovalHandled, openApproval])

  const handleApprovalUpsert = useCallback((approval: DocumentApprovalView) => {
    onApprovalUpsert(approval)
  }, [onApprovalUpsert])

  if (selectedDocument) {
    return (
      <ChatRightDocumentDetail
        key={`${selectedDocument.file.id}:${selectedDocument.initialTab}`}
        file={selectedDocument.file}
        workspaceId={selectedDocument.workspaceId}
        language={language}
        currentUserId={currentUserId}
        initialTab={selectedDocument.initialTab}
        onApprovalUpsert={handleApprovalUpsert}
        onBack={() => setSelectedDocument(null)}
      />
    )
  }

  const personalLabel = text(language, '我的文档', 'My documents')

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText className="size-3.5 text-zinc-500" />
          <span className="truncate text-[11px] font-medium text-zinc-300">
            {text(language, '文档与审批', 'Documents & approvals')}
          </span>
        </div>
        <SidebarIconButton
          label={text(language, '刷新', 'Refresh')}
          onClick={() => void refreshAll()}
          disabled={refreshing}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
        </SidebarIconButton>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-subtle">
        <div className="space-y-4 px-2.5 py-3">
          {approvalsError ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-rose-500/25 bg-rose-500/[0.06] px-2 py-1.5 text-[11px] text-rose-200">
              <span className="min-w-0 flex-1 truncate" title={approvalsError}>{approvalsError}</span>
              <button
                type="button"
                onClick={() => void refreshApprovals()}
                className="shrink-0 rounded border border-rose-500/30 px-1.5 py-0.5 text-[10px] hover:bg-rose-500/15"
              >
                {text(language, '重试', 'Retry')}
              </button>
            </div>
          ) : null}
          {approvalBuckets.pendingForMe.length > 0 ? (
            <section className="space-y-2">
              <SidebarSectionTitle count={approvalBuckets.pendingForMe.length}>
                {text(language, '需要我审批', 'Needs my approval')}
              </SidebarSectionTitle>
              <div className="space-y-1.5">
                {approvalBuckets.pendingForMe.map((approval) => (
                  <button
                    key={approval.id}
                    type="button"
                    onClick={() => openApproval(approval)}
                    className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-2.5 text-left transition-colors hover:border-amber-400/40 hover:bg-amber-500/[0.1]"
                  >
                    <FileCheck2 className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-medium text-zinc-100">
                          {approval.title || approval.fileName}
                        </span>
                        <DocumentApprovalStatusPill status={approval.status} language={language} />
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-zinc-500">
                        {approval.fileName} · {text(language, '来自', 'From')} {approval.requestedByName}
                      </span>
                      {approval.note ? (
                        <span className="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-zinc-400">{approval.note}</span>
                      ) : null}
                    </span>
                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {approvalBuckets.submittedByMe.length > 0 ? (
            <section className="space-y-2">
              <SidebarSectionTitle count={approvalBuckets.submittedByMe.length}>
                {text(language, '我提交的审批', 'My approval requests')}
              </SidebarSectionTitle>
              <div className="space-y-1">
                {approvalBuckets.submittedByMe.map((approval) => (
                  <button
                    key={approval.id}
                    type="button"
                    onClick={() => openApproval(approval)}
                    className="flex w-full min-w-0 items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors hover:border-zinc-800 hover:bg-zinc-900/70"
                  >
                    <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] font-medium text-zinc-200">
                          {approval.title || approval.fileName}
                        </span>
                        <DocumentApprovalStatusPill status={approval.status} language={language} />
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-zinc-500">
                        {approval.approverName || approval.approverId}
                        {' · '}
                        {formatSidebarTimestamp(approval.updatedAt, language)}
                      </span>
                      {approval.decisionComment ? (
                        <span className="mt-0.5 line-clamp-2 block text-[10px] leading-4 text-zinc-400">
                          “{approval.decisionComment}”
                        </span>
                      ) : null}
                    </span>
                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="space-y-2">
            <SidebarSectionTitle count={files.length}>
              {text(language, '文档', 'Documents')}
            </SidebarSectionTitle>
            <div className="flex items-center gap-1.5">
              <select
                value={scopeKey}
                onChange={(event) => setScopeKey(event.target.value)}
                aria-label={text(language, '文档空间', 'Document scope')}
                className="h-7 min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-[11px] text-zinc-300 focus:border-zinc-700 focus:outline-none"
              >
                <option value="personal">{personalLabel}</option>
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
                ))}
              </select>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-zinc-600" />
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={text(language, '搜索文档名称', 'Search documents')}
                className="h-7 w-full rounded-md border border-zinc-800 bg-zinc-950 pl-7 pr-2 text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-700 focus:outline-none"
              />
            </div>

            {filesLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" />
                {text(language, '加载文档…', 'Loading documents…')}
              </div>
            ) : filesError ? (
              <div className="space-y-2 py-5 text-center">
                <p className="text-xs text-rose-300">{filesError}</p>
                <button
                  type="button"
                  onClick={() => void loadFiles()}
                  className="rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  {text(language, '重试', 'Retry')}
                </button>
              </div>
            ) : filteredFiles.length === 0 ? (
              <SidebarEmptyState
                icon={<FolderOpen className="size-5" />}
                title={searchQuery.trim()
                  ? text(language, '没有匹配的文档', 'No matching documents')
                  : text(language, '这个空间里还没有可预览的文档', 'No readable documents in this scope yet')}
                description={searchQuery.trim()
                  ? text(language, '换个关键词试试。', 'Try another keyword.')
                  : text(language, '在云盘创建 Markdown 或文本文件后，会出现在这里。', 'Create a Markdown or text file in Drive to see it here.')}
              />
            ) : (
              <div className="space-y-1">
                {filteredFiles.map((file) => (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => setSelectedDocument({
                      file,
                      workspaceId: scopeKey === 'personal' ? null : scopeKey,
                      initialTab: 'preview',
                    })}
                    className="flex w-full min-w-0 items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors hover:border-zinc-800 hover:bg-zinc-900/70"
                  >
                    <FileText className="size-3.5 shrink-0 text-zinc-500" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-medium text-zinc-200">{file.name}</span>
                      <span className="mt-0.5 block truncate text-[10px] text-zinc-600">
                        {formatSidebarTimestamp(file.updatedAt, language)}
                      </span>
                    </span>
                    {approvalBuckets.pendingForMe.some((approval) => approval.fileId === file.id) ? (
                      <SidebarCountBadge count={1} tone="attention" />
                    ) : null}
                    <ChevronRight className="size-3.5 shrink-0 text-zinc-600" />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
