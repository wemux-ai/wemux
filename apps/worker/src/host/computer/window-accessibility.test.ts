import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerHostCapabilities, ComputerToolCallContext } from '@shared/types'
import { buildHostCapabilities } from '../host-capabilities'
import { createHostComputerController } from './controller'
import { createFakeHostComputerDriver } from './fake-driver'
import { createFakeWindowAccessibilityDriver, type FakeWindowAccessibilityDriver } from './fake-window-accessibility'
import { createLocalComputerActionHub } from './local-action-events'
import type { HostComputerDriver } from './types'

const createCapabilities = (): ComputerHostCapabilities => ({
  ...buildHostCapabilities({ platform: 'darwin', hostVersion: 'test', driver: 'fake' }),
  screen: {
    available: true,
    permission: 'granted',
    displays: [{ id: 'fake-display-1', width: 1920, height: 1080, scale: 1, primary: true }],
    encoders: ['h264', 'jpeg'],
    maxFps: 30,
  },
  input: {
    available: true,
    permission: 'granted',
    methods: ['pointer', 'keyboard', 'text'],
    secureDesktopUnsupported: true,
  },
})

const createHarness = (options: { actDelayMs?: number } = {}) => {
  const capabilities = createCapabilities()
  const fakeHost = createFakeHostComputerDriver({ capabilities })
  const windowAccessibility: FakeWindowAccessibilityDriver = createFakeWindowAccessibilityDriver({
    ...(options.actDelayMs ? { actDelayMs: options.actDelayMs } : {}),
  })
  const driver: HostComputerDriver = { ...fakeHost, windowAccessibility }
  const hub = createLocalComputerActionHub({ now: () => Date.parse('2026-12-29T00:00:00.000Z') })
  let idSequence = 0
  const controller = createHostComputerController({
    driver,
    computerId: 'computer-1',
    now: () => '2026-12-29T00:00:00.000Z',
    generateId: () => `id-${++idSequence}`,
    onLocalActionEvent: (event) => {
      hub.publish(event)
    },
  })
  return { controller, driver, fakeHost, windowAccessibility, hub }
}

const makeRequest = (
  requestId: string,
  tool: ComputerToolCallContext['tool'],
  args: Record<string, unknown>,
  overrides: Omit<Partial<Parameters<ReturnType<typeof createHostComputerController>['handleRequest']>[0]>, 'call'> & {
    call?: Partial<ComputerToolCallContext>
  } = {},
) => {
  const { call: callOverrides, ...messageOverrides } = overrides
  return {
    executorId: 'computer-1',
    requestId,
    call: {
      requestId,
      computerId: 'computer-1',
      botId: 'bot-a',
      ownerUserId: 'user-a',
      workspaceId: 'ws-1',
      workspaceSessionId: 'ws-session-1',
      tool,
      arguments: args,
      ...(tool === 'computer.read_window' || tool === 'computer.act_window'
        ? { targetPolicy: { sensitiveActions: 'ask' as const } }
        : {}),
      timeoutMs: 15_000,
      at: '2026-12-29T00:00:00.000Z',
      ...callOverrides,
    },
    at: '2026-12-29T00:00:00.000Z',
    ...messageOverrides,
  }
}

const grantBotLease = (
  controller: ReturnType<typeof createHostComputerController>,
  leaseId = 'lease-1',
  generation = 1,
  expiresAt = '2099-01-01T00:00:00.000Z',
) => {
  controller.applyLeaseState({
    status: 'controlled',
    leaseId,
    generation,
    epoch: generation,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt,
  })
}

const leaseFields = { leaseId: 'lease-1', leaseGeneration: 1, leaseEpoch: 1 }

test('read_window needs no lease; act_window requires a matching lease and performs exactly one verified AX press', async () => {
  const { controller, windowAccessibility, hub } = createHarness()

  const read = await controller.handleRequest(makeRequest('req-read-1', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(read.ok, true)
  if (!read.ok) return
  const snapshotId = read.result?.snapshotId as string
  assert.match(snapshotId, /^snap-/)
  const elements = read.result?.elements as Array<{ ref: string; role: string; title?: string; actions?: string[] }>
  assert.equal(elements[0]?.role, 'AXWindow')
  assert.deepEqual(elements[2], {
    ref: 'e2',
    parentRef: 'e0',
    depth: 1,
    role: 'AXButton',
    title: 'Increment',
    description: 'Increments the counter',
    enabled: true,
    bounds: { x: 200, y: 240, width: 120, height: 32 },
    actions: ['AXPress'],
  })
  assert.equal(read.result?.window && (read.result.window as { windowId: string }).windowId, 'fake-window-2')
  assert.equal(read.result?.coordinateSpace, 'logical')
  assert.equal(hub.getRecent().length, 0, 'read-only snapshot must not emit overlay action events')

  const noLease = await controller.handleRequest(makeRequest('req-act-nolease', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(noLease.ok, false)
  if (!noLease.ok) assert.equal(noLease.error?.code, 'control_lost')
  assert.equal(windowAccessibility.state.pressed, 0)

  grantBotLease(controller)
  const acted = await controller.handleRequest(makeRequest('req-act-1', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(acted.ok, true)
  if (!acted.ok) return
  assert.equal(acted.result?.executed, true)
  assert.equal(acted.result?.changed, true)
  const diff = acted.result?.diff as { changed: number; target?: { roleAfter?: string; titleChanged?: boolean } }
  assert.equal(diff.changed, 1, 'the AXStaticText counter value is the changed node')
  assert.equal(diff.target?.roleAfter, 'AXButton')
  assert.equal(diff.target?.titleChanged, false)
  assert.deepEqual(acted.result?.release, { snapshotConsumed: true, inputsReleased: true })
  // No element titles/values in the action result or worker events; only counts, roles and ids.
  const resultText = JSON.stringify(acted.result)
  assert.equal(resultText.includes('Increment'), false)
  assert.equal(resultText.includes('Count: 1'), false)
  const clickEvent = (acted.events ?? []).find((event) => event.type === 'click')
  assert.deepEqual(
    {
      x: clickEvent?.data?.x,
      y: clickEvent?.data?.y,
      windowPoint: clickEvent?.data?.windowPoint,
      windowId: clickEvent?.data?.windowId,
      windowBounds: clickEvent?.data?.windowBounds,
      displayId: clickEvent?.data?.displayId,
      input: clickEvent?.data?.input,
      changed: clickEvent?.data?.changed,
    },
    {
      x: 260,
      y: 256,
      windowPoint: { x: 100, y: 136 },
      windowId: 'fake-window-2',
      windowBounds: { x: 160, y: 120, width: 1024, height: 720 },
      displayId: 'fake-display-1',
      input: 'press',
      changed: true,
    },
  )
  assert.equal(windowAccessibility.state.pressed, 1)
  assert.equal(windowAccessibility.state.count, 1)

  // Local overlay events: click then action_end, with coordinates, target window, display, session and outcome.
  const local = hub.getRecent()
  assert.deepEqual(local.map((event) => event.kind), ['click', 'idle'])
  const clickLocal = local[0]!
  assert.equal(clickLocal.v, 1)
  assert.equal(clickLocal.origin, 'native-action')
  assert.equal(clickLocal.authoritative, true)
  assert.equal(clickLocal.emittedAt, Date.parse('2026-12-29T00:00:00.000Z'))
  // Agent Cursor overlay v1 wire fields: desktop-logical point + click button/count.
  assert.deepEqual(clickLocal.point, { space: 'desktop-logical', x: 260, y: 256, displayId: 'fake-display-1' })
  assert.deepEqual(clickLocal.click, { button: 'left', count: 1 })
  assert.deepEqual(clickLocal.actor, { actorType: 'bot', id: 'bot-a' })
  assert.deepEqual(clickLocal.windowPoint, { x: 100, y: 136 })
  assert.deepEqual(clickLocal.target, {
    windowId: 'fake-window-2',
    bounds: { x: 160, y: 120, width: 1024, height: 720 },
    displayId: 'fake-display-1',
  })
  // sessionId is the opaque per-action overlay session; call-scoped ids and free-form fields are not forwarded.
  assert.equal(clickLocal.sessionId, 'req-act-1')
  assert.deepEqual(Object.keys(clickLocal).sort(), [
    'actor', 'authoritative', 'click', 'emittedAt', 'input', 'kind', 'origin', 'point', 'seq', 'sessionId', 'target', 'v', 'windowPoint',
  ])
  assert.equal(clickLocal.input, 'press')
  assert.equal(local[1]?.kind, 'idle')
  assert.equal(local[1]?.sessionId, 'req-act-1')
  assert.equal(local[1]?.outcome, 'changed')
  const localJson = JSON.stringify(local)
  for (const forbidden of ['Increment', 'Count:', 'Message', 'Static label', 'AXStaticText', 'AXButton']) {
    assert.equal(localJson.includes(forbidden), false, `local overlay event leaked ${forbidden}`)
  }

  // Snapshot is one-shot: replaying it (even under a new requestId) is rejected without another AX action.
  const replay = await controller.handleRequest(makeRequest('req-act-replay', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(replay.ok, false)
  if (!replay.ok) assert.equal(replay.error?.code, 'stale_snapshot')
  assert.equal(windowAccessibility.state.pressed, 1)

  // Read back shows the changed UI value.
  const reread = await controller.handleRequest(makeRequest('req-read-2', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(reread.ok, true)
  if (reread.ok) {
    const nodes = reread.result?.elements as Array<{ ref: string; value?: string }>
    assert.equal(nodes.find((node) => node.ref === 'e1')?.value, 'Count: 1')
    assert.notEqual(reread.result?.digest, read.result?.digest)
  }
})

test('set_text writes one field once and never copies typed text into results, events, or local overlay events', async () => {
  const { controller, windowAccessibility, hub } = createHarness()
  const secret = 'hello secret 秘密'
  const read = await controller.handleRequest(makeRequest('req-read-text', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(read.ok, true)
  if (!read.ok) return
  grantBotLease(controller)
  const acted = await controller.handleRequest(makeRequest('req-act-text', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: read.result?.snapshotId,
    ref: 'e3',
    action: 'set_text',
    text: secret,
  }, leaseFields))
  assert.equal(acted.ok, true)
  if (!acted.ok) return
  assert.equal(windowAccessibility.state.text, secret)
  assert.equal(windowAccessibility.state.textWrites, 1)
  assert.equal(acted.result?.changed, true)
  assert.equal(acted.result?.action, 'set_text')
  const diff = acted.result?.diff as { target?: { valueChanged: boolean; valueLengthBefore?: number; valueLengthAfter?: number } }
  assert.equal(diff.target?.valueChanged, true)
  assert.equal(diff.target?.valueLengthBefore, 'initial'.length)
  assert.equal(diff.target?.valueLengthAfter, secret.length)
  assert.equal(JSON.stringify(acted.result).includes(secret), false)
  assert.equal(JSON.stringify(acted.result).includes('initial'), false)
  assert.equal(JSON.stringify(acted.events ?? []).includes(secret), false)
  const local = hub.getRecent()
  assert.equal(JSON.stringify(local).includes(secret), false)
  assert.equal(local.some((event) => event.input === 'set_text' && event.kind === 'click'), true)
  assert.equal(local.at(-1)?.kind, 'idle')
  assert.equal(local.at(-1)?.outcome, 'changed')
})

test('unsupported elements, stale snapshots and target changes stop before any input is sent', async () => {
  const { controller, windowAccessibility, hub } = createHarness()
  grantBotLease(controller)
  const readSnapshot = async (requestId: string) => {
    const result = await controller.handleRequest(makeRequest(requestId, 'computer.read_window', { windowId: 'fake-window-2' }))
    assert.equal(result.ok, true)
    if (!result.ok) throw new Error('read failed')
    return result.result?.snapshotId as string
  }
  const act = (requestId: string, snapshotId: string, ref: string, overrides: { windowId?: string; call?: Partial<ComputerToolCallContext> } = {}) => controller.handleRequest(makeRequest(requestId, 'computer.act_window', {
    windowId: overrides.windowId ?? 'fake-window-2',
    snapshotId,
    ref,
    action: 'press',
  }, { ...leaseFields, ...(overrides.call ? { call: overrides.call } : {}) }))

  // AXStaticText has no AXPress and the disabled button is refused: no input, snapshot still consumed.
  const staticRef = await readSnapshot('req-read-unsupported')
  const unsupported = await act('req-act-unsupported', staticRef, 'e1')
  assert.equal(unsupported.ok, false)
  if (!unsupported.ok) assert.equal(unsupported.error?.code, 'element_action_unsupported')
  const replayStatic = await act('req-act-unsupported-replay', staticRef, 'e1')
  assert.equal(replayStatic.ok, false)
  if (!replayStatic.ok) assert.equal(replayStatic.error?.code, 'stale_snapshot')

  const disabledRef = await readSnapshot('req-read-disabled')
  const disabled = await act('req-act-disabled', disabledRef, 'e4')
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.error?.code, 'element_action_unsupported')

  // Wrong window id for the snapshot.
  const wrongWindowRef = await readSnapshot('req-read-wrong-window')
  const wrongWindow = await act('req-act-wrong-window', wrongWindowRef, 'e2', { windowId: 'another-window' })
  assert.equal(wrongWindow.ok, false)
  if (!wrongWindow.ok) assert.equal(wrongWindow.error?.code, 'stale_snapshot')

  // TTL expiry.
  const expiringRef = await readSnapshot('req-read-expiring')
  windowAccessibility.expireSnapshots()
  const expired = await act('req-act-expired', expiringRef, 'e2')
  assert.equal(expired.ok, false)
  if (!expired.ok) assert.equal(expired.error?.code, 'stale_snapshot')

  // Window moved/resized between read and act.
  const movedRef = await readSnapshot('req-read-moved')
  windowAccessibility.setWindowPatch({ bounds: { x: 200, y: 140, width: 1024, height: 720 } })
  const moved = await act('req-act-moved', movedRef, 'e2')
  assert.equal(moved.ok, false)
  if (!moved.ok) assert.equal(moved.error?.code, 'target_changed')

  // External UI change after the snapshot was taken.
  windowAccessibility.restoreWindow()
  const externalRef = await readSnapshot('req-read-external')
  windowAccessibility.markExternalChange()
  const external = await act('req-act-external', externalRef, 'e2')
  assert.equal(external.ok, false)
  if (!external.ok) assert.equal(external.error?.code, 'target_changed')

  // Window closed between read and act.
  const closedRef = await readSnapshot('req-read-closed')
  windowAccessibility.removeWindow()
  const closed = await act('req-act-closed', closedRef, 'e2')
  assert.equal(closed.ok, false)
  if (!closed.ok) assert.equal(closed.error?.code, 'target_changed')

  assert.equal(windowAccessibility.state.pressed, 0)
  assert.equal(windowAccessibility.actions.some((action) => action.type === 'act'), false)
  assert.equal(hub.getRecent().some((event) => event.kind === 'click'), false)
})

test('permission loss and live target policy deny or ask before the action is sent', async () => {
  const { controller, windowAccessibility } = createHarness()
  grantBotLease(controller)
  const read = async (requestId: string) => {
    const result = await controller.handleRequest(makeRequest(requestId, 'computer.read_window', { windowId: 'fake-window-2' }))
    return result
  }
  const act = (requestId: string, snapshotId: string, overrides: { call?: Partial<ComputerToolCallContext> } = {}) => controller.handleRequest(makeRequest(requestId, 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId,
    ref: 'e2',
    action: 'press',
  }, { ...leaseFields, ...(overrides.call ? { call: overrides.call } : {}) }))

  const first = await read('req-read-perm')
  assert.equal(first.ok, true)
  if (!first.ok) return
  windowAccessibility.setAccessibilityGranted(false)
  const revoked = await act('req-act-revoked', first.result?.snapshotId as string)
  assert.equal(revoked.ok, false)
  if (!revoked.ok) assert.equal(revoked.error?.code, 'accessibility_permission_denied')
  assert.equal(windowAccessibility.getSnapshotCount(), 0)
  const readRevoked = await read('req-read-revoked')
  assert.equal(readRevoked.ok, false)
  if (!readRevoked.ok) assert.equal(readRevoked.error?.code, 'accessibility_permission_denied')

  // Sensitive target window requires an explicit approval flag before reading and before acting.
  windowAccessibility.setAccessibilityGranted(true)
  windowAccessibility.setWindowPatch({ appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' })
  const sensitiveReadDenied = await read('req-read-sensitive-denied')
  assert.equal(sensitiveReadDenied.ok, false)
  if (!sensitiveReadDenied.ok) assert.equal(sensitiveReadDenied.error?.code, 'approval_required')
  assert.equal(windowAccessibility.state.pressed, 0)

  const approvedRead = (requestId: string) => controller.handleRequest(makeRequest(requestId, 'computer.read_window', { windowId: 'fake-window-2' }, {
    call: { targetPolicy: { sensitiveActions: 'ask', sensitiveApprovalGranted: true } },
  }))
  const sensitiveRead = await approvedRead('req-read-sensitive')
  assert.equal(sensitiveRead.ok, true)
  if (!sensitiveRead.ok) return
  const needsApproval = await act('req-act-sensitive-ask', sensitiveRead.result?.snapshotId as string, {
    call: { targetPolicy: { sensitiveActions: 'ask' } },
  })
  assert.equal(needsApproval.ok, false)
  if (!needsApproval.ok) assert.equal(needsApproval.error?.code, 'approval_required')
  assert.equal(windowAccessibility.state.pressed, 0)

  const sensitiveRead2 = await approvedRead('req-read-sensitive-2')
  assert.equal(sensitiveRead2.ok, true)
  if (!sensitiveRead2.ok) return
  const approved = await act('req-act-sensitive-approved', sensitiveRead2.result?.snapshotId as string, {
    call: { targetPolicy: { sensitiveActions: 'ask', sensitiveApprovalGranted: true } },
  })
  assert.equal(approved.ok, true)
  assert.equal(windowAccessibility.state.pressed, 1)

  const sensitiveRead3 = await approvedRead('req-read-sensitive-3')
  assert.equal(sensitiveRead3.ok, true)
  if (!sensitiveRead3.ok) return
  const denied = await act('req-act-denied', sensitiveRead3.result?.snapshotId as string, {
    call: { targetPolicy: { deniedApps: ['1password'], sensitiveActions: 'ask', sensitiveApprovalGranted: true } },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error?.code, 'permission_denied')
  assert.equal(windowAccessibility.state.pressed, 1)
})

test('human takeover aborts an in-flight window action, releases snapshots, and reports the stop to the overlay', async () => {
  const { controller, windowAccessibility, hub } = createHarness({ actDelayMs: 40 })
  grantBotLease(controller)
  const read = await controller.handleRequest(makeRequest('req-read-takeover', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(read.ok, true)
  if (!read.ok) return

  const pending = controller.handleRequest(makeRequest('req-act-takeover', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: read.result?.snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  await new Promise((resolve) => setTimeout(resolve, 10))
  controller.applyLeaseState({
    status: 'controlled',
    leaseId: 'lease-human',
    generation: 2,
    epoch: 2,
    holderActorType: 'human',
    holderActorId: 'user-a',
  })
  const result = await pending
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error?.code, 'control_lost')
  assert.equal(windowAccessibility.state.pressed, 0)
  assert.equal(windowAccessibility.actions.some((action) => action.type === 'act'), false)
  assert.ok(windowAccessibility.getReleases() >= 1)
  assert.equal(windowAccessibility.getSnapshotCount(), 0)
  const stop = hub.getRecent().find((event) => event.kind === 'stop')
  assert.equal(stop?.stopReason, 'takeover')
  assert.equal(stop?.sessionId, 'req-act-takeover')
  assert.equal('workspaceSessionId' in (stop ?? {}), false)
  assert.deepEqual(Object.keys(stop ?? {}).sort(), [
    'actor', 'authoritative', 'emittedAt', 'kind', 'origin', 'seq', 'sessionId', 'stopReason', 'v',
  ])
  assert.equal(hub.getRecent().some((event) => event.kind === 'click'), false)

  // After takeover the old lease tokens are refused locally.
  const reread = await controller.handleRequest(makeRequest('req-read-after-takeover', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(reread.ok, true)
  if (!reread.ok) return
  const afterTakeover = await controller.handleRequest(makeRequest('req-act-after-takeover', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: reread.result?.snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(afterTakeover.ok, false)
  if (!afterTakeover.ok) assert.equal(afterTakeover.error?.code, 'control_busy')
  assert.equal(windowAccessibility.state.pressed, 0)
})

test('lease release, lease expiry, and emergency reset each stop further sends and clear cached snapshots', async () => {
  // Lease release from the control plane.
  const releasedHarness = createHarness()
  grantBotLease(releasedHarness.controller)
  const read = await releasedHarness.controller.handleRequest(makeRequest('req-read-release', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(read.ok, true)
  if (!read.ok) return
  releasedHarness.controller.applyLeaseState({ status: 'free' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(releasedHarness.windowAccessibility.getSnapshotCount(), 0)
  assert.equal(releasedHarness.hub.getRecent().at(-1)?.kind, 'stop')
  assert.equal(releasedHarness.hub.getRecent().at(-1)?.stopReason, 'released')
  const afterRelease = await releasedHarness.controller.handleRequest(makeRequest('req-act-after-release', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: read.result?.snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(afterRelease.ok, false)
  if (!afterRelease.ok) assert.equal(afterRelease.error?.code, 'control_lost')
  assert.equal(releasedHarness.windowAccessibility.state.pressed, 0)

  // Expired lease (expiresAt in the past).
  const expiredHarness = createHarness()
  expiredHarness.controller.applyLeaseState({
    status: 'controlled',
    leaseId: 'lease-1',
    generation: 1,
    epoch: 1,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt: '2000-01-01T00:00:00.000Z',
  })
  const expiredRead = await expiredHarness.controller.handleRequest(makeRequest('req-read-expired', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(expiredRead.ok, true)
  if (!expiredRead.ok) return
  const afterExpiry = await expiredHarness.controller.handleRequest(makeRequest('req-act-expired-lease', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: expiredRead.result?.snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(afterExpiry.ok, false)
  if (!afterExpiry.ok) assert.equal(afterExpiry.error?.code, 'control_lost')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(expiredHarness.windowAccessibility.getSnapshotCount(), 0)
  assert.equal(expiredHarness.hub.getRecent().at(-1)?.stopReason, 'lease_expired')
  assert.equal(expiredHarness.windowAccessibility.state.pressed, 0)

  // Emergency stop / local reset.
  const stopHarness = createHarness()
  grantBotLease(stopHarness.controller)
  const stopRead = await stopHarness.controller.handleRequest(makeRequest('req-read-stop', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(stopRead.ok, true)
  if (!stopRead.ok) return
  stopHarness.controller.reset('emergency_stop')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(stopHarness.windowAccessibility.getSnapshotCount(), 0)
  assert.ok(stopHarness.windowAccessibility.getReleases() >= 1)
  assert.equal(stopHarness.hub.getRecent().at(-1)?.kind, 'stop')
  assert.equal(stopHarness.hub.getRecent().at(-1)?.stopReason, 'emergency_stop')
  const afterStop = await stopHarness.controller.handleRequest(makeRequest('req-act-after-stop', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: stopRead.result?.snapshotId,
    ref: 'e2',
    action: 'press',
  }, leaseFields))
  assert.equal(afterStop.ok, false)
  if (!afterStop.ok) assert.equal(afterStop.error?.code, 'control_lost')
  assert.equal(stopHarness.windowAccessibility.state.pressed, 0)
})

test('normal field becoming secure after snapshot stops before write; secure reads omit value and report subrole', async () => {
  const { controller, windowAccessibility, hub } = createHarness()
  grantBotLease(controller)
  const normal = await controller.handleRequest(makeRequest('req-read-normal-field', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(normal.ok, true)
  if (!normal.ok) return
  const normalField = (normal.result?.elements as Array<{ ref: string; value?: string; subrole?: string }>).find((element) => element.ref === 'e3')
  assert.equal(normalField?.value, 'initial')
  assert.equal(normalField?.subrole, undefined)

  // Same ref/role, but the live subrole becomes AXSecureTextField after the snapshot.
  windowAccessibility.setFieldSecure(true)
  const secretWrite = 'must-not-write-into-secure'
  const blocked = await controller.handleRequest(makeRequest('req-act-field-became-secure', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: normal.result?.snapshotId,
    ref: 'e3',
    action: 'set_text',
    text: secretWrite,
  }, leaseFields))
  assert.equal(blocked.ok, false)
  if (!blocked.ok) assert.equal(blocked.error?.code, 'target_changed')
  assert.equal(windowAccessibility.state.textWrites, 0)
  assert.equal(windowAccessibility.state.text, 'initial')
  assert.equal(windowAccessibility.actions.some((action) => action.type === 'act'), false)
  assert.equal(hub.getRecent().length, 0)
  assert.equal(JSON.stringify(blocked).includes(secretWrite), false)

  // A fresh read reports the secure subrole, omits the value and still never emits local events.
  const secure = await controller.handleRequest(makeRequest('req-read-secure-field', 'computer.read_window', { windowId: 'fake-window-2' }))
  assert.equal(secure.ok, true)
  if (!secure.ok) return
  const secureField = (secure.result?.elements as Array<{ ref: string; role: string; subrole?: string; value?: string }>).find((element) => element.ref === 'e3')
  assert.equal(secureField?.role, 'AXTextField')
  assert.equal(secureField?.subrole, 'AXSecureTextField')
  assert.equal(secureField?.value, undefined)
  assert.equal(JSON.stringify(secure.result).includes('initial'), false)
  assert.equal(hub.getRecent().length, 0)

  // Even a snapshot taken while secure cannot be used for set_text.
  const secureAct = await controller.handleRequest(makeRequest('req-act-secure', 'computer.act_window', {
    windowId: 'fake-window-2',
    snapshotId: secure.result?.snapshotId,
    ref: 'e3',
    action: 'set_text',
    text: secretWrite,
  }, leaseFields))
  assert.equal(secureAct.ok, false)
  if (!secureAct.ok) assert.equal(secureAct.error?.code, 'element_action_unsupported')
  assert.equal(windowAccessibility.state.textWrites, 0)
  assert.equal(JSON.stringify(secureAct).includes(secretWrite), false)
})

test('read_window requires confirmable target policy and a non-aborted signal before touching the fake driver', async () => {
  const { controller, windowAccessibility } = createHarness()
  const missingPolicyBase = makeRequest('req-read-no-policy', 'computer.read_window', { windowId: 'fake-window-2' })
  const missingPolicy = await controller.handleRequest({
    ...missingPolicyBase,
    call: { ...missingPolicyBase.call, targetPolicy: undefined },
  })
  assert.equal(missingPolicy.ok, false)
  if (!missingPolicy.ok) assert.equal(missingPolicy.error?.code, 'permission_denied')

  const deniedBase = makeRequest('req-read-denied-app', 'computer.read_window', { windowId: 'fake-window-2' })
  const denied = await controller.handleRequest({
    ...deniedBase,
    call: { ...deniedBase.call, targetPolicy: { deniedApps: ['safari'], sensitiveActions: 'ask' } },
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error?.code, 'permission_denied')

  const askBase = makeRequest('req-read-ask-app', 'computer.read_window', { windowId: 'fake-window-2' })
  windowAccessibility.setWindowPatch({ appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' })
  const ask = await controller.handleRequest({
    ...askBase,
    call: { ...askBase.call, targetPolicy: { sensitiveActions: 'ask' } },
  })
  assert.equal(ask.ok, false)
  if (!ask.ok) assert.equal(ask.error?.code, 'approval_required')

  // Controller owns abort signals internally; verify the fake driver itself also refuses an aborted signal
  // before recording/reading anything.
  const aborted = new AbortController()
  aborted.abort()
  const readHarness = createHarness()
  const blocked = await readHarness.windowAccessibility.readWindow({
    windowId: 'fake-window-2',
    targetPolicy: { sensitiveActions: 'ask' },
    signal: aborted.signal,
  }).then(() => null, (error: { code?: string }) => error)
  assert.equal(blocked?.code, 'control_lost')
  assert.equal(readHarness.windowAccessibility.actions.some((action) => action.type === 'read'), false)
})
