/**
 * [INPUT]: Owner-authenticated Computer registry, desktop session, and audit HTTP contracts.
 * [OUTPUT]: Typed web client methods for /api/computers/* and desktop viewer token lifecycle.
 * [POS]: Web API client slice for My Computers and remote desktop sessions.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type {
  ComputerAccessPolicyPatch,
  ComputerApprovalCodeRotateResponse,
  ComputerApprovalRequest,
  ComputerAuditListResponse,
  ComputerDesktopClientKind,
  ComputerDesktopSessionJoinResponse,
  ComputerDesktopSessionTokenResponse,
  ComputerDto,
  ComputerEnrollmentRequest,
  ComputerEnrollmentResponse,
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
