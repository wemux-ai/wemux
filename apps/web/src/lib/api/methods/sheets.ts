// [INPUT]: Web → server sheet MVP HTTP contracts (scope: workspaceId or personal).
// [OUTPUT]: Typed client methods for sheets, snapshots, import/export, versions, audit and confirmations.
// [POS]: Web API client for /api/.../drive/sheets/* and /api/sheet-confirmations/*.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type {
  BaseSheetSnapshotRecord,
  DriveFileRecord,
  DrivePermissionRole,
  SheetAuditEventRecord,
  SheetConfirmationRecord,
  SheetModel,
  SheetPendingConfirmation,
  SheetSummary,
  SheetVersionMeta,
} from '@shared/types'
import { authFetch, request } from '../client'

export interface SheetDetail {
  file: DriveFileRecord
  role: DrivePermissionRole
  snapshot: BaseSheetSnapshotRecord | null
}

const sheetsBase = (workspaceId: string | null) =>
  workspaceId
    ? `/api/collab/workspaces/${encodeURIComponent(workspaceId)}/drive/sheets`
    : '/api/my/drive/sheets'

const filenameFromDisposition = (header: string | null, fallback: string) => {
  if (!header) return fallback
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (encoded?.[1]) {
    try { return decodeURIComponent(encoded[1]) } catch { return fallback }
  }
  return fallback
}

export const sheetMethods = {
  listSheets: (workspaceId: string | null) =>
    request<{ ok: boolean; sheets: SheetSummary[] }>(sheetsBase(workspaceId)),
  createSheet: (workspaceId: string | null, payload: { title: string; parentId?: string | null; models?: SheetModel[] }) =>
    request<{ ok: boolean; file: DriveFileRecord; snapshot: BaseSheetSnapshotRecord; role: 'owner' }>(sheetsBase(workspaceId), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSheet: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean } & SheetDetail>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}`),
  saveSheetSnapshot: (workspaceId: string | null, fileId: string, payload: { snapshot: Record<string, unknown>; expectedVersion?: number }) =>
    request<{ ok: boolean; snapshot: BaseSheetSnapshotRecord }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/snapshot`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  importSheet: (workspaceId: string | null, fileId: string, payload: { format: 'csv' | 'xlsx'; contentBase64: string; expectedVersion?: number }) =>
    request<{ ok: boolean; snapshot: BaseSheetSnapshotRecord }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/import`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportSheet: async (workspaceId: string | null, fileId: string, format: 'csv' | 'xlsx', version?: number): Promise<{ blob: Blob; filename: string }> => {
    const response = await authFetch(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/export?format=${format}${version !== undefined ? `&version=${version}` : ''}`)
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(text || `导出失败（${response.status}）`)
    }
    const blob = await response.blob()
    return { blob, filename: filenameFromDisposition(response.headers.get('Content-Disposition'), `sheet.${format}`) }
  },
  renameSheet: (workspaceId: string | null, fileId: string, name: string) =>
    request<{ ok: boolean; file: DriveFileRecord }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),
  moveSheet: (workspaceId: string | null, fileId: string, parentId: string | null) =>
    request<{ ok: boolean; file: DriveFileRecord }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/move`, {
      method: 'PUT',
      body: JSON.stringify({ parentId }),
    }),
  deleteSheet: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; status: string }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}`, { method: 'DELETE' }),
  listSheetVersions: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; versions: SheetVersionMeta[] }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/versions`),
  restoreSheetVersion: (workspaceId: string | null, fileId: string, version: number) =>
    request<{ ok: boolean; snapshot: BaseSheetSnapshotRecord; restoredFrom: number }>(
      `${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/versions/${version}/restore`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  listSheetAudit: (workspaceId: string | null, fileId: string, limit = 100) =>
    request<{ ok: boolean; events: SheetAuditEventRecord[] }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/audit?limit=${limit}`),
  listSheetConfirmations: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; confirmations: SheetConfirmationRecord[] }>(`${sheetsBase(workspaceId)}/${encodeURIComponent(fileId)}/confirmations`),
  listPendingSheetConfirmations: (workspaceId: string | null) =>
    request<{ ok: boolean; confirmations: SheetPendingConfirmation[] }>(`${sheetsBase(workspaceId)}/confirmations`),
  decideSheetConfirmation: (confirmationId: string, decision: 'approve' | 'reject') =>
    request<{ ok: boolean; confirmation: SheetConfirmationRecord }>(`/api/sheet-confirmations/${encodeURIComponent(confirmationId)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
}
