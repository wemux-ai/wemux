import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import type { ExecutorDescriptor } from '@shared/types'
import { RUNTIME_TARGET_CLOUD_UNSUPPORTED } from '@shared/runtime-placement'
import { executorRegistry } from '../control-plane/executor-registry'
import { executorWsService } from '../control-plane/executor-ws-service'
import { handleExecutorMessage } from '../control-plane/executor-ws-message-handler'
import type { ExecutorSocket } from '../control-plane/executor-ws-service-state'
import { createComputerRegistryService, type ComputerExecutorAdapter } from '../services/computer-registry-service'
import { createWorkspaceRuntimeTargetService } from '../services/workspace-runtime-target-service'
import type { PlacementCandidateSources } from '../services/placement-candidate-service'
import type { AuditLogRecord } from '../storage/postgres/governance-store'
import type { WorkspaceRuntimeTargetRecord, WorkspaceRuntimeTargetStore } from '../storage/postgres/workspace-runtime-target-store'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import { registerComputerControlPlaneRoutes } from './computer-control-plane-routes'
import { registerComputerRoutes } from './computer-routes'
import { registerCollaborationWorkspaceRoutes } from './collaboration-workspace-routes'

const NOW = '2026-12-23T10:00:00.000Z'
const MARKER = 'WEMUX_CLIENT_MARKER_OK'

const requireTestAuth: MiddlewareHandler = async (c, next) => {
  const userId = c.req.header('x-test-user')
  if (userId) {
    c.set('userId', userId)
  }
  await next()
}

const authHeaders = (userId: string) => ({
  'x-test-user': userId,
  'content-type': 'application/json',
})

const createDesktopRuntimeHarness = () => {
  const { store } = createInMemoryComputerStore()
  const executors = new Map<string, ExecutorDescriptor>()
  const tokenByExecutorId = new Map<string, string>()
  let sequence = 0
  const adapter: ComputerExecutorAdapter = {
    async provisionExecutor(params) {
      const existing = [...executors.values()].find((executor) => (
        executor.ownerUserId === params.ownerUserId && executor.machineId === params.machineId
      ))
      const executorId = existing?.executorId ?? `desktop-${++sequence}`
      const executor: ExecutorDescriptor = {
        executorId,
        machineId: params.machineId,
        machineName: params.machineName,
        name: params.name,
        ownerUserId: params.ownerUserId,
        visibility: params.visibility,
        status: existing?.status ?? 'online',
        workspaceRoot: params.workspaceRoot,
        maxConcurrency: 2,
        capabilities: params.capabilities,
        labels: params.labels,
        createdAt: NOW,
        lastSeenAt: NOW,
      }
      executors.set(executorId, executor)
      const token = `token-${executorId}`
      tokenByExecutorId.set(executorId, token)
      return {
        ok: true as const,
        executorId,
        executorToken: token,
        executor,
      }
    },
    getExecutor(executorId) {
      return executors.get(executorId) ?? null
    },
    deleteExecutor(executorId) {
      const existing = executors.get(executorId) ?? null
      executors.delete(executorId)
      tokenByExecutorId.delete(executorId)
      return existing
    },
    sendMessage() {
      return true
    },
  }
  let enrollmentSequence = 0
  let approvalSequence = 0
  let idSequence = 0
  const service = createComputerRegistryService({
    store,
    executors: adapter,
    now: () => NOW,
    generateId: () => `computer-id-${++idSequence}`,
    generateEnrollmentCode: () => `enroll-code-${++enrollmentSequence}`,
    generateApprovalCode: () => `APPROVAL${++approvalSequence}`,
  })

  const runtimeTargets = new Map<string, WorkspaceRuntimeTargetRecord>([
    ['ws-1', { workspaceId: 'ws-1', target: null }],
  ])
  const audits: AuditLogRecord[] = []
  const runtimeTargetStore: WorkspaceRuntimeTargetStore = {
    async read(workspaceId) {
      return runtimeTargets.get(workspaceId) ?? null
    },
    async write(input) {
      if (!runtimeTargets.has(input.workspaceId)) return false
      runtimeTargets.set(input.workspaceId, {
        workspaceId: input.workspaceId,
        target: input.target,
        updatedByUserId: input.updatedByUserId,
        updatedAt: input.updatedAt,
      })
      return true
    },
  }
  const sources: PlacementCandidateSources = {
    listComputersByOwner: (ownerUserId) => store.listComputersByOwner(ownerUserId),
    listVisibleExecutors: (ownerUserId) => [...executors.values()]
      .filter((executor) => executor.ownerUserId === ownerUserId || executor.visibility === 'team'),
    getExecutor: (executorId) => executors.get(executorId) ?? null,
  }
  const runtimeTargetService = createWorkspaceRuntimeTargetService({
    workspaceExists: async (workspaceId) => workspaceId === 'ws-1',
    isMember: async (workspaceId, userId) => workspaceId === 'ws-1' && ['user-a', 'user-b'].includes(userId),
    isAdmin: async (workspaceId, userId) => workspaceId === 'ws-1' && userId === 'user-a',
    candidateSources: sources,
    store: runtimeTargetStore,
    appendAudit: (record) => {
      audits.push(record)
    },
    cloud: () => RUNTIME_TARGET_CLOUD_UNSUPPORTED,
    now: () => NOW,
    newId: () => `audit-${++idSequence}`,
  })

  const app = new Hono()
  registerComputerControlPlaneRoutes(app, {
    service,
    authenticateExecutor: (token) => {
      for (const [executorId, expected] of tokenByExecutorId.entries()) {
        if (expected === token) {
          return executors.get(executorId) ?? null
        }
      }
      return null
    },
  })
  registerComputerRoutes(app, requireTestAuth, service)
  registerCollaborationWorkspaceRoutes(app, requireTestAuth, { runtimeTargetService })

  const enrollDesktop = async (params: {
    ownerUserId: string
    machineId: string
    machineName: string
    name?: string
  }) => {
    const enrollmentResponse = await app.request('/api/computers/enrollments', {
      method: 'POST',
      headers: authHeaders(params.ownerUserId),
      body: JSON.stringify({ platform: 'win32', preferredName: params.name }),
    })
    assert.equal(enrollmentResponse.status, 200)
    const enrollment = await enrollmentResponse.json() as { code: string }
    const enrollResponse = await app.request('/api/control-plane/executors/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: JSON.stringify({
        enrollmentCode: enrollment.code,
        machineId: params.machineId,
        machineName: params.machineName,
        name: params.name ?? params.machineName,
        workspaceRoot: 'C:/Users/test/.wemux',
        maxConcurrency: 2,
        capabilities: ['code-execution'],
        labels: [],
        platform: 'win32',
      }),
    })
    assert.equal(enrollResponse.status, 200)
    const enrolled = await enrollResponse.json() as {
      executorId: string
      executorToken: string
      approvalCode: string
      computer: { id: string; approvalStatus: string }
    }
    return { enrolled, approvalCode: enrolled.approvalCode }
  }

  const approveDesktop = async (ownerUserId: string, computerId: string, approvalCode: string) => app.request(
    `/api/computers/${computerId}/approve`,
    {
      method: 'POST',
      headers: authHeaders(ownerUserId),
      body: JSON.stringify({ approvalCode, allowRemoteDesktop: true }),
    },
  )

  const setExecutorStatus = (executorId: string, status: ExecutorDescriptor['status']) => {
    const executor = executors.get(executorId)
    if (!executor) throw new Error(`missing executor ${executorId}`)
    executors.set(executorId, { ...executor, status })
  }

  return {
    app,
    runtimeTargetService,
    audits,
    setExecutorStatus,
    enrollDesktop,
    approveDesktop,
  }
}

const createFakeExecutorSocket = () => {
  const sent: Array<{ type: string; requestId?: string; [key: string]: unknown }> = []
  const socket = {
    OPEN: 1,
    readyState: 1,
    send(payload: string) {
      sent.push(JSON.parse(payload) as { type: string; requestId?: string })
    },
    close() {},
  } as unknown as ExecutorSocket
  return { socket, sent }
}

const dispatchRuntimeTarget = (harness: ReturnType<typeof createDesktopRuntimeHarness>, extra: Record<string, unknown> = {}) => (
  harness.runtimeTargetService.resolveForDispatch({
    actorUserId: 'user-a',
    workspaceId: 'ws-1',
    ...extra,
  })
)

test('desktop login enrollment stays pending until the owner approves, then becomes a selectable runtime computer', async () => {
  const harness = createDesktopRuntimeHarness()
  const { enrolled, approvalCode } = await harness.enrollDesktop({
    ownerUserId: 'user-a',
    machineId: 'desktop-machine-a',
    machineName: 'DESKTOP-A',
    name: 'My Windows PC',
  })
  assert.equal(enrolled.computer.approvalStatus, 'pending_approval')
  const computerId = enrolled.computer.id
  assert.equal(computerId, enrolled.executorId)

  const pendingTargets = await harness.app.request(`/api/collab/workspaces/ws-1/runtime-target?thisComputerId=${computerId}`, {
    headers: authHeaders('user-a'),
  })
  assert.equal(pendingTargets.status, 200)
  const pendingBody = await pendingTargets.json() as {
    target: unknown
    options: Array<{
      target: { kind: string; computerId?: string }
      state: string
      selectable: boolean
      isThisComputer?: boolean
      allowAgentControl?: boolean
    }>
  }
  assert.equal(pendingBody.target, null)
  const pendingOption = pendingBody.options.find((option) => option.target.kind === 'computer' && option.target.computerId === computerId)
  assert.equal(pendingOption?.state, 'pending_approval')
  assert.equal(pendingOption?.selectable, false)
  assert.equal(pendingOption?.isThisComputer, true)
  assert.equal(pendingOption?.allowAgentControl, false)

  const rejectedPending = await harness.app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId } }),
  })
  assert.equal(rejectedPending.status, 403)
  assert.equal((await rejectedPending.json() as { code: string }).code, 'node_not_approved')
  assert.equal(harness.audits.at(-1)?.eventType, 'workspace.runtime_target.update_rejected')

  const otherOwnerApprove = await harness.approveDesktop('user-b', computerId, approvalCode)
  assert.equal(otherOwnerApprove.status, 404)

  const wrongCode = await harness.approveDesktop('user-a', computerId, 'WRONGCODE')
  assert.equal(wrongCode.status, 400)
  assert.equal((await wrongCode.json() as { code: string }).code, 'approval_code_invalid')

  const approved = await harness.approveDesktop('user-a', computerId, approvalCode)
  assert.equal(approved.status, 200)
  const approvedBody = await approved.json() as {
    approvalStatus: string
    accessPolicy: { allowRemoteDesktop: boolean; allowAgentControl: boolean }
  }
  assert.equal(approvedBody.approvalStatus, 'approved')
  assert.equal(approvedBody.accessPolicy.allowRemoteDesktop, true)
  assert.equal(approvedBody.accessPolicy.allowAgentControl, false)

  const approvedTargets = await harness.app.request(`/api/collab/workspaces/ws-1/runtime-target?thisComputerId=${computerId}`, {
    headers: authHeaders('user-a'),
  })
  const approvedBodyTargets = await approvedTargets.json() as typeof pendingBody
  const approvedOption = approvedBodyTargets.options.find((option) => option.target.kind === 'computer' && option.target.computerId === computerId)
  assert.equal(approvedOption?.state, 'available')
  assert.equal(approvedOption?.selectable, true)
  assert.equal(approvedOption?.allowAgentControl, false)

  const saveTarget = await harness.app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId } }),
  })
  assert.equal(saveTarget.status, 200)
  const saveBody = await saveTarget.json() as { target: unknown }
  assert.deepEqual(saveBody.target, { kind: 'computer', computerId })
  assert.equal(harness.audits.at(-1)?.eventType, 'workspace.runtime_target.updated')

  const resolved = await dispatchRuntimeTarget(harness)
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.source, 'org-default')
    assert.equal(resolved.target.kind, 'computer')
    assert.equal(resolved.executorNodeId, computerId)
  }
})

test('pending desktop computer with same-ID online worker dispatches ordinary work on the executor without approving the computer', async () => {
  const harness = createDesktopRuntimeHarness()
  const { enrolled } = await harness.enrollDesktop({
    ownerUserId: 'user-a',
    machineId: 'desktop-machine-trial',
    machineName: 'MAC-TRIAL',
    name: 'Mac trial computer',
  })
  const computerId = enrolled.computer.id
  assert.equal(computerId, enrolled.executorId)
  assert.equal(enrolled.computer.approvalStatus, 'pending_approval')

  const ordinary = await dispatchRuntimeTarget(harness)
  assert.equal(ordinary.ok, true)
  if (ordinary.ok) {
    assert.deepEqual(ordinary.target, { kind: 'executor', executorId: computerId })
    assert.equal(ordinary.executorNodeId, computerId)
    assert.equal(ordinary.source, 'first-online-local-computer')
  }

  const explicitComputer = await dispatchRuntimeTarget(harness, {
    explicitTarget: { kind: 'computer', computerId },
  })
  assert.equal(explicitComputer.ok, false)
  if (!explicitComputer.ok) {
    assert.equal(explicitComputer.code, 'node_not_approved')
    assert.equal(explicitComputer.status, 403)
  }
})

test('designated computer returns the harmless marker; offline target refuses without switching; reconnect resumes on the same computer', async () => {
  const harness = createDesktopRuntimeHarness()
  const first = await harness.enrollDesktop({
    ownerUserId: 'user-a',
    machineId: 'desktop-machine-1',
    machineName: 'DESKTOP-1',
    name: 'Designated PC',
  })
  const second = await harness.enrollDesktop({
    ownerUserId: 'user-a',
    machineId: 'desktop-machine-2',
    machineName: 'DESKTOP-2',
    name: 'Other Online PC',
  })
  assert.equal((await harness.approveDesktop('user-a', first.enrolled.computer.id, first.approvalCode)).status, 200)
  assert.equal((await harness.approveDesktop('user-a', second.enrolled.computer.id, second.approvalCode)).status, 200)
  const designatedExecutorId = first.enrolled.computer.id
  const otherExecutorId = second.enrolled.computer.id

  const saveTarget = await harness.app.request('/api/collab/workspaces/ws-1/runtime-target', {
    method: 'PUT',
    headers: authHeaders('user-a'),
    body: JSON.stringify({ target: { kind: 'computer', computerId: designatedExecutorId } }),
  })
  assert.equal(saveTarget.status, 200)

  const designatedSocket = createFakeExecutorSocket()
  const otherSocket = createFakeExecutorSocket()
  const sockets = new Map<string, ExecutorSocket>([
    [designatedExecutorId, designatedSocket.socket],
    [otherExecutorId, otherSocket.socket],
  ])
  const getSocketMock = mock.method(executorRegistry, 'getSocket', (executorId: string) => sockets.get(executorId) ?? null)

  try {
    const firstResolution = await dispatchRuntimeTarget(harness, {
      userDefaultExecutorId: otherExecutorId,
      onlineLocalPreferenceExecutorId: otherExecutorId,
    })
    assert.equal(firstResolution.ok, true)
    if (!firstResolution.ok) return
    assert.equal(firstResolution.executorNodeId, designatedExecutorId)

    const promptPromise = executorWsService.requestAgentPrompt(firstResolution.executorNodeId, {
      agentType: 'OpenCode',
      actingUserId: 'user-a',
      cwd: '/tmp/workspace-1',
      title: 'Harmless marker',
      prompt: `Reply with exactly ${MARKER}`,
    })
    const requestMessage = designatedSocket.sent.at(-1)
    assert.equal(requestMessage?.type, 'executor.agent.prompt.request')
    assert.equal(typeof requestMessage?.requestId, 'string')
    assert.equal(otherSocket.sent.length, 0)
    handleExecutorMessage(designatedExecutorId, JSON.stringify({
      type: 'executor.agent.prompt.response',
      executorId: designatedExecutorId,
      requestId: requestMessage?.requestId,
      result: { ok: true, output: MARKER },
      at: NOW,
    }))
    const markerResult = await promptPromise
    assert.equal(markerResult.ok, true)
    assert.equal(markerResult.output, MARKER)
    assert.equal(otherSocket.sent.length, 0)

    harness.setExecutorStatus(designatedExecutorId, 'offline')
    const offlineResolution = await dispatchRuntimeTarget(harness, {
      userDefaultExecutorId: otherExecutorId,
      onlineLocalPreferenceExecutorId: otherExecutorId,
    })
    assert.equal(offlineResolution.ok, false)
    if (!offlineResolution.ok) {
      assert.equal(offlineResolution.code, 'default_computer_offline')
      assert.equal(offlineResolution.status, 503)
    }
    sockets.delete(designatedExecutorId)
    await assert.rejects(
      executorWsService.requestAgentPrompt(designatedExecutorId, {
        agentType: 'OpenCode',
        actingUserId: 'user-a',
        cwd: '/tmp/workspace-1',
        title: 'Offline marker',
        prompt: `Reply with exactly ${MARKER}`,
      }),
      /未在线/,
    )
    assert.equal(otherSocket.sent.length, 0)

    harness.setExecutorStatus(designatedExecutorId, 'online')
    const reconnectedSocket = createFakeExecutorSocket()
    sockets.set(designatedExecutorId, reconnectedSocket.socket)
    const reconnectedResolution = await dispatchRuntimeTarget(harness)
    assert.equal(reconnectedResolution.ok, true)
    if (!reconnectedResolution.ok) return
    assert.equal(reconnectedResolution.executorNodeId, designatedExecutorId)

    const retryPromise = executorWsService.requestAgentPrompt(reconnectedResolution.executorNodeId, {
      agentType: 'OpenCode',
      actingUserId: 'user-a',
      cwd: '/tmp/workspace-1',
      title: 'Reconnected marker',
      prompt: `Reply with exactly ${MARKER}`,
    })
    const retryMessage = reconnectedSocket.sent.at(-1)
    assert.equal(retryMessage?.type, 'executor.agent.prompt.request')
    handleExecutorMessage(designatedExecutorId, JSON.stringify({
      type: 'executor.agent.prompt.response',
      executorId: designatedExecutorId,
      requestId: retryMessage?.requestId,
      result: { ok: true, output: MARKER },
      at: NOW,
    }))
    const retryResult = await retryPromise
    assert.equal(retryResult.ok, true)
    assert.equal(retryResult.output, MARKER)
    assert.equal(otherSocket.sent.length, 0)
    assert.equal(designatedSocket.sent.length, 1)
  } finally {
    getSocketMock.mock.restore()
  }
})
