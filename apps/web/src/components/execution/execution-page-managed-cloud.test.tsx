import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ManagedCloudRuntimeStatus, ManagedCloudUsageResponse } from '../../lib/api'
import { ManagedCloudOverviewPanel } from './managed-cloud-overview-panel'

const availableRuntime: ManagedCloudRuntimeStatus = {
  providerName: 'docker-cli',
  isolationMode: 'container',
  hostMode: 'control-plane-host',
  available: true,
  poolSize: 1,
  target: '',
  message: '',
}

const freeTrialUsage: ManagedCloudUsageResponse = {
  summary: {
    plan: 'free',
    includedComputeHours: 2,
    usedComputeHours: 0,
    remainingComputeHours: 2,
    overageComputeHours: 0,
    computeHourPriceUsd: 0.2,
    estimatedProviderCostUsd: 0,
    grossMarginUsd: 0,
    grossMarginPercent: 0,
    includedCreditUsd: 0.4,
    usedUsd: 0,
    remainingUsd: 0.4,
    overageUsd: 0,
    usagePercent: 0,
    softLimitExceeded: false,
    message: '',
  },
  records: [],
  freeTrial: {
    applicable: true,
    exhausted: false,
    limitMinutes: 120,
    usedMinutes: 30,
    remainingMinutes: 90,
    usedSeconds: 1800,
    limitSeconds: 7200,
  },
}

const paidSummaryUsage: ManagedCloudUsageResponse = {
  summary: {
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
  },
  records: [],
  freeTrial: {
    applicable: false,
    exhausted: false,
    limitMinutes: 120,
    usedMinutes: 30,
    remainingMinutes: 90,
    usedSeconds: 1800,
    limitSeconds: 7200,
  },
}

const renderPanel = (overrides: Partial<Parameters<typeof ManagedCloudOverviewPanel>[0]> = {}) => {
  return renderToStaticMarkup(
    <ManagedCloudOverviewPanel
      executors={[]}
      managedCloudRuntime={null}
      managedCloudUsage={null}
      busy={false}
      onStartManagedCloudExecutor={async () => {}}
      {...overrides}
    />,
  )
}

test('managed cloud loading state does not render fake unavailable or 0.0h quota', () => {
  const html = renderPanel({
    managedCloudRuntimeLoading: true,
    managedCloudUsageLoading: true,
  })

  assert.match(html, /加载中\.\.\.|Loading\.\.\./)
  assert.doesNotMatch(html, /官方云节点运行时当前不可用|Managed cloud runtime currently unavailable/)
  assert.doesNotMatch(html, />不可用<|>Unavailable</)
  assert.doesNotMatch(html, />0\.0h</)
  assert.doesNotMatch(html, /剩余 0\.0h|0\.0h remaining/)
})

test('managed cloud error state shows retry instead of fake unavailable or 0.0h quota', () => {
  const html = renderPanel({
    managedCloudRuntimeError: true,
    managedCloudUsageError: true,
  })

  assert.match(html, /—/)
  assert.match(html, /重试|Retry/)
  assert.doesNotMatch(html, /官方云节点运行时当前不可用|Managed cloud runtime currently unavailable/)
  assert.doesNotMatch(html, />不可用<|>Unavailable</)
  assert.doesNotMatch(html, />0\.0h</)
})

test('available runtime and freeTrial quota render live values', () => {
  const html = renderPanel({
    managedCloudRuntime: availableRuntime,
    managedCloudUsage: freeTrialUsage,
    executors: [{
      executorId: 'managed-cloud-1',
      machineId: 'managed-cloud-1',
      machineName: 'Hosted Cloud',
      name: '官方云节点',
      ownerUserId: 'user-1',
      visibility: 'private',
      status: 'online',
      workspaceRoot: '',
      maxConcurrency: 2,
      capabilities: [],
      labels: [],
      createdAt: '2026-12-30T00:00:00.000Z',
      lastSeenAt: '2026-12-30T00:00:00.000Z',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
    }],
  })

  assert.match(html, /官方云节点运行时可用|Managed cloud runtime available/)
  assert.match(html, /已就绪|Ready/)
  assert.match(html, />0\.5h</)
  assert.match(html, /剩余 1\.5h|1\.5h remaining/)
  assert.match(html, /25%/)
})

test('paid usage falls back to summary quota instead of freeTrial hours', () => {
  const html = renderPanel({
    managedCloudRuntime: availableRuntime,
    managedCloudUsage: paidSummaryUsage,
  })

  assert.match(html, />12\.0h</)
  assert.match(html, /剩余 48\.0h|48\.0h remaining/)
  assert.match(html, /20%/)
  assert.doesNotMatch(html, />0\.5h</)
})
