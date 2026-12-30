// [INPUT]: Managed-cloud usage API payloads, including optional freeTrial quota from hosted backends.
// [OUTPUT]: Display quota hours/percent and loading/error panel state without treating null as zero usage.
// [POS]: Pure web helpers for the `/execution` official cloud node usage card.
// [PROTOCOL]: Update this header when exported contracts change, then check AGENTS.md.
import type { ManagedCloudFreeTrialQuota, ManagedCloudUsageResponse } from './api'

export type { ManagedCloudFreeTrialQuota }

export type ManagedCloudUsageQuotaDisplay = {
  source: 'freeTrial' | 'summary'
  usedComputeHours: number
  remainingComputeHours: number
  includedComputeHours: number
  usagePercent: number
}

export type ManagedCloudPanelLoadState = 'loading' | 'error' | 'ready' | 'unavailable'

const toFiniteNumber = (value: unknown) => (
  typeof value === 'number' && Number.isFinite(value) ? value : undefined
)

export const isManagedCloudFreeTrialApplicable = (
  freeTrial?: ManagedCloudFreeTrialQuota | null,
) => {
  if (!freeTrial || freeTrial.applicable === false) {
    return false
  }

  return [
    freeTrial.limitSeconds,
    freeTrial.limitMinutes,
    freeTrial.usedSeconds,
    freeTrial.usedMinutes,
    freeTrial.remainingSeconds,
    freeTrial.remainingMinutes,
  ].some((value) => typeof value === 'number' && Number.isFinite(value))
}

export const resolveManagedCloudUsageQuota = (
  usage?: (ManagedCloudUsageResponse & { freeTrial?: ManagedCloudFreeTrialQuota | null }) | null,
): ManagedCloudUsageQuotaDisplay | null => {
  const freeTrial = usage?.freeTrial
  if (isManagedCloudFreeTrialApplicable(freeTrial) && freeTrial) {
    const usedSeconds = toFiniteNumber(freeTrial.usedSeconds)
      ?? ((toFiniteNumber(freeTrial.usedMinutes) ?? 0) * 60)
    const limitSeconds = toFiniteNumber(freeTrial.limitSeconds)
      ?? ((toFiniteNumber(freeTrial.limitMinutes) ?? 0) * 60)
    const remainingMinutes = toFiniteNumber(freeTrial.remainingMinutes)
    const remainingSeconds = toFiniteNumber(freeTrial.remainingSeconds)
      ?? (remainingMinutes != null
        ? remainingMinutes * 60
        : Math.max(limitSeconds - usedSeconds, 0))
    const usedComputeHours = usedSeconds / 3600
    const remainingComputeHours = remainingSeconds / 3600
    const includedComputeHours = limitSeconds / 3600
    const usagePercent = includedComputeHours > 0
      ? Math.min(100, Math.round((usedComputeHours / includedComputeHours) * 100))
      : 0

    return {
      source: 'freeTrial',
      usedComputeHours,
      remainingComputeHours,
      includedComputeHours,
      usagePercent,
    }
  }

  const summary = usage?.summary
  if (!summary) {
    return null
  }

  const includedComputeHours = summary.includedComputeHours ?? 0
  const usedComputeHours = summary.usedComputeHours ?? 0
  const remainingComputeHours = summary.remainingComputeHours ?? 0
  const usagePercent = includedComputeHours > 0
    ? Math.min(100, Math.round((usedComputeHours / includedComputeHours) * 100))
    : (summary.usagePercent ?? 0)

  return {
    source: 'summary',
    usedComputeHours,
    remainingComputeHours,
    includedComputeHours,
    usagePercent,
  }
}

export const resolveManagedCloudPanelLoadState = (params: {
  loading?: boolean
  error?: boolean
  hasValue: boolean
}): ManagedCloudPanelLoadState => {
  if (params.hasValue) {
    return 'ready'
  }
  if (params.error) {
    return 'error'
  }
  if (params.loading) {
    return 'loading'
  }
  return 'unavailable'
}
