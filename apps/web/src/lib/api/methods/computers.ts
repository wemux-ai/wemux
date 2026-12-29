/**
 * [INPUT]: Owner-authenticated Computer registry, desktop session, and audit HTTP contracts.
 * [OUTPUT]: Typed web client methods for /api/computers/* and desktop viewer token lifecycle.
 * [POS]: Web API client slice for My Computers and remote desktop sessions.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  BotComputerBindingSummary,
  BotComputerPermissionsPatch,
  ComputerAccessPolicyPatch,
  ComputerApprovalCodeRotateResponse,
  ComputerApprovalRequest,
  ComputerAuditListResponse,
  ComputerBotBindingDto,
  ComputerBotBindingCreateRequest,
  ComputerDesktopClientKind,
  ComputerDesktopSessionJoinResponse,
  ComputerDesktopSessionTokenResponse,
  ComputerDto,
  ComputerEnrollmentRequest,
  ComputerEnrollmentResponse,
  ComputerEventWsSnapshotMessage,
  ComputerPendingApprovalListResponse,
} from '@shared/types'
import { request } from '../client'

export interface ComputerDesktopSessionCreatePayload {
  clientDeviceId?: string
  clientLabel?: string
  clientKind?: ComputerDesktopClientKind
  preferredCodec?: 'h264' | 'jpeg'
}

export interface ComputerUpdatePayload {
  name?: string
  accessPolicy?: ComputerAccessPolicyPatch
}

const computerPath = (computerId: string) => `/api/computers/${encodeURIComponent(computerId)}`
const viewerPath = (computerId: string, sessionId: string, viewerId: string) =>
  `${computerPath(computerId)}/desktop-sessions/${encodeURIComponent(sessionId)}/viewers/${encodeURIComponent(viewerId)}`

export const computersMethods = {
  listComputers: () => request<{ computers: ComputerDto[] }>('/api/computers'),

  getComputer: (computerId: string) => request<ComputerDto>(computerPath(computerId)),

  createComputerEnrollment: (payload: ComputerEnrollmentRequest = {}) =>
    request<ComputerEnrollmentResponse>('/api/computers/enrollments', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  approveComputer: (computerId: string, payload: ComputerApprovalRequest) =>
    request<ComputerDto>(`${computerPath(computerId)}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rejectComputer: (computerId: string, payload: { reason?: string } = {}) =>
    request<ComputerDto>(`${computerPath(computerId)}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateComputer: (computerId: string, payload: ComputerUpdatePayload) =>
    request<ComputerDto>(computerPath(computerId), {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  revokeComputer: (computerId: string, payload: { reason?: string } = {}) =>
    request<ComputerDto>(`${computerPath(computerId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createComputerDesktopSession: (computerId: string, payload: ComputerDesktopSessionCreatePayload = {}) =>
    request<ComputerDesktopSessionJoinResponse>(`${computerPath(computerId)}/desktop-sessions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rotateComputerDesktopViewerToken: (computerId: string, sessionId: string, viewerId: string) =>
    request<ComputerDesktopSessionTokenResponse>(`${viewerPath(computerId, sessionId, viewerId)}/token`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  leaveComputerDesktopViewer: (computerId: string, sessionId: string, viewerId: string) =>
    request<{ ok: true }>(viewerPath(computerId, sessionId, viewerId), {
      method: 'DELETE',
    }),

  endComputerDesktopSession: (computerId: string, sessionId: string) =>
    request<{ ok: true }>(`${computerPath(computerId)}/desktop-sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),

  listComputerBindings: (computerId: string, includeRevoked = false) =>
    request<{ bindings: ComputerBotBindingDto[] }>(
      `${computerPath(computerId)}/bindings${includeRevoked ? '?includeRevoked=1' : ''}`,
    ),

  createComputerBinding: (computerId: string, payload: ComputerBotBindingCreateRequest) =>
    request<ComputerBotBindingDto>(`${computerPath(computerId)}/bindings`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateComputerBinding: (
    computerId: string,
    bindingId: string,
    payload: { permissions?: BotComputerPermissionsPatch; status?: 'active' | 'suspended' },
  ) =>
    request<ComputerBotBindingDto>(`${computerPath(computerId)}/bot-bindings/${encodeURIComponent(bindingId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteComputerBinding: (computerId: string, bindingId: string, payload: { reason?: string } = {}) =>
    request<{ ok: true; bindingId: string; agentId: string }>(
      `${computerPath(computerId)}/bindings/${encodeURIComponent(bindingId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify(payload),
      },
    ),

  getBotComputer: (botId: string) =>
    request<BotComputerBindingSummary>(`/api/bots/${encodeURIComponent(botId)}/computer`),

  listComputerApprovals: (computerId: string) =>
    request<ComputerPendingApprovalListResponse>(`${computerPath(computerId)}/approvals`),

  respondComputerApproval: (computerId: string, approvalId: string, decision: 'approve' | 'reject') =>
    request<{ ok: true; approvalId: string; decision: 'approve' | 'reject' }>(
      `${computerPath(computerId)}/approvals/${encodeURIComponent(approvalId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    ),

  takeoverComputerControl: (computerId: string) =>
    request<{ ok: true; lease: import('@shared/types').LeaseStateDto; holder?: import('@shared/types').LeaseHolderDto }>(
      `${computerPath(computerId)}/control/takeover`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ),

  releaseComputerControl: (computerId: string) =>
    request<{ ok: boolean; released: boolean }>(`${computerPath(computerId)}/control/release`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getRecentComputerEvents: (computerId: string, limit = 40) =>
    request<{ events: import('@shared/types').ComputerActionEvent[]; lease: import('@shared/types').LeaseStateDto }>(
      `${computerPath(computerId)}/events/recent?limit=${limit}`,
    ),

  listComputerAudit: (computerId: string, params: { limit?: number; cursor?: string } = {}) => {
    const search = new URLSearchParams()
    if (typeof params.limit === 'number') {
      search.set('limit', String(params.limit))
    }
    if (params.cursor) {
      search.set('cursor', params.cursor)
    }
    const suffix = search.toString() ? `?${search.toString()}` : ''
    return request<ComputerAuditListResponse>(`${computerPath(computerId)}/audit${suffix}`)
  },
}

export type { ComputerApprovalCodeRotateResponse }
