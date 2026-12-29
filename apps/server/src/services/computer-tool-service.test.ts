import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ComputerApprovalRequestRecord,
  ComputerToolCallContext,
  ComputerToolResult,
  ComputerWindowInfo,
  ControlPlaneToExecutorMessage,
  ExecutorDescriptor,
} from '@shared/types'
import { createInMemoryComputerStore } from '../storage/postgres/computer-store-memory.test-helper'
import { createInMemoryComputerApprovalStore } from '../storage/postgres/computer-approval-store-memory.test-helper'
import { createComputerApprovalService } from './computer-approval-service'
import { createComputerBindingService } from './computer-binding-service'
import { createComputerControlLeaseService } from './computer-control-lease-service'
import { createComputerEventService } from './computer-event-service'
import { createComputerToolService, type ComputerToolExecutorAdapter } from './computer-tool-service'

const createExecutor = (overrides: Partial<ExecutorDescriptor> = {}): ExecutorDescriptor => ({
  executorId: 'computer-1',
  machineId: 'machine-1',
  machineName: 'mac-mini',
  name: 'Studio Mac',
  ownerUserId: 'user-a',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution', 'host.computer', 'experimental.computerUse'],
  labels: [],
  createdAt: '2026-12-18T00:00:00.000Z',
  lastSeenAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

const permissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask' as const,
  sensitiveActions: 'ask' as const,
}

type FakeExecutorHarness = ComputerToolExecutorAdapter & {
  calls: Array<{
    computerId: string
    call: ComputerToolCallContext
    leaseId?: string
    leaseGeneration?: number
    leaseEpoch?: number
  }>
  leaseStates: Array<Extract<ControlPlaneToExecutorMessage, { type: 'executor.host-control.lease.state' }>>
}

const createFakeExecutorAdapter = (
  online = true,
  options: { activeWindow?: ComputerWindowInfo | null; windows?: ComputerWindowInfo[] } = {},
): FakeExecutorHarness => {
  const calls: FakeExecutorHarness['calls'] = []
  const leaseStates: FakeExecutorHarness['leaseStates'] = []
  const executor = createExecutor({ status: online ? 'online' : 'offline' })
  return {
    calls,
    leaseStates,
    isOnline: () => online,
    getExecutor: () => executor,
    ...(options.activeWindow !== undefined
      ? { getActiveWindow: async () => options.activeWindow ?? null }
      : {}),
    ...(options.windows !== undefined
      ? { listWindows: async () => options.windows ?? [] }
      : {}),
    sendLeaseState: (_computerId, message) => {
      leaseStates.push(message)
      return true
    },
    async executeTool(computerId, payload) {
      calls.push({
        computerId,
        call: payload.call,
        leaseId: payload.leaseId,
        leaseGeneration: payload.leaseGeneration,
        leaseEpoch: payload.leaseEpoch,
      })
      const { tool, arguments: args, botId, requestId } = payload.call
      let result: ComputerToolResult = { actionId: `action-${calls.length}` }
      if (tool === 'computer.screenshot') {
        result = {
          actionId: `action-${calls.length}`,
          screenshotId: 'shot-1',
          imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          mimeType: 'image/png',
          imageWidth: 1280,
          imageHeight: 800,
          logicalWidth: 1280,
          logicalHeight: 800,
          scaleFactor: 1,
          displayId: 'fake-display-1',
          coordinateSpace: 'logical',
          capturedAt: '2026-12-18T00:00:00.000Z',
        }
      } else if (tool === 'computer.type') {
        result = {
          actionId: `action-${calls.length}`,
          typedChars: String(args.text ?? '').length,
          redacted: true,
        }
      } else if (tool === 'computer.click' || tool === 'computer.double_click' || tool === 'computer.right_click') {
        result = {
          actionId: `action-${calls.length}`,
          cursor: { x: args.x ?? 0, y: args.y ?? 0, displayId: 'fake-display-1' },
          clickedAt: '2026-12-18T00:00:00.000Z',
        }
      } else if (tool === 'computer.launch_app') {
        result = {
          actionId: `action-${calls.length}`,
          launched: true,
          pid: 42,
          waitedMs: 0,
        }
      } else if (tool === 'computer.info') {
        result = {
          actionId: `action-${calls.length}`,
          displays: [],
          coordinateSpace: 'logical',
        }
      } else if (tool === 'computer.read_window') {
        result = {
          actionId: `action-${calls.length}`,
          window: (options.windows ?? [])[0] ?? null,
          snapshotId: 'snap-000001-action',
          digest: '0123456789abcdef',
          elements: [{ ref: 'e0', depth: 0, role: 'AXWindow' }],
          elementCount: 1,
          truncated: false,
          limits: { maxDepth: 8, maxElements: 250, maxValueChars: 400 },
          coordinateSpace: 'logical',
          observedAt: '2026-12-18T00:00:00.000Z',
        }
      } else if (tool === 'computer.act_window') {
        result = {
          actionId: `action-${calls.length}`,
          window: (options.windows ?? [])[0] ?? null,
          snapshotId: String(args.snapshotId ?? ''),
          ref: String(args.ref ?? ''),
          action: args.action === 'set_text' ? 'set_text' : 'press',
          element: { ref: String(args.ref ?? ''), role: 'AXButton', bounds: { x: 10, y: 10, width: 20, height: 20 } },
          executed: true,
          changed: true,
          beforeDigest: '0123456789abcdef',
          afterDigest: 'fedcba9876543210',
          diff: { added: 0, removed: 0, changed: 1 },
          release: { snapshotConsumed: true, inputsReleased: true },
          coordinateSpace: 'logical',
          observedAt: '2026-12-18T00:00:00.000Z',
        }
      }
      return {
        ok: true,
        actionId: result.actionId ?? `action-${calls.length}`,
        result,
        actionEvents: [{
          id: `event-${calls.length}`,
          computerId,
          seq: 0,
          at: '2026-12-18T00:00:00.000Z',
          type: 'click',
          actor: { actorType: 'bot', id: botId },
          requestId,
          actionId: result.actionId ?? `action-${calls.length}`,
          data: tool === 'computer.type' ? { chars: String(args.text ?? '').length, redacted: true, typing: true } : { tool },
        }],
        at: '2026-12-18T00:00:00.000Z',
      }
    },
  }
}

const createHarness = async (options: {
  online?: boolean
  featureEnabled?: boolean
  approvalsTimeoutMs?: number
  activeWindow?: ComputerWindowInfo | null
  windows?: ComputerWindowInfo[]
} = {}) => {
  let clock = '2026-12-18T00:00:00.000Z'
  let idSequence = 0
  const { store, state } = createInMemoryComputerStore()
  await store.createOrUpdateComputer({
    id: 'computer-1',
    ownerUserId: 'user-a',
    name: 'Studio Mac',
    platform: 'macos',
    approvalStatus: 'approved',
    approvalAttempts: 0,
    accessPolicy: { allowRemoteDesktop: true, allowAgentControl: true },
    leaseEpoch: 0,
    createdAt: clock,
    updatedAt: clock,
  })
  const agents = new Map([
    ['bot-a', { id: 'bot-a', name: '狸猫', ownerUserId: 'user-a' }],
    ['bot-b', { id: 'bot-b', name: '柴犬', ownerUserId: 'user-a' }],
    ['bot-other', { id: 'bot-other', name: 'Other', ownerUserId: 'user-b' }],
  ])
  const adapter = createFakeExecutorAdapter(options.online !== false, {
    activeWindow: options.activeWindow,
    windows: options.windows,
  })
  const bindings = createComputerBindingService({
    store,
    agents: { getAgent: (agentId) => agents.get(agentId) ?? null },
    executors: {
      getExecutor: adapter.getExecutor,
      isOnline: adapter.isOnline,
    },
    now: () => clock,
    generateId: () => `binding-${++idSequence}`,
  })
  const leases = createComputerControlLeaseService({
    store,
    now: () => clock,
    generateId: () => `lease-${++idSequence}`,
  })
  const approvalNotifierRecords: ComputerApprovalRequestRecord[] = []
  const { store: approvalStore } = createInMemoryComputerApprovalStore()
  const approvals = createComputerApprovalService({
    store: approvalStore,
    pollIntervalMs: 20,
    now: () => clock,
    generateId: () => `approval-${++idSequence}`,
    approvalTimeoutMs: options.approvalsTimeoutMs ?? 5_000,
    notifier: ({ record }) => {
      approvalNotifierRecords.push(record)
    },
    publishInteractionEvent: () => undefined,
  })
  const events = createComputerEventService({
    now: () => clock,
    generateId: () => `event-id-${++idSequence}`,
  })
  const toolService = createComputerToolService({
    store,
    bindings,
    leases,
    approvals,
    events,
    executors: adapter,
    featureGate: () => options.featureEnabled === false
      ? { enabled: false, reason: 'experimental.computerUse.disabled_by_user' }
      : { enabled: true },
    now: () => clock,
    generateId: () => `id-${++idSequence}`,
    sleep: async (ms) => {
      clock = new Date(Date.parse(clock) + ms).toISOString()
    },
    agentNameResolver: (agentId) => agents.get(agentId)?.name,
  })
  await bindings.createBinding('user-a', 'computer-1', { agentId: 'bot-a', permissions })
  await bindings.createBinding('user-a', 'computer-1', { agentId: 'bot-b', permissions })
  return {
    store,
    state,
    adapter,
    bindings,
    leases,
    approvals,
    approvalNotifierRecords,
    events,
    toolService,
    getClock: () => clock,
    setClock: (value: string) => { clock = value },
    advanceClock: (ms: number) => { clock = new Date(Date.parse(clock) + ms).toISOString() },
  }
}

test('read-only screenshot runs without lease, screenshot is size checked, and audit/events are redacted', async () => {
  const harness = await createHarness()
  const output = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.screenshot',
    args: { maxLongEdge: 1280 },
    workspaceId: 'ws-1',
    workspaceSessionId: 'session-1',
  })
  assert.equal(output.ok, true)
  if (!output.ok) return
  assert.equal(typeof output.result.imageBase64, 'string')
  assert.equal(harness.adapter.calls.length, 1)
  assert.equal(harness.adapter.calls[0]?.leaseId, undefined)
  assert.equal(harness.adapter.calls[0]?.call.tool, 'computer.screenshot')

  const recent = harness.events.getRecentEvents('computer-1', 20)
  assert.ok(recent.some((event) => event.type === 'action_start'))
  assert.ok(recent.some((event) => event.type === 'action_end'))
  const audits = await harness.state.audits
  const actionAudit = audits.find((audit) => audit.eventType === 'computer.action')
  assert.ok(actionAudit)
  assert.equal(auditContainsSecret(actionAudit, output.result.imageBase64 as string), false)
})

test('computer.type never writes typed text into audits, events or response', async () => {
  const harness = await createHarness()
  const secretText = 'hunter2-secret-密码'
  const output = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.type',
    args: { text: secretText },
    workspaceSessionId: 'session-1',
  })
  assert.equal(output.ok, true)
  if (!output.ok) return
  assert.deepEqual(output.result, {
    actionId: output.actionId,
    typedChars: secretText.length,
    redacted: true,
  })
  assert.equal(JSON.stringify(output).includes(secretText), false)

  const audits = await harness.state.audits
  assert.equal(JSON.stringify(audits).includes(secretText), false)
  const typeAudit = audits.find((audit) => audit.eventType === 'computer.action' && audit.metadata?.tool === 'computer.type')
  assert.ok(typeAudit)
  assert.deepEqual(typeAudit.metadata?.argsSummary, { length: secretText.length, secret: false, submit: false })

  const events = harness.events.getRecentEvents('computer-1', 50)
  assert.equal(JSON.stringify(events).includes(secretText), false)
  assert.ok(events.some((event) => event.type === 'type' && event.data?.chars === secretText.length && event.data?.redacted === true))
})

test('input tools auto-acquire lease, second BOT gets control_busy, human takeover yields BOT and blocks reacquire until explicit request', async () => {
  const harness = await createHarness()
  const first = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 100, y: 120 },
    promptRequestId: 'prompt-1',
  })
  assert.equal(first.ok, true)
  assert.ok(harness.adapter.calls[0]?.leaseId)
  assert.equal(harness.adapter.calls[0]?.leaseGeneration, 1)

  const busy = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-b',
    tool: 'computer.click',
    args: { x: 100, y: 120 },
    promptRequestId: 'prompt-b',
  })
  assert.equal(busy.ok, false)
  if (!busy.ok) {
    assert.equal(busy.error.code, 'control_busy')
    assert.equal(busy.error.retryable, true)
    assert.equal(busy.error.details?.holder?.actorType, 'bot')
    assert.equal(busy.error.details?.holder?.id, 'bot-a')
  }

  const takeover = await harness.leases.takeover({
    computerId: 'computer-1',
    requester: { kind: 'human', userId: 'user-a', connectionId: 'viewer-1', label: 'Owner Mac' },
  })
  assert.equal(takeover.ok, true)
  assert.equal(takeover.ok && takeover.lease.epoch, 2)

  const afterTakeover = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 100, y: 120 },
    promptRequestId: 'prompt-1',
  })
  assert.equal(afterTakeover.ok, false)
  if (!afterTakeover.ok) assert.equal(afterTakeover.error.code, 'control_lost')

  const humanRelease = await harness.leases.release({
    computerId: 'computer-1',
    holderKind: 'human',
    holderUserId: 'user-a',
    holderConnectionId: 'viewer-1',
    reason: 'released',
  })
  assert.equal(humanRelease.ok, true)

  // Same prompt turn stays yielded after the human releases.
  const stillYielded = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 100, y: 120 },
    promptRequestId: 'prompt-1',
  })
  assert.equal(stillYielded.ok, false)
  if (!stillYielded.ok) assert.equal(stillYielded.error.code, 'control_lost')

  // Explicit request_control (or next prompt turn) can reacquire once the human released.
  const requestControl = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.request_control',
    args: {},
    promptRequestId: 'prompt-1',
  })
  assert.equal(requestControl.ok, true)
  if (requestControl.ok) {
    assert.equal(typeof requestControl.result.leaseId, 'string')
    assert.equal(requestControl.result.epoch, 3)
  }

  const afterExplicit = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 100, y: 120 },
    promptRequestId: 'prompt-1',
  })
  assert.equal(afterExplicit.ok, true)

  // While human holds the lease, BOT request_control also gets control_busy and never preempts.
  const humanAgain = await harness.leases.takeover({
    computerId: 'computer-1',
    requester: { kind: 'human', userId: 'user-a', connectionId: 'viewer-1', label: 'Owner Mac' },
  })
  assert.equal(humanAgain.ok, true)
  const botRequest = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-b',
    tool: 'computer.request_control',
    args: { waitForFreeMs: 300 },
    promptRequestId: 'prompt-b',
  })
  assert.equal(botRequest.ok, false)
  if (!botRequest.ok) {
    assert.equal(botRequest.error.code, 'control_busy')
    assert.equal(botRequest.error.details?.holder?.actorType, 'human')
  }
  const leaseState = await harness.leases.getLeaseState({ computerId: 'computer-1' })
  assert.equal(leaseState.status, 'controlled')
  assert.equal(leaseState.holder?.kind, 'human')
})


const targetTestWindow: ComputerWindowInfo = {
  windowId: '4242',
  appName: 'Notes',
  bundleId: 'com.apple.Notes',
  title: 'Scratch',
  bounds: { x: 120, y: 140, width: 640, height: 480 },
  displayId: 'main',
  isActive: false,
  isOnScreen: true,
}

test('read_window is read-only (no lease), requires windowInfo permission, and never accepts caller identity', async () => {
  const harness = await createHarness({ windows: [targetTestWindow] })
  const read = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.read_window',
    args: { windowId: '4242', maxDepth: 4 },
    workspaceSessionId: 'session-window',
  })
  assert.equal(read.ok, true)
  if (!read.ok) return
  assert.equal(read.result.snapshotId, 'snap-000001-action')
  assert.equal(harness.adapter.calls.length, 1)
  assert.equal(harness.adapter.calls[0]?.call.tool, 'computer.read_window')
  assert.equal(harness.adapter.calls[0]?.leaseId, undefined)
  assert.equal(harness.adapter.leaseStates.length, 0)
  assert.deepEqual(harness.adapter.calls[0]?.call.targetPolicy, { sensitiveActions: 'ask', sensitiveApprovalGranted: false })

  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  if (binding.ok && binding.value.binding) {
    await harness.bindings.updateBinding('user-a', 'computer-1', binding.value.binding.id, {
      permissions: { windowInfo: false },
    })
  }
  const denied = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.read_window',
    args: { windowId: '4242' },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error.code, 'permission_denied')
  assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 1)

  const spoofed = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000001-action', ref: 'e2', action: 'press', botId: 'bot-b' },
  })
  assert.equal(spoofed.ok, false)
  if (!spoofed.ok) assert.equal(spoofed.error.code, 'invalid_arguments')
})

test('read_window classifies the target app/sensitive window, fails closed when the window cannot be confirmed, and never leaks snapshot values into audit/events', async () => {
  const secretValue = 'snapshot-only-secret-value'
  const harness = await createHarness({ windows: [targetTestWindow] })
  const originalExecute = harness.adapter.executeTool.bind(harness.adapter)
  let executionCount = 0
  harness.adapter.executeTool = async (computerId, payload) => {
    if (payload.call.tool === 'computer.read_window') executionCount += 1
    const response = await originalExecute(computerId, payload)
    if (payload.call.tool === 'computer.read_window' && response.ok) {
      response.result = {
        ...(response.result ?? {}),
        elements: [{ ref: 'e1', role: 'AXStaticText', value: secretValue }],
      }
    }
    return response
  }
  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  const bindingId = binding.ok && binding.value.binding ? binding.value.binding.id : 'binding-1'

  // Denied app is rejected before any worker read.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, { permissions: { deniedApps: ['notes'] } })
  const denied = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.error.code, 'permission_denied')
    assert.match(denied.error.message, /app_denied/)
  }
  assert.equal(executionCount, 0)

  // allowedApps excluding the target app is rejected.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, { permissions: { deniedApps: [], allowedApps: ['safari'] } })
  const notAllowed = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(notAllowed.ok, false)
  if (!notAllowed.ok) {
    assert.equal(notAllowed.error.code, 'permission_denied')
    assert.match(notAllowed.error.message, /app_not_allowed/)
  }
  assert.equal(executionCount, 0)

  // Sensitive app requires the existing owner approval before read; approval is single-use and policy-scoped.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, {
    permissions: { deniedApps: [], allowedApps: undefined, sensitiveActions: 'ask' },
  })
  harness.adapter.listWindows = async () => [{ ...targetTestWindow, appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' }]
  const pending = harness.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' }, sessionId: 'session-main-read',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 1)
  const approval = harness.approvalNotifierRecords[0]!
  assert.equal(approval.tool, 'computer.read_window')
  assert.equal(approval.reason, 'sensitive_app_requires_approval')
  assert.match(approval.title, /读取指定窗口/)
  assert.equal(executionCount, 0)
  assert.equal(harness.adapter.calls.length, 0)
  const approved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
  assert.equal(approved.ok, true)
  const read = await pending
  assert.equal(read.ok, true)
  if (!read.ok) return
  assert.equal(executionCount, 1)
  assert.deepEqual(harness.adapter.calls[0]?.call.targetPolicy, { sensitiveActions: 'ask', sensitiveApprovalGranted: true })
  // The tool result deliberately carries snapshot values for the caller, but audits/events never do.
  assert.equal(JSON.stringify(read.result).includes(secretValue), true)
  assert.equal(JSON.stringify(await harness.state.audits).includes(secretValue), false)
  assert.equal(JSON.stringify(harness.events.getRecentEvents('computer-1', 50)).includes(secretValue), false)

  // Missing listWindows, listWindows failure, missing target and incomplete metadata all fail closed.
  const noList = await createHarness()
  const noListResult = await noList.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(noListResult.ok, false)
  if (!noListResult.ok) assert.equal(noListResult.error.code, 'action_failed')
  assert.equal(noList.adapter.calls.length, 0)

  const failingList = await createHarness({ windows: [targetTestWindow] })
  failingList.adapter.listWindows = async () => { throw new Error('window enumeration failed') }
  const failedListResult = await failingList.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(failedListResult.ok, false)
  if (!failedListResult.ok) assert.match(failedListResult.error.message, /无法确认目标窗口/)
  assert.equal(failingList.adapter.calls.length, 0)

  const missingWindow = await createHarness({ windows: [] })
  const missingResult = await missingWindow.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(missingResult.ok, false)
  if (!missingResult.ok) assert.equal(missingResult.error.code, 'window_not_found')
  assert.equal(missingWindow.adapter.calls.length, 0)

  const incompleteMeta = await createHarness({ windows: [{ ...targetTestWindow, appName: '', bundleId: '', title: '' }] })
  const incompleteResult = await incompleteMeta.toolService.handleToolCall({
    ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.read_window', args: { windowId: '4242' },
  })
  assert.equal(incompleteResult.ok, false)
  if (!incompleteResult.ok) assert.equal(incompleteResult.error.code, 'action_failed')
  assert.equal(incompleteMeta.adapter.calls.length, 0)
})

test('act_window acquires a lease, classifies the target window app (not the frontmost), and passes target policy to worker', async () => {
  const frontmost: ComputerWindowInfo = { ...targetTestWindow, windowId: '9999', appName: 'TextEdit', bundleId: 'com.apple.TextEdit', isActive: true }
  const harness = await createHarness({ activeWindow: frontmost, windows: [targetTestWindow] })
  const output = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000001-action', ref: 'e2', action: 'press' },
    workspaceId: 'ws-1',
    workspaceSessionId: 'session-window',
  })
  assert.equal(output.ok, true)
  if (!output.ok) return
  assert.equal(output.result.executed, true)
  assert.equal(output.result.changed, true)
  assert.equal(harness.adapter.calls.length, 1)
  const call = harness.adapter.calls[0]!
  assert.equal(call.call.tool, 'computer.act_window')
  assert.ok(call.leaseId)
  assert.equal(call.leaseGeneration, 1)
  assert.deepEqual(call.call.targetPolicy, {
    sensitiveActions: 'ask',
    sensitiveApprovalGranted: false,
  })
  assert.equal(harness.adapter.leaseStates.some((message) => message.status === 'controlled' && message.holder?.actorType === 'bot'), true)
  const audits = await harness.state.audits
  const actionAudit = audits.find((audit) => audit.eventType === 'computer.action' && audit.metadata?.tool === 'computer.act_window')
  assert.ok(actionAudit)
  assert.deepEqual(actionAudit.metadata?.argsSummary, {
    windowId: '4242',
    snapshotId: 'snap-000001-action',
    ref: 'e2',
    action: 'press',
  })

  // Missing target window is rejected before any lease or worker dispatch.
  const callsBefore = harness.adapter.calls.length
  const missing = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '7777', snapshotId: 'snap-000001-action', ref: 'e2', action: 'press' },
  })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.error.code, 'window_not_found')
  assert.equal(harness.adapter.calls.length, callsBefore)
})

test('act_window honours deniedApps/allowedApps and asks owner approval for a sensitive target window; typed text stays hidden', async () => {
  const secretText = 'top-secret-window-text'
  const harness = await createHarness({ windows: [targetTestWindow] })
  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  const bindingId = binding.ok && binding.value.binding ? binding.value.binding.id : 'binding-1'

  // set_text is an input action: the worker result is returned and the secret text never reaches audit/events/response.
  const setText = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000002-action', ref: 'e3', action: 'set_text', text: secretText },
    workspaceSessionId: 'session-window',
  })
  assert.equal(setText.ok, true)
  assert.equal(JSON.stringify(setText).includes(secretText), false)
  const audits = await harness.state.audits
  assert.equal(JSON.stringify(audits).includes(secretText), false)
  const lastCall = harness.adapter.calls.at(-1)!
  assert.deepEqual(lastCall.call.targetPolicy, { sensitiveActions: 'ask', sensitiveApprovalGranted: false })
  const recentEvents = harness.events.getRecentEvents('computer-1', 50)
  assert.equal(JSON.stringify(recentEvents).includes(secretText), false)

  // deniedApps denies the target window app before dispatch.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, { permissions: { deniedApps: ['notes'] } })
  const callsBeforeDeny = harness.adapter.calls.length
  const denied = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000003-action', ref: 'e2', action: 'press' },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.error.code, 'permission_denied')
    assert.match(denied.error.message, /app_denied/)
  }
  assert.equal(harness.adapter.calls.length, callsBeforeDeny)

  // allowedApps that excludes the target app also denies.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, { permissions: { deniedApps: [], allowedApps: ['safari'] } })
  const notAllowed = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000004-action', ref: 'e2', action: 'press' },
  })
  assert.equal(notAllowed.ok, false)
  if (!notAllowed.ok) {
    assert.equal(notAllowed.error.code, 'permission_denied')
    assert.match(notAllowed.error.message, /app_not_allowed/)
  }

  // Sensitive target app with sensitiveActions=ask requires the existing owner approval before dispatch.
  await harness.bindings.updateBinding('user-a', 'computer-1', bindingId, {
    permissions: { deniedApps: [], allowedApps: undefined, sensitiveActions: 'ask' },
  })
  // simulate the window list reporting a sensitive app for the same window id
  harness.adapter.listWindows = async () => [{ ...targetTestWindow, appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' }]
  const pending = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.act_window',
    args: { windowId: '4242', snapshotId: 'snap-000005-action', ref: 'e2', action: 'press' },
    sessionId: 'session-main-1',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 1)
  const approval = harness.approvalNotifierRecords[0]!
  assert.equal(approval.tool, 'computer.act_window')
  assert.equal(approval.reason, 'sensitive_app_requires_approval')
  assert.match(approval.title, /指定窗口/)
  assert.equal(JSON.stringify(approval).includes(secretText), false)
  assert.equal(harness.adapter.calls.some((call) => call.call.arguments.snapshotId === 'snap-000005-action'), false)
  const approved = await harness.approvals.resolveApproval({
    approvalId: approval.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(approved.ok, true)
  const approvedOutput = await pending
  assert.equal(approvedOutput.ok, true)
  const approvedCall = harness.adapter.calls.find((call) => call.call.arguments.snapshotId === 'snap-000005-action')
  assert.ok(approvedCall?.leaseId)
  assert.deepEqual(approvedCall?.call.targetPolicy, {
    sensitiveActions: 'ask',
    sensitiveApprovalGranted: true,
  })
})

test('approval policy asks for launch_app/secret/hotkey, rejects without executing, and approves with lease recheck', async () => {
  const harness = await createHarness()
  const rejectedPromise = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.launch_app',
    args: { app: 'Safari' },
    sessionId: 'session-main-1',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 1)
  const firstApproval = harness.approvalNotifierRecords[0]!
  assert.equal(firstApproval.tool, 'computer.launch_app')
  assert.match(firstApproval.title, /Safari/)
  const rejected = await harness.approvals.resolveApproval({
    approvalId: firstApproval.approvalId,
    decision: 'reject',
    userId: 'user-a',
  })
  assert.equal(rejected.ok, true)
  const rejectedOutput = await rejectedPromise
  assert.equal(rejectedOutput.ok, false)
  if (!rejectedOutput.ok) assert.equal(rejectedOutput.error.code, 'approval_rejected')
  assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.launch_app').length, 0)

  const approvedPromise = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.launch_app',
    args: { app: 'Safari' },
    sessionId: 'session-main-1',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 2)
  const secondApproval = harness.approvalNotifierRecords[1]!
  // A second concurrent approval for the same BOT is rate limited while one is pending.
  const concurrent = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.type',
    args: { text: 'secret', secret: true },
  })
  assert.equal(concurrent.ok, false)
  if (!concurrent.ok) assert.equal(concurrent.error.code, 'rate_limited')

  const approvedResolution = await harness.approvals.resolveApproval({
    approvalId: secondApproval.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(approvedResolution.ok, true)
  const approvedOutput = await approvedPromise
  assert.equal(approvedOutput.ok, true)
  if (approvedOutput.ok) assert.equal(approvedOutput.result.launched, true)
  const launchCall = harness.adapter.calls.find((call) => call.call.tool === 'computer.launch_app')
  assert.ok(launchCall?.leaseId)
})

test('pre-approval risk checks use executor active-window metadata for sensitive and denied apps', async () => {
  const activeWindow: ComputerWindowInfo = {
    windowId: 'window-1',
    appName: '1Password',
    bundleId: 'com.1password.1password',
    title: 'Vault',
    bounds: { x: 100, y: 100, width: 900, height: 600 },
    displayId: 'main',
    isActive: true,
    isOnScreen: true,
  }
  const harness = await createHarness({ activeWindow })
  const pending = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 120, y: 140 },
    workspaceSessionId: 'session-sensitive',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 1)
  const approval = harness.approvalNotifierRecords[0]!
  assert.equal(approval.tool, 'computer.click')
  assert.equal(approval.reason, 'sensitive_app_requires_approval')
  const rejected = await harness.approvals.resolveApproval({
    approvalId: approval.approvalId,
    decision: 'reject',
    userId: 'user-a',
  })
  assert.equal(rejected.ok, true)
  const rejectedOutput = await pending
  assert.equal(rejectedOutput.ok, false)
  if (!rejectedOutput.ok) assert.equal(rejectedOutput.error.code, 'approval_rejected')
  assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.click').length, 0)

  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  if (binding.ok && binding.value.binding) {
    await harness.bindings.updateBinding('user-a', 'computer-1', binding.value.binding.id, {
      permissions: { deniedApps: ['1password'] },
    })
  }
  const denied = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 120, y: 140 },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.error.code, 'permission_denied')
    assert.match(denied.error.message, /app_denied/)
  }
  assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.click').length, 0)
})

test('takeover while waiting for approval cancels the approval and returns control_lost', async () => {
  const harness = await createHarness()
  const pending = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.type',
    args: { text: 'hunter2', secret: true },
    promptRequestId: 'prompt-secret',
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(harness.approvalNotifierRecords.length, 1)
  const takeover = await harness.leases.takeover({
    computerId: 'computer-1',
    requester: { kind: 'human', userId: 'user-a', connectionId: 'viewer-1', label: 'Owner' },
  })
  assert.equal(takeover.ok, true)
  const output = await pending
  assert.equal(output.ok, false)
  if (!output.ok) assert.equal(output.error.code, 'control_lost')
  const audits = await harness.state.audits
  assert.equal(JSON.stringify(audits).includes('hunter2'), false)
})

test('feature gate, executor mismatch, permission scope and rate limits produce structured errors', async () => {
  const disabled = await createHarness({ featureEnabled: false })
  const disabledOutput = await disabled.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.info',
    args: {},
  })
  assert.equal(disabledOutput.ok, false)
  if (!disabledOutput.ok) assert.equal(disabledOutput.error.code, 'feature_disabled')

  const harness = await createHarness()
  const mismatch = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    executorId: 'other-executor',
    tool: 'computer.info',
    args: {},
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) assert.equal(mismatch.error.code, 'computer_owner_mismatch')

  const wrongOwner = await harness.toolService.handleToolCall({
    ownerUserId: 'user-b',
    botId: 'bot-other',
    tool: 'computer.info',
    args: {},
  })
  assert.equal(wrongOwner.ok, false)
  if (!wrongOwner.ok) assert.ok(['computer_not_bound', 'computer_owner_mismatch'].includes(wrongOwner.error.code))

  // Narrow binding permissions and assert denial applies on the next call.
  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  if (binding.ok && binding.value.binding) {
    await harness.bindings.updateBinding('user-a', 'computer-1', binding.value.binding.id, {
      permissions: { input: false },
    })
  }
  const denied = await harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool: 'computer.click',
    args: { x: 1, y: 2 },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error.code, 'permission_denied')

  // Screenshot rate limit: 2/sec on bot-b (bot-a permissions have screenshot enabled).
  await harness.bindings.updateBinding('user-a', 'computer-1', binding.ok && binding.value.binding ? binding.value.binding.id : 'binding-1', {
    permissions: { input: true, screenshot: true },
  })
  const first = await harness.toolService.handleToolCall({ ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.screenshot', args: {} })
  const second = await harness.toolService.handleToolCall({ ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.screenshot', args: {} })
  const third = await harness.toolService.handleToolCall({ ownerUserId: 'user-a', botId: 'bot-a', tool: 'computer.screenshot', args: {} })
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(third.ok, false)
  if (!third.ok) {
    assert.equal(third.error.code, 'rate_limited')
    assert.ok((third.error.details?.retryAfterMs ?? 0) > 0)
  }
})

const sensitiveTargetWindow: ComputerWindowInfo = {
  ...targetTestWindow,
  appName: '1Password',
  bundleId: 'com.1password.1password',
  title: 'Vault',
}

const startWindowApproval = async (
  harness: Awaited<ReturnType<typeof createHarness>>,
  tool: 'computer.read_window' | 'computer.act_window',
  sessionId: string,
) => {
  harness.adapter.listWindows = async () => [sensitiveTargetWindow]
  const pending = harness.toolService.handleToolCall({
    ownerUserId: 'user-a',
    botId: 'bot-a',
    tool,
    args: tool === 'computer.read_window'
      ? { windowId: '4242' }
      : { windowId: '4242', snapshotId: 'snap-approved', ref: 'e2', action: 'press' },
    sessionId,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  const approval = harness.approvalNotifierRecords.at(-1)
  assert.ok(approval)
  assert.equal(approval.tool, tool)
  assert.equal(approval.reason, 'sensitive_app_requires_approval')
  return { pending, approval }
}

const activeBindingId = async (harness: Awaited<ReturnType<typeof createHarness>>) => {
  const binding = await harness.bindings.getBotComputer('user-a', 'bot-a')
  assert.equal(binding.ok, true)
  assert.ok(binding.ok && binding.value.binding)
  return binding.ok && binding.value.binding ? binding.value.binding.id : ''
}

const rebindToSecondComputer = async (harness: Awaited<ReturnType<typeof createHarness>>) => {
  const revoked = await harness.bindings.revokeBinding('user-a', 'computer-1', await activeBindingId(harness))
  assert.equal(revoked.ok, true)
  await harness.store.createOrUpdateComputer({
    id: 'computer-2',
    ownerUserId: 'user-a',
    name: 'Second Mac',
    platform: 'macos',
    approvalStatus: 'approved',
    approvalAttempts: 0,
    accessPolicy: { allowRemoteDesktop: true, allowAgentControl: true },
    leaseEpoch: 0,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  })
  const created = await harness.bindings.createBinding('user-a', 'computer-2', { agentId: 'bot-a', permissions })
  assert.equal(created.ok, true)
}

test('post-approval read_window rechecks latest permissions, binding, computer and target with zero execution on stale approval', async () => {
  // Permission tightened while waiting: windowInfo disabled.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.read_window', 'session-read-revoke-perm')
    await harness.bindings.updateBinding('user-a', 'computer-1', await activeBindingId(harness), { permissions: { windowInfo: false } })
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /permission_denied/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 0)
  }

  // Target app added to deniedApps while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.read_window', 'session-read-revoke-app')
    await harness.bindings.updateBinding('user-a', 'computer-1', await activeBindingId(harness), { permissions: { deniedApps: ['1password'] } })
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /app_denied/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 0)
  }

  // Binding revoked while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.read_window', 'session-read-revoke-binding')
    const revoked = await harness.bindings.revokeBinding('user-a', 'computer-1', await activeBindingId(harness))
    assert.equal(revoked.ok, true)
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) assert.equal(output.error.code, 'permission_denied')
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 0)
  }

  // Bot switched to another computer while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.read_window', 'session-read-rebind')
    await rebindToSecondComputer(harness)
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /绑定或电脑已变更/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 0)
  }

  // Target window swapped / disappeared / list failed while waiting.
  for (const stage of ['changed_app', 'missing', 'failed_list'] as const) {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.read_window', `session-read-target-${stage}`)
    if (stage === 'changed_app') {
      harness.adapter.listWindows = async () => [{ ...sensitiveTargetWindow, appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' }]
    } else if (stage === 'missing') {
      harness.adapter.listWindows = async () => []
    } else {
      harness.adapter.listWindows = async () => { throw new Error('window enumeration failed') }
    }
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      if (stage === 'changed_app') {
        assert.equal(output.error.code, 'permission_denied')
        assert.match(output.error.message, /目标窗口已变更/)
      } else if (stage === 'missing') {
        assert.equal(output.error.code, 'window_not_found')
      } else {
        assert.equal(output.error.code, 'action_failed')
      }
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.read_window').length, 0)
  }
})

test('post-approval act_window rechecks latest permissions, binding, computer and target with zero execution on stale approval', async () => {
  // Permission tightened while waiting: input disabled.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.act_window', 'session-act-revoke-perm')
    await harness.bindings.updateBinding('user-a', 'computer-1', await activeBindingId(harness), { permissions: { input: false } })
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /permission_denied/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.act_window').length, 0)
  }

  // Target app added to deniedApps while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.act_window', 'session-act-revoke-app')
    await harness.bindings.updateBinding('user-a', 'computer-1', await activeBindingId(harness), { permissions: { deniedApps: ['1password'] } })
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /app_denied/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.act_window').length, 0)
  }

  // Binding revoked while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.act_window', 'session-act-revoke-binding')
    const revoked = await harness.bindings.revokeBinding('user-a', 'computer-1', await activeBindingId(harness))
    assert.equal(revoked.ok, true)
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) assert.equal(output.error.code, 'permission_denied')
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.act_window').length, 0)
  }

  // Bot switched to another computer while waiting.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.act_window', 'session-act-rebind')
    await rebindToSecondComputer(harness)
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /绑定或电脑已变更/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.act_window').length, 0)
  }

  // Target window swapped while waiting: must not execute the approved snapshot against another app.
  {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, 'computer.act_window', 'session-act-target-changed')
    harness.adapter.listWindows = async () => [{ ...sensitiveTargetWindow, appName: 'Notes', bundleId: 'com.apple.Notes', title: 'Scratch' }]
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, false)
    if (!output.ok) {
      assert.equal(output.error.code, 'permission_denied')
      assert.match(output.error.message, /目标窗口已变更/)
    }
    assert.equal(harness.adapter.calls.filter((call) => call.call.tool === 'computer.act_window').length, 0)
  }
})

test('normal window approval executes exactly once with freshly re-evaluated permissions and target', async () => {
  for (const tool of ['computer.read_window', 'computer.act_window'] as const) {
    const harness = await createHarness({ windows: [targetTestWindow] })
    const { pending, approval } = await startWindowApproval(harness, tool, `session-normal-${tool}`)
    let listCalls = 1
    const baseListWindows = harness.adapter.listWindows!
    harness.adapter.listWindows = async (computerId) => {
      listCalls += 1
      return baseListWindows(computerId)
    }
    assert.equal(harness.approvalNotifierRecords.length, 1)
    // Update unrelated permissions while waiting; the fresh policy must be used for dispatch.
    const updated = await harness.bindings.updateBinding('user-a', 'computer-1', await activeBindingId(harness), {
      permissions: { deniedApps: ['notes'] },
    })
    assert.equal(updated.ok, true)
    const resolved = await harness.approvals.resolveApproval({ approvalId: approval.approvalId, decision: 'approve', userId: 'user-a' })
    assert.equal(resolved.ok, true)
    const output = await pending
    assert.equal(output.ok, true)
    const calls = harness.adapter.calls.filter((call) => call.call.tool === tool)
    assert.equal(calls.length, 1)
    assert.ok(listCalls >= 2)
    assert.deepEqual(calls[0]?.call.targetPolicy, {
      deniedApps: ['notes'],
      sensitiveActions: 'ask',
      sensitiveApprovalGranted: true,
    })
    assert.equal(harness.approvalNotifierRecords.length, 1)
    const audits = await harness.state.audits
    const actionAudits = audits.filter((audit) => audit.eventType === 'computer.action' && audit.metadata?.tool === tool)
    assert.equal(actionAudits.length, 1)
    assert.equal(actionAudits[0]?.metadata?.outcome, 'ok')
  }
})

const auditContainsSecret = (audit: { metadata?: Record<string, unknown> }, secret: string) => (
  JSON.stringify(audit.metadata ?? {}).includes(secret)
)
