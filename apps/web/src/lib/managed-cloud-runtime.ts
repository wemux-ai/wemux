// [INPUT]: Managed-cloud runtime API responses and HTTP error objects from the web API client.
// [OUTPUT]: Normalized runtime status, including a clean disabled fallback for OSS 404/403.
// [POS]: Web helper that decides managed-cloud availability from the live backend, not from host flags.
// [PROTOCOL]: Update this header when exported contracts change, then check AGENTS.md.
import type { ManagedCloudRuntimeStatus } from './api'

export const MANAGED_CLOUD_DISABLED_RUNTIME: ManagedCloudRuntimeStatus = {
  providerName: 'disabled',
  isolationMode: 'disabled',
  hostMode: 'none',
  available: false,
  poolSize: 0,
  target: '',
  message: '',
}

export const readHttpErrorStatus = (error: unknown) => {
  if (!error || typeof error !== 'object') {
    return undefined
  }

  const status = (error as { status?: unknown }).status
  return typeof status === 'number' ? status : undefined
}

export const isManagedCloudRuntimeDisabledError = (error: unknown) => {
  const status = readHttpErrorStatus(error)
  return status === 404 || status === 403
}

export const loadManagedCloudRuntimeStatus = async (
  fetchRuntime: () => Promise<{ runtime?: ManagedCloudRuntimeStatus | null } | null>,
): Promise<ManagedCloudRuntimeStatus> => {
  try {
    const response = await fetchRuntime()
    return response?.runtime ?? MANAGED_CLOUD_DISABLED_RUNTIME
  } catch (error) {
    if (isManagedCloudRuntimeDisabledError(error)) {
      return MANAGED_CLOUD_DISABLED_RUNTIME
    }
    throw error
  }
}

export const loadManagedCloudRuntimeForClient = async (params: {
  enabled: boolean
  fetchRuntime: () => Promise<{ runtime?: ManagedCloudRuntimeStatus | null } | null>
}): Promise<ManagedCloudRuntimeStatus | null> => {
  if (!params.enabled) {
    return null
  }

  return loadManagedCloudRuntimeStatus(params.fetchRuntime)
}
