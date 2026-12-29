// [INPUT]: 文档评论与人工审批 API 请求载荷
// [OUTPUT]: 文档评论/审批 HTTP 方法（/api/documents/:fileId/*、/api/document-approvals/*）
// [POS]: Web 控制面文档协作客户端
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type {
  DocumentApprovalView,
  DocumentCommentRecord,
} from '@shared/types'
import { request } from '../client'

export const documentMethods = {
  listDocumentComments: (fileId: string) =>
    request<{ comments: DocumentCommentRecord[] }>(`/api/documents/${encodeURIComponent(fileId)}/comments`),
  addDocumentComment: (fileId: string, content: string) =>
    request<{ comment: DocumentCommentRecord }>(`/api/documents/${encodeURIComponent(fileId)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),
  listDocumentApprovalsForFile: (fileId: string) =>
    request<{ approvals: DocumentApprovalView[] }>(`/api/documents/${encodeURIComponent(fileId)}/approvals`),
  listMyDocumentApprovals: () =>
    request<{ approvals: DocumentApprovalView[] }>('/api/document-approvals/mine'),
  createDocumentApproval: (fileId: string, payload: { title?: string; note?: string; approverId: string }) =>
    request<{ approval: DocumentApprovalView }>(`/api/documents/${encodeURIComponent(fileId)}/approvals`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  respondDocumentApproval: (approvalId: string, payload: { decision: 'approve' | 'reject'; comment?: string }) =>
    request<{ ok: boolean; approval: DocumentApprovalView; message?: string }>(
      `/api/document-approvals/${encodeURIComponent(approvalId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
}
