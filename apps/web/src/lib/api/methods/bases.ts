// [INPUT]: Web → server base MVP HTTP contracts (scope: workspaceId or personal).
// [OUTPUT]: Typed client methods for bases, records, CSV import/export, audit and confirmations.
// [POS]: Web API client for /api/.../drive/bases/* and /api/base-confirmations/*.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import type {
  BaseAuditEventRecord,
  BaseConfirmationRecord,
  BaseFieldRecord,
  BaseFieldType,
  BasePendingConfirmation,
  BaseRecordRecord,
  BaseTableRecord,
  BaseViewConfig,
  BaseViewRecord,
  DriveFileRecord,
  DrivePermissionRole,
} from '@shared/types'
import { authFetch, request } from '../client'

export interface BaseDetail {
  base: BaseTableRecord
  fields: BaseFieldRecord[]
  views: BaseViewRecord[]
  file: DriveFileRecord
  role: DrivePermissionRole
}

const basesPath = (workspaceId: string | null) =>
  workspaceId
    ? `/api/collab/workspaces/${encodeURIComponent(workspaceId)}/drive/bases`
    : '/api/my/drive/bases'

const filenameFromDisposition = (header: string | null, fallback: string) => {
  if (!header) return fallback
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (encoded?.[1]) {
    try { return decodeURIComponent(encoded[1]) } catch { return fallback }
  }
  return fallback
}

export const baseMethods = {
  listBases: (workspaceId: string | null) =>
    request<{ ok: boolean; bases: BaseTableRecord[] }>(basesPath(workspaceId)),
  createBase: (workspaceId: string | null, payload: {
    title: string
    parentId?: string | null
    fields?: Array<{ key: string; name: string; type: BaseFieldType; required?: boolean }>
  }) =>
    request<{ ok: boolean; base: BaseTableRecord; fields: BaseFieldRecord[]; views: BaseViewRecord[]; file: DriveFileRecord }>(basesPath(workspaceId), {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getBase: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean } & BaseDetail>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}`),
  addBaseField: (workspaceId: string | null, fileId: string, payload: { key: string; name: string; type: BaseFieldType; required?: boolean }) =>
    request<{ ok: boolean; field: BaseFieldRecord }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/fields`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBaseField: (workspaceId: string | null, fileId: string, fieldKey: string, payload: { name?: string; required?: boolean }) =>
    request<{ ok: boolean; field: BaseFieldRecord }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/fields/${encodeURIComponent(fieldKey)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    ),
  deleteBaseField: (workspaceId: string | null, fileId: string, fieldKey: string) =>
    request<{ ok: boolean; key: string }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/fields/${encodeURIComponent(fieldKey)}`,
      { method: 'DELETE' },
    ),
  createBaseView: (workspaceId: string | null, fileId: string, payload: { name: string; config?: BaseViewConfig }) =>
    request<{ ok: boolean; view: BaseViewRecord }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/views`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  queryBaseRecords: (workspaceId: string | null, fileId: string, payload: {
    page?: number
    pageSize?: number
    viewId?: string
    filter?: BaseViewConfig['filter']
    sort?: BaseViewConfig['sort']
  }) =>
    request<{ ok: boolean; records: BaseRecordRecord[]; total: number; page: number; pageSize: number }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/records/query`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  createBaseRecord: (workspaceId: string | null, fileId: string, values: Record<string, unknown>) =>
    request<{ ok: boolean; record: BaseRecordRecord }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/records`, {
      method: 'POST',
      body: JSON.stringify({ values }),
    }),
  updateBaseRecord: (workspaceId: string | null, fileId: string, recordId: string, patch: Record<string, unknown>, expectedVersion?: number) =>
    request<{ ok: boolean; record: BaseRecordRecord }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/records/${encodeURIComponent(recordId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ patch, ...(expectedVersion !== undefined ? { expectedVersion } : {}) }),
      },
    ),
  deleteBaseRecord: (workspaceId: string | null, fileId: string, recordId: string) =>
    request<{ ok: boolean; status: string; recordId?: string }>(
      `${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/records/${encodeURIComponent(recordId)}/delete`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  renameBase: (workspaceId: string | null, fileId: string, name: string) =>
    request<{ ok: boolean; file: DriveFileRecord }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/rename`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),
  importBaseCsv: (workspaceId: string | null, fileId: string, contentBase64: string) =>
    request<{ ok: boolean; created: number }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/import`, {
      method: 'POST',
      body: JSON.stringify({ contentBase64 }),
    }),
  exportBaseCsv: async (workspaceId: string | null, fileId: string): Promise<{ blob: Blob; filename: string }> => {
    const response = await authFetch(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/export`)
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(text || `导出失败（${response.status}）`)
    }
    const blob = await response.blob()
    return { blob, filename: filenameFromDisposition(response.headers.get('Content-Disposition'), 'base.csv') }
  },
  listBaseAudit: (workspaceId: string | null, fileId: string, limit = 100) =>
    request<{ ok: boolean; events: BaseAuditEventRecord[] }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/audit?limit=${limit}`),
  listBaseConfirmations: (workspaceId: string | null, fileId: string) =>
    request<{ ok: boolean; confirmations: BaseConfirmationRecord[] }>(`${basesPath(workspaceId)}/${encodeURIComponent(fileId)}/confirmations`),
  listPendingBaseConfirmations: (workspaceId: string | null) =>
    request<{ ok: boolean; confirmations: BasePendingConfirmation[] }>(`${basesPath(workspaceId)}/confirmations`),
  decideBaseConfirmation: (confirmationId: string, decision: 'approve' | 'reject') =>
    request<{ ok: boolean; confirmation: BaseConfirmationRecord }>(`/api/base-confirmations/${encodeURIComponent(confirmationId)}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
}
