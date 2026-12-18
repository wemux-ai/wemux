// [INPUT]: Enrollment exchange request, executor token, and control-plane cloud URL.
// [OUTPUT]: Computer enrollment/approval-code rotation/self-unpair HTTP calls.
// [POS]: Worker control-plane client for the Computer registry and approval loop (P1.1).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type {
  ComputerApprovalCodeRotateResponse,
  ComputerEnrollExchangeRequest,
  ComputerEnrollExchangeResponse,
} from '@shared/types'
import { trimTrailingSlash } from './cloud-url'
import { requestJson } from './request-json'

export const enrollComputerWithControlPlane = async (
  request: ComputerEnrollExchangeRequest,
  cloudUrl: string,
) => {
  return requestJson<ComputerEnrollExchangeResponse>({
    url: `${trimTrailingSlash(cloudUrl)}/api/control-plane/executors/enroll`,
    method: 'POST',
    body: request,
    errorMessage: 'Computer enrollment failed.',
  })
}

export const rotateComputerApprovalCodeWithControlPlane = async (
  executorToken: string,
  cloudUrl: string,
) => {
  return requestJson<ComputerApprovalCodeRotateResponse>({
    url: `${trimTrailingSlash(cloudUrl)}/api/control-plane/executors/approval-code/rotate`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${executorToken}`,
    },
    body: {},
    errorMessage: 'Approval code rotation failed.',
  })
}

export const unpairComputerFromControlPlane = async (
  executorToken: string,
  cloudUrl: string,
) => {
  return requestJson<{ ok: boolean }>({
    url: `${trimTrailingSlash(cloudUrl)}/api/control-plane/executors/host/unpair`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${executorToken}`,
    },
    body: {},
    errorMessage: 'Computer unpair failed.',
  })
}
