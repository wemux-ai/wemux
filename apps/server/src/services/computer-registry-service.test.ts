import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ControlPlaneToExecutorMessage,
  ExecutorDescriptor,
} from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import {
  createComputerRegistryService,
  generateApprovalCode,
  normalizeApprovalCode,
  type ComputerExecutorAdapter,
  type ComputerRegistryServiceDependencies,
} from './computer-registry-service'

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'executor-1',
  machineId: 'machine-1',
  machineName: 'mac-mini',
  name: 'My Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'paired',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution', 'git-operations'],
  labels: [],
  createdAt: '2026-12-18T00:00:00.000Z',
  lastSeenAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

type FakeExecutors = ComputerExecutorAdapter & {
  executors: Map<string, ExecutorDescriptor>
  sent: Array<{ executorId: string; message: ControlPlaneToExecutorMessage }>
  provisionCalls: Array<Parameters<ComputerExecutorAdapter['provisionExecutor']>[0]>
  tokens: Map<string, string>
  setStatus(executorId: string, status: ExecutorDescriptor['status']): void
  hasToken(token: string): boolean
}

const createFakeExecutors = (): FakeExecutors => {
  const executors = new Map<string, ExecutorDescriptor>()
  const tokens = new Map<string, string>()
  const sent: Array<{ executorId: string; message: ControlPlaneToExecutorMessage }> = []
  const provisionCalls: Array<Parameters<ComputerExecutorAdapter['provisionExecutor']>[0]> = []
  let sequence = 0

  const adapter: FakeExecutors = {
    executors,
    sent,
    provisionCalls,
    tokens,
    setStatus(executorId, status) {
      const current = executors.get(executorId)
      if (current) {
        executors.set(executorId, { ...current, status })
      }
    },
    hasToken(token) {
      return [...tokens.values()].includes(token)
    },
    async provisionExecutor(params) {
      provisionCalls.push(params)
      const reused = [...executors.values()].find((executor) => (
        executor.ownerUserId === params.ownerUserId && executor.machineId === params.machineId
      ))
      const executorId = reused?.executorId ?? `executor-${++sequence}`
      const token = `token-${executorId}`
      const next = createExecutor({
        executorId,
        machineId: params.machineId,
        machineName: params.machineName,
        name: params.label?.trim() || params.name.trim() || params.machineName,
        ownerUserId: params.ownerUserId,
        teamId: params.teamId,
        workspaceIds: params.workspaceIds,
        visibility: params.visibility,
        status: 'paired',
        capabilities: params.capabilities,
        labels: params.labels,
        platform: params.platform,
        version: params.version,
        createdAt: reused?.createdAt ?? '2026-12-18T00:00:00.000Z',
      })
      executors.set(executorId, next)
      tokens.set(executorId, token)
      return {
        ok: true as const,
        executorId,
        executorToken: token,
        executor: next,
        reused: Boolean(reused),
      }
    },
    getExecutor(executorId) {
      return executors.get(executorId) ?? null
    },
    deleteExecutor(executorId) {
      const existing = executors.get(executorId) ?? null
      executors.delete(executorId)
      tokens.delete(executorId)
      return existing
    },
    sendMessage(executorId, message) {
      sent.push({ executorId, message })
      return true
    },
  }
  return adapter
}

let clockValue = '2026-12-18T00:00:00.000Z'
let idSequence = 0

const advanceClock = (ms: number) => {
  clockValue = new Date(Date.parse(clockValue) + ms).toISOString()
}

const createServiceHarness = (overrides: Partial<ComputerRegistryServiceDependencies> = {}) => {
  clockValue = '2026-12-18T00:00:00.000Z'
  idSequence = 0
  const { store, state } = createInMemoryComputerStore()
  const executors = createFakeExecutors()
  const service = createComputerRegistryService({
    store,
    executors,
    now: () => clockValue,
    generateId: () => `id-${++idSequence}`,
    generateEnrollmentCode: () => `enroll-${++idSequence}`,
    generateApprovalCode: () => 'ABCD2345',
    ...overrides,
  })
  return { store, state, executors, service }
}

const enrollComputer = async (
  service: ReturnType<typeof createServiceHarness>['service'],
  userId: string,
  machineId = 'machine-1',
) => {
  const created = await service.createEnrollment(userId, { platform: 'macos', preferredName: 'My Mac' })
  if (!created.ok) {
    throw new Error(created.message)
  }
  const exchanged = await service.exchangeEnrollmentCode({
    enrollmentCode: created.value.code,
    machineId,
    machineName: 'mac-mini',
    name: 'My Mac',
    workspaceRoot: '/tmp/wemux',
    platform: 'macos',
    capabilities: ['code-execution'],
    labels: ['runtime:local'],
  }, { ip: '127.0.0.1' })
  if (!exchanged.ok) {
    throw new Error(exchanged.message)
  }
  return exchanged.value
}

const sampleHostCapabilities = () => ({
  protocolVersion: 'computer-desktop.v1',
  os: { family: 'macos', version: '15.1', arch: 'arm64' },
  screen: {
    available: true,
    permission: 'granted' as const,
    displays: [{ id: 'display-1', width: 2560, height: 1440, scale: 1, primary: true }],
    encoders: ['h264', 'jpeg'] as Array<'h264' | 'jpeg'>,
    maxFps: 30,
  },
  input: {
    available: true,
    permission: 'granted' as const,
    methods: ['pointer', 'keyboard', 'text'] as Array<'pointer' | 'keyboard' | 'text'>,
    secureDesktopUnsupported: false,
  },
  hostVersion: '0.3.131',
})

test('generateApprovalCode uses an unambiguous eight-character alphabet', () => {
  for (let index = 0; index < 20; index += 1) {
    const code = generateApprovalCode()
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/)
    assert.equal(normalizeApprovalCode(code.toLowerCase()).length, 8)
  }
  assert.equal(normalizeApprovalCode(' abcd-2345 '), 'ABCD2345')
})

test('enrollment code exchange is single-use, rejects expired codes, and rate-limits failures', async () => {
  const { service } = createServiceHarness()
  const enrollment = await service.createEnrollment('user-a', { platform: 'macos' })
  if (!enrollment.ok) {
    throw new Error(enrollment.message)
  }
  assert.equal(enrollment.value.expiresAt, '2026-12-18T00:10:00.000Z')

  const request = {
    enrollmentCode: enrollment.value.code,
    machineId: 'machine-1',
    machineName: 'mac-mini',
    name: 'My Mac',
    workspaceRoot: '/tmp/wemux',
  }
  const first = await service.exchangeEnrollmentCode(request, { ip: '127.0.0.1' })
  if (!first.ok) {
    throw new Error(first.message)
  }
  const second = await service.exchangeEnrollmentCode(request, { ip: '127.0.0.1' })
  assert.equal(second.ok, false)
  if (second.ok) {
    return
  }
  assert.equal(second.status, 400)
  assert.equal(second.code, 'enrollment_invalid')
  assert.equal(second.message, '注册码无效或已过期。')
  assert.equal(JSON.stringify(second).includes('user-a'), false)

  const expiredEnrollment = await service.createEnrollment('user-a', {})
  if (!expiredEnrollment.ok) {
    throw new Error(expiredEnrollment.message)
  }
  advanceClock(11 * 60_000)
  const expired = await service.exchangeEnrollmentCode({
    ...request,
    enrollmentCode: expiredEnrollment.value.code,
  }, { clientKey: 'rate-1' })
  assert.equal(expired.ok, false)

  for (let index = 0; index < 5; index += 1) {
    const invalid = await service.exchangeEnrollmentCode({
      ...request,
      enrollmentCode: `wrong-${index}`,
    }, { clientKey: 'rate-2' })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.status, 400)
  }
  const limited = await service.exchangeEnrollmentCode({
    ...request,
    enrollmentCode: 'wrong-last',
  }, { clientKey: 'rate-2' })
  assert.equal(limited.ok, false)
  if (!limited.ok) {
    assert.equal(limited.status, 429)
    assert.equal(limited.code, 'enrollment_rate_limited')
  }

  // Window expires and the limiter recovers.
  advanceClock(11 * 60_000)
  const fresh = await service.createEnrollment('user-b', {})
  if (!fresh.ok) {
    throw new Error(fresh.message)
  }
  const recovered = await service.exchangeEnrollmentCode({
    ...request,
    enrollmentCode: fresh.value.code,
  }, { clientKey: 'rate-2' })
  assert.equal(recovered.ok, true)
})

test('enrollment reuses executor identity per owner+machineId and keeps Computer private', async () => {
  const { service, executors, state } = createServiceHarness()
  const first = await enrollComputer(service, 'user-a', 'machine-1')
  assert.equal(first.computer.approvalStatus, 'pending_approval')
  assert.equal(first.computer.ownerUserId, 'user-a')
  assert.equal(first.approvalCode, 'ABCD2345')
  assert.equal(first.approvalCodeExpiresAt, '2026-12-18T00:10:00.000Z')

  const provisionParams = executors.provisionCalls[0]
  assert.equal(provisionParams.visibility, 'private')
  assert.equal(provisionParams.teamId, undefined)
  assert.deepEqual(provisionParams.workspaceIds, [])

  const second = await enrollComputer(service, 'user-a', 'machine-1')
  assert.equal(second.executorId, first.executorId)
  assert.equal(second.computer.id, first.computer.id)
  const record = await state.computers.get(first.executorId)!
  assert.equal(record.approvalStatus, 'pending_approval')

  const otherOwner = await enrollComputer(service, 'user-b', 'machine-1')
  assert.notEqual(otherOwner.executorId, first.executorId)
  assert.equal(otherOwner.computer.ownerUserId, 'user-b')
  assert.equal(executors.executors.get(otherOwner.executorId)?.ownerUserId, 'user-b')

  const audits = await state.audits
  assert.equal(audits.filter((event) => event.eventType === 'computer.enrolled').length, 3)
})

test('approval code rotation, throttling, owner approval, and sensitive-entry denial', async () => {
  const { service, executors, state } = createServiceHarness({
    generateApprovalCode: (() => {
      let codeIndex = 0
      const codes = ['ABCD2345', 'WXYZ6789']
      return () => codes[codeIndex++ % codes.length]
    })(),
  })
  const enrolled = await enrollComputer(service, 'user-a')
  const computerId = enrolled.executorId
  executors.setStatus(computerId, 'online')

  const pendingDesktop = await service.authorizeDesktopSession('user-a', computerId)
  assert.equal(pendingDesktop.ok, false)
  if (!pendingDesktop.ok) {
    assert.equal(pendingDesktop.status, 403)
    assert.equal(pendingDesktop.code, 'computer_not_approved')
  }

  const rotated = await service.rotateApprovalCode(computerId)
  if (!rotated.ok) {
    throw new Error(rotated.message)
  }
  assert.equal(rotated.value.approvalCode, 'WXYZ6789')
  assert.equal(rotated.value.expiresAt, '2026-12-18T00:10:00.000Z')

  const oldCode = await service.approveComputer('user-a', computerId, { approvalCode: 'ABCD2345' })
  assert.equal(oldCode.ok, false)
  if (!oldCode.ok) {
    assert.equal(oldCode.status, 400)
    assert.equal(oldCode.code, 'approval_code_invalid')
  }
  assert.equal((await state.computers.get(computerId))?.approvalAttempts, 1)

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const wrong = await service.approveComputer('user-a', computerId, { approvalCode: 'BBBBBBBB' })
    assert.equal(wrong.ok, false)
    if (!wrong.ok) {
      assert.equal(wrong.status, 400)
    }
  }
  const fifth = await service.approveComputer('user-a', computerId, { approvalCode: 'BBBBBBBB' })
  assert.equal(fifth.ok, false)
  if (!fifth.ok) {
    assert.equal(fifth.status, 429)
    assert.equal(fifth.code, 'approval_rate_limited')
  }

  const otherUser = await service.approveComputer('user-b', computerId, { approvalCode: 'WXYZ6789' })
  assert.equal(otherUser.ok, false)
  if (!otherUser.ok) {
    assert.equal(otherUser.status, 404)
  }

  advanceClock(11 * 60_000)
  const locked = await service.approveComputer('user-a', computerId, { approvalCode: 'WXYZ6789' })
  assert.equal(locked.ok, false)
  assert.equal(locked.ok ? '' : locked.status, 400)

  const reissued = await service.rotateApprovalCode(computerId)
  if (!reissued.ok) {
    throw new Error(reissued.message)
  }
  assert.equal(reissued.value.approvalCode, 'ABCD2345')

  const approved = await service.approveComputer('user-a', computerId, {
    approvalCode: 'abcd-2345',
  }, { ip: '10.0.0.8', userAgent: 'MacBook' })
  if (!approved.ok) {
    throw new Error(approved.message)
  }
  assert.equal(approved.value.approvalStatus, 'approved')
  assert.deepEqual(approved.value.accessPolicy, { allowRemoteDesktop: true, allowAgentControl: false })
  assert.equal(approved.value.controllable, true)

  const approvalMessage = executors.sent.find((entry) => entry.message.type === 'computer.approval.updated')
  assert.equal(approvalMessage?.message.type, 'computer.approval.updated')
  if (approvalMessage?.message.type === 'computer.approval.updated') {
    assert.equal(approvalMessage.message.approvalStatus, 'approved')
    assert.deepEqual(approvalMessage.message.accessPolicy, { allowRemoteDesktop: true, allowAgentControl: false })
  }

  const authorized = await service.authorizeDesktopSession('user-a', computerId)
  assert.equal(authorized.ok, true)

  const detail = await service.getComputer('user-a', computerId)
  assert.equal(detail.ok, true)
  const otherDetail = await service.getComputer('user-b', computerId)
  assert.equal(otherDetail.ok, false)
  if (!otherDetail.ok) {
    assert.equal(otherDetail.status, 404)
  }

  const audits = await service.listAudit('user-a', computerId, { limit: 50 })
  assert.equal(audits.ok, true)
  if (audits.ok) {
    const events = audits.value.items.map((item) => item.eventType)
    assert.ok(events.includes('computer.enrolled'))
    assert.ok(events.includes('computer.approval_code.rotated'))
    assert.ok(events.includes('computer.approved'))
    const approvedEvent = audits.value.items.find((item) => item.eventType === 'computer.approved')
    assert.equal(approvedEvent?.actorId, 'user-a')
    assert.equal(approvedEvent?.ip, '10.0.0.8')
    assert.equal(approvedEvent?.userAgent, 'MacBook')
    assert.equal(JSON.stringify(approvedEvent).includes('ABCD2345'), false)
  }
})

test('rejected and revoked computers deny sensitive entries and clean up executor/session/lease state', async () => {
  const { service, executors, store, state } = createServiceHarness()
  const rejectedEnroll = await enrollComputer(service, 'user-a', 'machine-reject')
  const rejected = await service.rejectComputer('user-a', rejectedEnroll.executorId, { reason: 'lost device' })
  if (!rejected.ok) {
    throw new Error(rejected.message)
  }
  assert.equal(rejected.value.approvalStatus, 'rejected')
  assert.equal(executors.executors.has(rejectedEnroll.executorId), false)
  assert.equal(executors.sent.some((entry) => entry.message.type === 'executor.unpair'), true)

  const revokedEnroll = await enrollComputer(service, 'user-a', 'machine-revoke')
  const computerId = revokedEnroll.executorId
  executors.setStatus(computerId, 'online')
  const approved = await service.approveComputer('user-a', computerId, { approvalCode: 'ABCD2345' })
  assert.equal(approved.ok, true)

  await store.createDesktopSession({
    id: 'session-1',
    computerId,
    ownerUserId: 'user-a',
    createdByUserId: 'user-a',
    status: 'active',
    transport: 'ws-relay',
    codec: 'h264',
    hostTunnelTokenHash: 'tunnel-hash',
    config: { codec: 'h264', maxFps: 30, maxBitrateKbps: 3000, maxWidth: 1920, maxHeight: 1080 },
    createdAt: clockValue,
    updatedAt: clockValue,
  })
  await store.createViewer({
    id: 'viewer-1',
    sessionId: 'session-1',
    ownerUserId: 'user-a',
    status: 'connected',
    viewerTokenHash: 'viewer-hash',
    joinedAt: clockValue,
  })
  const lease = await store.acquireControlLease({
    leaseId: 'lease-1',
    computerId,
    surface: 'pointer',
    holderKind: 'human',
    holderUserId: 'user-a',
    holderConnectionId: 'viewer-1',
    acquiredAt: clockValue,
    expiresAt: new Date(Date.parse(clockValue) + 15_000).toISOString(),
  })
  assert.equal(lease.ok, true)

  const revoked = await service.revokeComputer('user-a', computerId, { reason: 'sold mac' }, { ip: '10.0.0.9' })
  if (!revoked.ok) {
    throw new Error(revoked.message)
  }
  assert.equal(revoked.value.approvalStatus, 'revoked')
  assert.equal(revoked.value.online, false)
  assert.equal(executors.executors.has(computerId), false)
  assert.equal(state.sessions.get('session-1')?.status, 'closed')
  assert.equal(state.sessions.get('session-1')?.closeReason, 'computer_revoked')
  assert.equal(state.viewers.get('viewer-1')?.status, 'revoked')
  assert.equal(state.leases.get('lease-1')?.releasedAt, clockValue)
  assert.equal(state.leases.get('lease-1')?.releaseReason, 'computer_revoked')

  const denied = await service.authorizeDesktopSession('user-a', computerId)
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.status, 403)
    assert.equal(denied.code, 'computer_not_approved')
  }

  const revokedEvent = state.audits.find((event) => event.eventType === 'computer.revoked')
  assert.equal(revokedEvent?.actorId, 'user-a')
  assert.equal(revokedEvent?.metadata?.reason, 'sold mac')

  // Owner isolation: other users cannot revoke, rename, or read audit.
  const otherRevoke = await service.revokeComputer('user-b', computerId, {})
  assert.equal(otherRevoke.ok, false)
  if (!otherRevoke.ok) {
    assert.equal(otherRevoke.status, 404)
  }
  const otherPatch = await service.updateComputer('user-b', computerId, { name: 'stolen' })
  assert.equal(otherPatch.ok, false)
  const otherAudit = await service.listAudit('user-b', computerId)
  assert.equal(otherAudit.ok, false)
})

test('updateComputer renames, toggles remote desktop, closes active sessions, and audits policy changes', async () => {
  const { service, executors, store, state } = createServiceHarness()
  const enrolled = await enrollComputer(service, 'user-a')
  const computerId = enrolled.executorId
  executors.setStatus(computerId, 'online')
  assert.equal((await service.approveComputer('user-a', computerId, { approvalCode: 'ABCD2345' })).ok, true)

  await store.createDesktopSession({
    id: 'session-policy',
    computerId,
    ownerUserId: 'user-a',
    createdByUserId: 'user-a',
    status: 'active',
    transport: 'ws-relay',
    codec: 'h264',
    hostTunnelTokenHash: 'tunnel-hash',
    config: { codec: 'h264', maxFps: 30, maxBitrateKbps: 3000, maxWidth: 1920, maxHeight: 1080 },
    createdAt: clockValue,
    updatedAt: clockValue,
  })

  const agentControl = await service.updateComputer('user-a', computerId, {
    accessPolicy: { allowAgentControl: true },
  })
  assert.equal(agentControl.ok, true)
  if (agentControl.ok) {
    assert.equal(agentControl.value.accessPolicy.allowAgentControl, true)
  }
  const agentControlOff = await service.updateComputer('user-a', computerId, {
    accessPolicy: { allowAgentControl: false },
  })
  assert.equal(agentControlOff.ok, true)
  if (agentControlOff.ok) {
    assert.equal(agentControlOff.value.accessPolicy.allowAgentControl, false)
  }

  const renamed = await service.updateComputer('user-a', computerId, { name: 'Studio Mac' })
  assert.equal(renamed.ok, true)
  if (renamed.ok) {
    assert.equal(renamed.value.name, 'Studio Mac')
  }

  const disabled = await service.updateComputer('user-a', computerId, {
    accessPolicy: { allowRemoteDesktop: false },
  })
  if (!disabled.ok) {
    throw new Error(disabled.message)
  }
  assert.equal(disabled.value.accessPolicy.allowRemoteDesktop, false)
  assert.equal(disabled.value.controllable, false)
  assert.equal(state.sessions.get('session-policy')?.status, 'closed')
  assert.equal(state.sessions.get('session-policy')?.closeReason, 'access_policy_changed')

  const denied = await service.authorizeDesktopSession('user-a', computerId)
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.code, 'remote_desktop_disabled')
  }
  const auditTypes = state.audits.map((event) => event.eventType)
  assert.ok(auditTypes.includes('computer.access_policy.changed'))
  assert.equal(executors.sent.filter((entry) => entry.message.type === 'computer.approval.updated').length >= 2, true)
})

test('host capability heartbeat mirrors platform and capabilities with throttled audit', async () => {
  const { service, executors, state } = createServiceHarness()
  const enrolled = await enrollComputer(service, 'user-a')
  const computerId = enrolled.executorId

  // Non-Computer executors are ignored.
  await service.recordExecutorHeartbeat({
    executorId: 'unknown-executor',
    hostCapabilities: sampleHostCapabilities(),
    at: clockValue,
  })
  assert.equal(state.audits.length, 1)

  await service.recordExecutorHeartbeat({
    executorId: computerId,
    hostCapabilities: sampleHostCapabilities(),
    at: clockValue,
  })
  let record = state.computers.get(computerId)!
  assert.equal(record.platform, 'macos')
  assert.equal(record.osVersion, '15.1')
  assert.equal(record.arch, 'arm64')
  assert.equal(record.hostCapabilities?.screen.encoders.includes('h264'), true)
  assert.equal(state.audits.filter((event) => event.eventType === 'computer.capabilities.changed').length, 1)

  const updatedCaps = {
    ...sampleHostCapabilities(),
    screen: { ...sampleHostCapabilities().screen, maxFps: 60 },
  }
  advanceClock(10_000)
  await service.recordExecutorHeartbeat({
    executorId: computerId,
    hostCapabilities: updatedCaps,
    at: clockValue,
  })
  record = state.computers.get(computerId)!
  assert.equal(record.hostCapabilities?.screen.maxFps, 60)
  assert.equal(state.audits.filter((event) => event.eventType === 'computer.capabilities.changed').length, 1)
  assert.equal(record.lastSeenAt, clockValue)

  advanceClock(61_000)
  await service.recordExecutorHeartbeat({
    executorId: computerId,
    hostCapabilities: updatedCaps,
    at: clockValue,
  })
  record = state.computers.get(computerId)!
  assert.equal(record.lastSeenAt, clockValue)

  advanceClock(61_000)
  await service.recordExecutorHeartbeat({
    executorId: computerId,
    hostCapabilities: { ...updatedCaps, hostVersion: '0.4.0' },
    at: clockValue,
  })
  assert.equal(state.audits.filter((event) => event.eventType === 'computer.capabilities.changed').length, 2)

  // Executor token self-unpair revokes and removes the executor.
  const unpair = await service.unpairByExecutorToken(computerId)
  assert.equal(unpair.ok, true)
  assert.equal(state.computers.get(computerId)?.approvalStatus, 'revoked')
  assert.equal(executors.executors.has(computerId), false)
})

test('pending and offline approved computers deny session authorization with explicit codes', async () => {
  const { service, executors } = createServiceHarness()
  const enrolled = await enrollComputer(service, 'user-a')
  const pending = await service.authorizeDesktopSession('user-a', enrolled.executorId)
  assert.equal(pending.ok, false)
  if (!pending.ok) {
    assert.equal(pending.code, 'computer_not_approved')
  }

  executors.setStatus(enrolled.executorId, 'online')
  assert.equal((await service.approveComputer('user-a', enrolled.executorId, { approvalCode: 'ABCD2345' })).ok, true)
  executors.setStatus(enrolled.executorId, 'offline')

  const offline = await service.authorizeDesktopSession('user-a', enrolled.executorId)
  assert.equal(offline.ok, false)
  if (!offline.ok) {
    assert.equal(offline.code, 'computer_offline')
  }

  executors.setStatus(enrolled.executorId, 'online')
  const allowed = await service.authorizeDesktopSession('user-a', enrolled.executorId)
  assert.equal(allowed.ok, true)
  if (allowed.ok) {
    assert.equal(allowed.value.computer.approvalStatus, 'approved')
    assert.equal(allowed.value.executor.executorId, enrolled.executorId)
  }
})
