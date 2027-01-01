/**
 * [INPUT]: Web Composio Connect requests.
 * [OUTPUT]: Typed safe status/authorize/refresh/disconnect API methods (no tokens cross this boundary).
 * [POS]: Web HTTP client methods for Composio Connect.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type {
  ComposioConnectUrlResponse,
  ComposioConnectionSummary,
  ComposioDisconnectResponse,
  ComposioRefreshResponse,
} from '@shared/composio'
import { request } from '../client'

export const composioMethods = {
  getComposioStatus: () =>
    request<{ ok: true; status: ComposioConnectionSummary }>('/api/composio/status'),
  connectComposio: (returnTo?: string) =>
    request<ComposioConnectUrlResponse>('/api/composio/connect', {
      method: 'POST',
      body: JSON.stringify({ returnTo }),
    }),
  refreshComposio: () =>
    request<ComposioRefreshResponse>('/api/composio/refresh', { method: 'POST' }),
  disconnectComposio: () =>
    request<ComposioDisconnectResponse>('/api/composio/connection', { method: 'DELETE' }),
}
