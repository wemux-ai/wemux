import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'

import type { ExecutorDescriptor } from '@shared/types'
import { registerComputerControlPlaneRoutes } from './computer-control-plane-routes'
import { registerComputerRoutes } from './computer-routes'
import { createComputerRegistryService, type ComputerExecutorAdapter } from '../services/computer-registry-service'
import { createComputerDesktopSessionService } from '../services/computer-desktop-session-service'
import { createComputerApprovalService, type ComputerApprovalService } from '../services/computer-approval-service'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import { createInMemoryComputerApprovalStore } from '../storage/postgres/computer-approval-store-memory.test-helper'

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'executor-1',
  machineId: 'machine-1',
  machineName: 'mac-mini',
  name: 'My Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-12-18T00:00:00.000Z',
  lastSeenAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

const createTestApp = (options: { approvalService?: ComputerApprovalService } = {}) => {
  const { store } = createInMemoryComputerStore()
  const executors = new Map<string, ExecutorDescriptor>()
  let sequence = 0
  const adapter: ComputerExecutorAdapter = {
    async provisionExecutor(params) {
      const existing = [...executors.values()].find((executor) => (
        executor.ownerUserId === params.ownerUserId && executor.machineId === params.machineId
      ))
      const executorId = existing?.executorId ?? `executor-${++sequence}`
      const executor = createExecutor({
        executorId,
        ownerUserId: params.ownerUserId,
        machineId: params.machineId,
        name: params.name,
        visibility: params.visibility,
        capabilities: params.capabilities,
      })
      executors.set(executorId, executor)
      return {
        ok: true as const,
        executorId,
        executorToken: `token-${executorId}`,
        executor,
      }
    },
    getExecutor(executorId) {
      return executors.get(executorId) ?? null
    },
    deleteExecutor(executorId) {
      const existing = executors.get(executorId) ?? null
      executors.delete(executorId)
      return existing
    },
    sendMessage() {
      return true
    },
  }
  let clock = '2026-12-18T00:00:00.000Z'
  let sessionIdSequence = 0
  let sessionTokenSequence = 0
  const service = createComputerRegistryService({
    store,
    executors: adapter,
    now: () => clock,
    generateId: (() => {
      let id = 0
      return () => `id-${++id}`
    })(),
    generateEnrollmentCode: () => 'enrollment-code-1',
    generateApprovalCode: () => 'ABCD2345',
  })
  const desktopSessionService = createComputerDesktopSessionService({
    store,
    executors: adapter,
    now: () => clock,
    generateId: () => `desktop-session-id-${++sessionIdSequence}`,
    generateToken: () => `desktop-token-${++sessionTokenSequence}`,
    defaultViewerWsBaseUrl: 'ws://server.example/api/computer-desktop/viewers/ws',
    defaultTunnelUrl: 'ws://server.example/api/computer-desktop/tunnels/ws',
  })
  const app = new Hono()
  const requireAuth = async (c: any, next: () => Promise<void>) => {
    const header = c.req.header('x-test-user')
    if (header) {
      c.set('userId', header)
    }
    await next()
  }
  registerComputerControlPlaneRoutes(app, {
    service,
    authenticateExecutor: (token) => {
      const executorId = token.startsWith('token-') ? token.slice('token-'.length) : ''
      return executors.get(executorId) ?? null
    },
  })
  registerComputerRoutes(app, requireAuth as any, service, desktopSessionService, {
    ...(options.approvalService ? { approvalService: options.approvalService } : {}),
  })
  return {
    app,
    desktopSessionService,
    setOnline(executorId: string, status: ExecutorDescriptor['status']) {
      const executor = executors.get(executorId)
      if (executor) {
        executors.set(executorId, { ...executor, status })
      }
    },
    advance(ms: number) {
      clock = new Date(Date.parse(clock) + ms).toISOString()
    },
  }
}

const enrollViaRoutes = async (app: Hono, owner = 'user-a') => {
  const enrollmentResponse = await app.request('/api/computers/enrollments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': owner },
    body: JSON.stringify({ platform: 'macos', preferredName: 'My Mac' }),
  })
  assert.equal(enrollmentResponse.status, 200)
  const enrollment = await enrollmentResponse.json() as { code: string }
  const enrollResponse = await app.request('/api/control-plane/executors/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
    body: JSON.stringify({
      enrollmentCode: enrollment.code,
      machineId: 'machine-1',
      machineName: 'mac-mini',
      name: 'My Mac',
      workspaceRoot: '/tmp/wemux',
      platform: 'macos',
    }),
  })
  assert.equal(enrollResponse.status, 200)
  return await enrollResponse.json() as {
    executorId: string
    executorToken: string
    approvalCode: string
    computer: { id: string; approvalStatus: string }
  }
}

test('owner and control-plane routes complete enrollment, approval, and pending denial', async () => {
  const { app, advance } = createTestApp()
  const enrolled = await enrollViaRoutes(app)
  assert.equal(enrolled.computer.approvalStatus, 'pending_approval')

  const list = await app.request('/api/computers', { headers: { 'x-test-user': 'user-a' } })
  assert.equal(list.status, 200)
  const listPayload = await list.json() as { computers: Array<{ id: string }> }
  assert.equal(listPayload.computers[0]?.id, enrolled.executorId)

  const otherUser = await app.request(`/api/computers/${enrolled.executorId}`, {
    headers: { 'x-test-user': 'user-b' },
  })
  assert.equal(otherUser.status, 404)

  const pendingSession = await app.request(`/api/computers/${enrolled.executorId}/desktop-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({}),
  })
  assert.equal(pendingSession.status, 403)
  assert.equal((await pendingSession.json() as { code: string }).code, 'computer_not_approved')

  const rotate = await app.request('/api/control-plane/executors/approval-code/rotate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${enrolled.executorToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(rotate.status, 200)
  const rotated = await rotate.json() as { approvalCode: string }
  assert.equal(rotated.approvalCode, 'ABCD2345')

  const wrongCode = await app.request(`/api/computers/${enrolled.executorId}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ approvalCode: 'WRONG234' }),
  })
  assert.equal(wrongCode.status, 400)
  assert.equal((await wrongCode.json() as { code: string }).code, 'approval_code_invalid')

  const approved = await app.request(`/api/computers/${enrolled.executorId}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ approvalCode: 'ABCD2345' }),
  })
  assert.equal(approved.status, 200)
  const approvedPayload = await approved.json() as { approvalStatus: string; controllable: boolean }
  assert.equal(approvedPayload.approvalStatus, 'approved')
  assert.equal(approvedPayload.controllable, true)

  const createdSession = await app.request(`/api/computers/${enrolled.executorId}/desktop-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ preferredCodec: 'h264', clientKind: 'web', clientLabel: 'Test Browser' }),
  })
  assert.equal(createdSession.status, 200)
  const sessionPayload = await createdSession.json() as {
    session: { id: string; status: string; codec: string; computerId: string }
    viewerId: string
    token: string
    wsUrl: string
    expiresAt: string
  }
  assert.equal(sessionPayload.session.computerId, enrolled.executorId)
  assert.equal(sessionPayload.session.status, 'opening')
  assert.equal(sessionPayload.session.codec, 'negotiating')
  assert.equal(sessionPayload.wsUrl.includes('/api/computer-desktop/viewers/ws?'), true)
  assert.equal(sessionPayload.wsUrl.includes(`token=${sessionPayload.token}`), true)
  assert.equal(sessionPayload.expiresAt, '2026-12-18T00:10:00.000Z')

  const otherUserJoin = await app.request(`/api/computers/${enrolled.executorId}/desktop-sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-b' },
    body: JSON.stringify({}),
  })
  assert.equal(otherUserJoin.status, 404)

  const renewedToken = await app.request(
    `/api/computers/${enrolled.executorId}/desktop-sessions/${sessionPayload.session.id}/viewers/${sessionPayload.viewerId}/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
      body: JSON.stringify({}),
    },
  )
  assert.equal(renewedToken.status, 200)
  const renewedPayload = await renewedToken.json() as { token: string; wsUrl: string; expiresAt: string }
  assert.notEqual(renewedPayload.token, sessionPayload.token)
  assert.equal(renewedPayload.wsUrl.includes(`token=${renewedPayload.token}`), true)

  const otherUserRenew = await app.request(
    `/api/computers/${enrolled.executorId}/desktop-sessions/${sessionPayload.session.id}/viewers/${sessionPayload.viewerId}/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-b' },
      body: JSON.stringify({}),
    },
  )
  assert.equal(otherUserRenew.status, 404)

  const leaveViewer = await app.request(
    `/api/computers/${enrolled.executorId}/desktop-sessions/${sessionPayload.session.id}/viewers/${sessionPayload.viewerId}`,
    {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-a' },
    },
  )
  assert.equal(leaveViewer.status, 200)
  assert.deepEqual(await leaveViewer.json(), { ok: true })

  const closeSession = await app.request(
    `/api/computers/${enrolled.executorId}/desktop-sessions/${sessionPayload.session.id}`,
    {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-a' },
    },
  )
  assert.equal(closeSession.status, 200)
  assert.deepEqual(await closeSession.json(), { ok: true })

  const secondDeletedSession = await app.request(
    `/api/computers/${enrolled.executorId}/desktop-sessions/${sessionPayload.session.id}`,
    {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-b' },
    },
  )
  assert.equal(secondDeletedSession.status, 404)

  const audit = await app.request(`/api/computers/${enrolled.executorId}/audit?limit=10`, {
    headers: { 'x-test-user': 'user-a' },
  })
  assert.equal(audit.status, 200)
  const auditPayload = await audit.json() as { items: Array<{ eventType: string }> }
  assert.ok(auditPayload.items.some((item) => item.eventType === 'computer.approved'))

  advance(1000)
  const unpair = await app.request('/api/control-plane/executors/host/unpair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${enrolled.executorToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(unpair.status, 200)
  const revoked = await app.request(`/api/computers/${enrolled.executorId}`, {
    headers: { 'x-test-user': 'user-a' },
  })
  assert.equal((await revoked.json() as { approvalStatus: string }).approvalStatus, 'revoked')
})

test('invalid enrollment codes are generic 400 and malformed requests are rejected', async () => {
  const { app } = createTestApp()
  const invalid = await app.request('/api/control-plane/executors/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
    body: JSON.stringify({
      enrollmentCode: 'not-a-code',
      machineId: 'machine-1',
      machineName: 'mac-mini',
      name: 'My Mac',
      workspaceRoot: '/tmp/wemux',
    }),
  })
  assert.equal(invalid.status, 400)
  const payload = await invalid.json() as { code: string; message: string }
  assert.equal(payload.code, 'enrollment_invalid')
  assert.equal(payload.message, '注册码无效或已过期。')

  const malformed = await app.request('/api/control-plane/executors/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enrollmentCode: 'x' }),
  })
  assert.equal(malformed.status, 400)

  const rotateNoToken = await app.request('/api/control-plane/executors/approval-code/rotate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(rotateNoToken.status, 401)
})

test('computer approval routes list persistent approvals, resolve with owner check, and return idempotent/conflict results', async () => {
  const { store: approvalStore } = createInMemoryComputerApprovalStore()
  let sequence = 0
  const approvalService = createComputerApprovalService({
    store: approvalStore,
    now: () => '2026-12-18T00:00:00.000Z',
    generateId: () => `route-approval-${++sequence}`,
    notifier: () => undefined,
    publishInteractionEvent: () => undefined,
  })
  const { app } = createTestApp({ approvalService })
  const enrolled = await enrollViaRoutes(app)
  const computerId = enrolled.executorId
  const created = await approvalService.createApproval({
    computerId,
    ownerUserId: 'user-a',
    botId: 'bot-route',
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  const pending = await app.request(`/api/computers/${computerId}/approvals`, {
    headers: { 'x-test-user': 'user-a' },
  })
  assert.equal(pending.status, 200)
  const pendingPayload = await pending.json() as { approvals: Array<{ approvalId: string; status?: string }> }
  assert.equal(pendingPayload.approvals.length, 1)
  assert.equal(pendingPayload.approvals[0]?.approvalId, created.record.approvalId)
  assert.equal(pendingPayload.approvals[0]?.status, 'pending')

  const crossOwner = await app.request(`/api/computers/${computerId}/approvals/${created.record.approvalId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-b' },
    body: JSON.stringify({ decision: 'approve' }),
  })
  assert.equal(crossOwner.status, 404)

  const approved = await app.request(`/api/computers/${computerId}/approvals/${created.record.approvalId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ decision: 'approve' }),
  })
  assert.equal(approved.status, 200)
  const approvedPayload = await approved.json() as { ok: boolean; approvalId: string; decision: string; idempotent?: boolean }
  assert.equal(approvedPayload.ok, true)
  assert.equal(approvedPayload.decision, 'approve')
  assert.equal(approvedPayload.idempotent, undefined)

  const duplicate = await app.request(`/api/computers/${computerId}/approvals/${created.record.approvalId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ decision: 'approve' }),
  })
  assert.equal(duplicate.status, 200)
  const duplicatePayload = await duplicate.json() as { ok: boolean; idempotent?: boolean }
  assert.equal(duplicatePayload.ok, true)
  assert.equal(duplicatePayload.idempotent, true)

  const conflict = await app.request(`/api/computers/${computerId}/approvals/${created.record.approvalId}/respond`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-user': 'user-a' },
    body: JSON.stringify({ decision: 'reject' }),
  })
  assert.equal(conflict.status, 409)
  const conflictPayload = await conflict.json() as { code: string; existingDecision?: string }
  assert.equal(conflictPayload.code, 'approval_already_resolved')
  assert.equal(conflictPayload.existingDecision, 'approve')

  const after = await app.request(`/api/computers/${computerId}/approvals`, {
    headers: { 'x-test-user': 'user-a' },
  })
  assert.equal(after.status, 200)
  assert.deepEqual((await after.json() as { approvals: unknown[] }).approvals, [])
  await approvalService.clearForTests()
})
