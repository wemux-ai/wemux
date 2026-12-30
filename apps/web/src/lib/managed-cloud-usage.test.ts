import assert from 'node:assert/strict'
import test from 'node:test'
import type { ManagedCloudUsageResponse, ManagedCloudUsageSummary } from './api'
import {
  resolveManagedCloudPanelLoadState,
  resolveManagedCloudUsageQuota,
} from './managed-cloud-usage'

const summary = (overrides: Partial<ManagedCloudUsageSummary> = {}): ManagedCloudUsageSummary => ({
  plan: 'pro',
  includedComputeHours: 60,
  usedComputeHours: 12,
  remainingComputeHours: 48,
  overageComputeHours: 0,
  computeHourPriceUsd: 0.2,
  estimatedProviderCostUsd: 0,
  grossMarginUsd: 0,
  grossMarginPercent: 0,
  includedCreditUsd: 12,
  usedUsd: 2.4,
  remainingUsd: 9.6,
  overageUsd: 0,
  usagePercent: 20,
  softLimitExceeded: false,
  message: '',
  ...overrides,
})

const usage = (overrides: Partial<ManagedCloudUsageResponse> = {}): ManagedCloudUsageResponse => ({
  summary: summary(),
  records: [],
  ...overrides,
})

test('free-tier usage prefers freeTrial quota when present', () => {
  const quota = resolveManagedCloudUsageQuota(usage({
    summary: summary({
      plan: 'free',
      includedComputeHours: 2,
      usedComputeHours: 0,
      remainingComputeHours: 2,
      usagePercent: 0,
    }),
    freeTrial: {
      applicable: true,
      exhausted: false,
      limitMinutes: 120,
      usedMinutes: 30,
      remainingMinutes: 90,
      usedSeconds: 1800,
      limitSeconds: 7200,
    },
  }))

  assert.equal(quota?.source, 'freeTrial')
  assert.equal(quota?.usedComputeHours, 0.5)
  assert.equal(quota?.remainingComputeHours, 1.5)
  assert.equal(quota?.includedComputeHours, 2)
  assert.equal(quota?.usagePercent, 25)
})

test('paid users and older backends fall back to summary quota', () => {
  const paid = resolveManagedCloudUsageQuota(usage({
    freeTrial: {
      applicable: false,
      exhausted: false,
      limitMinutes: 120,
      usedMinutes: 30,
      remainingMinutes: 90,
      usedSeconds: 1800,
      limitSeconds: 7200,
    },
  }))
  assert.equal(paid?.source, 'summary')
  assert.equal(paid?.usedComputeHours, 12)
  assert.equal(paid?.remainingComputeHours, 48)
  assert.equal(paid?.usagePercent, 20)

  const legacy = resolveManagedCloudUsageQuota(usage())
  assert.equal(legacy?.source, 'summary')
  assert.equal(legacy?.includedComputeHours, 60)
})

test('null usage does not resolve to a fake zero quota', () => {
  assert.equal(resolveManagedCloudUsageQuota(null), null)
  assert.equal(resolveManagedCloudPanelLoadState({
    loading: true,
    error: false,
    hasValue: false,
  }), 'loading')
  assert.equal(resolveManagedCloudPanelLoadState({
    loading: false,
    error: true,
    hasValue: false,
  }), 'error')
  assert.equal(resolveManagedCloudPanelLoadState({
    loading: false,
    error: false,
    hasValue: false,
  }), 'unavailable')
})
