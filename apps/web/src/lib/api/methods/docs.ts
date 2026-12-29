// [INPUT]: Web → server docs MVP HTTP contracts (scope: workspaceId or personal).
// [OUTPUT]: Typed client methods for collaborative documents, versions, export, audit and confirmation decisions.
// [POS]: Web API client for /api/collab/workspaces/:workspaceId/drive/docs/*, /api/my/drive/docs/* and /api/doc-confirmations/*.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type { DocAuditEventRecord, DocBlockInput, DocContent, DocPendingConfirmation, DocVersionRecord, DocConfirmationRecord, DriveFileRecord, DrivePermissionRole } from '@shared/types'
import { authFetch, request } from '../client'

export interface DocSummary {
  id: string
  name: string
  workspaceId: string | null
  parentId: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
  version: number
}

export interface DocDetail {
  file: DriveFileRecord
  role: DrivePermissionRole
  content: DocContent
}

const docsBase = (workspaceId: string | null) =>
  workspaceId
    ? `/api/collab/workspaces/${encodeURIComponent(workspaceId)}/drive/docs`
    : '/api/my/drive/docs'

export const docMethods = {
  listDocs: (workspaceId: string | null) =>
    request<{ ok: boolean; docs: DocSummary[] }>(docsBase(workspaceId)),
  createDoc: (workspaceId: string | null, payload: { title: string; blocks?: DocBlockInput[]; parentId?: string | null }) =>
    request<{ ok: boolean; file: DriveFileRecord; content: DocContent; role: 'owner' }>(docsBase(workspaceId), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getDoc: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean } & DocDetail>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}`),
  renameDoc: (workspaceId: string | null, fileId: string, name: string) =>
    request<{ ok: boolean; file: DriveFileRecord }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),
  moveDoc: (workspaceId: string | null, fileId: string, parentId: string | null) =>
    request<{ ok: boolean; file: DriveFileRecord }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/move`, {
      method: 'PUT',
      body: JSON.stringify({ parentId }),
    }),
  deleteDoc: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; status: string }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}`, { method: 'DELETE' }),
  exportDoc: async (workspaceId: string | null, fileId: string, format: 'md' | 'txt' = 'md', version?: number): Promise<string> => {
    const params = new URLSearchParams({ format })
    if (version !== undefined) params.set('version', String(version))
    const response = await authFetch(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/export?${params.toString()}`)
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(text || `导出失败（${response.status}）`)
    }
    return response.text()
  },
  listDocVersions: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; versions: DocVersionRecord[] }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/versions`),
  saveDocVersion: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; version: DocVersionRecord }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/versions`, { method: 'POST' }),
  restoreDocVersion: (workspaceId: string | null, fileId: string, version: number) =>
    request<{ ok: boolean; version: number; restoredFrom: number; content: DocContent }>(
      `${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/versions/${version}/restore`,
      { method: 'POST' },
    ),
  listDocAudit: (workspaceId: string | null, fileId: string, limit = 100) =>
    request<{ ok: boolean; events: DocAuditEventRecord[] }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/audit?limit=${limit}`),
  listDocConfirmations: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; confirmations: DocConfirmationRecord[] }>(`${docsBase(workspaceId)}/${encodeURIComponent(fileId)}/confirmations`),
  listPendingDocConfirmations: (workspaceId: string | null) =>
    request<{ ok: boolean; confirmations: DocPendingConfirmation[] }>(`${docsBase(workspaceId)}/confirmations`),
  decideDocConfirmation: (confirmationId: string, decision: 'approve' | 'reject') =>
    request<{ ok: boolean; confirmation: DocConfirmationRecord }>(`/api/doc-confirmations/${encodeURIComponent(confirmationId)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
}
