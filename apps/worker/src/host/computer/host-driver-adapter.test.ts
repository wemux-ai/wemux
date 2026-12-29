import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerToolCallContext } from '@shared/types'
import { FakeHostDriver } from '../drivers/fake-driver'
import { createHostComputerController } from './controller'
import { createHostDriverComputerToolAdapter } from './host-driver-adapter'

const createHarness = async () => {
  const hostDriver = new FakeHostDriver()
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })
  return { hostDriver, driver, controller }
}

const request = (tool: ComputerToolCallContext['tool'], args: Record<string, unknown> = {}) => {
  const requestId = `req-${tool}-${JSON.stringify(args)}`
  return {
    executorId: 'computer-1',
    requestId,
    call: {
      requestId,
      computerId: 'computer-1',
      botId: 'bot-a',
      ownerUserId: 'user-a',
      tool,
      arguments: args,
      ...(tool === 'computer.read_window' || tool === 'computer.act_window'
        ? { targetPolicy: { sensitiveActions: 'ask' as const } }
        : {}),
      timeoutMs: 10_000,
      at: '2026-12-18T00:00:00.000Z',
    },
    at: '2026-12-18T00:00:00.000Z',
  }
}

test('host-driver adapter exposes window list and active window metadata for read-only computer tools', async () => {
  const { driver, controller } = await createHarness()

  const activeWindow = await driver.getActiveWindow()
  assert.equal(activeWindow?.appName, 'TextEdit')
  assert.equal(activeWindow?.windowId, 'fake-window-1')
  assert.equal(activeWindow?.isActive, true)

  const windows = await driver.listWindows()
  assert.deepEqual(windows.map((window) => window.windowId), ['fake-window-1', 'fake-window-2'])
  const allWindows = await driver.listWindows({ includeOffscreen: true })
  assert.deepEqual(allWindows.map((window) => window.windowId), ['fake-window-1', 'fake-window-2', 'fake-window-3'])

  const listResult = await controller.handleRequest(request('computer.list_windows', { app: 'safari' }))
  assert.equal(listResult.ok, true)
  if (listResult.ok) {
    const list = listResult.result?.windows as Array<{ windowId: string; appName: string }>
    assert.deepEqual(list.map((window) => window.windowId), ['fake-window-2'])
    assert.equal(list[0]?.appName, 'Safari')
  }

  const offscreenResult = await controller.handleRequest(request('computer.list_windows', { includeOffscreen: true }))
  assert.equal(offscreenResult.ok, true)
  if (offscreenResult.ok) {
    const list = offscreenResult.result?.windows as Array<{ windowId: string }>
    assert.equal(list.length, 3)
  }

  const activeResult = await controller.handleRequest(request('computer.active_window'))
  assert.equal(activeResult.ok, true)
  if (activeResult.ok) {
    const active = activeResult.result?.window as { windowId: string; bundleId?: string }
    assert.equal(active.windowId, 'fake-window-1')
    assert.equal(active.bundleId, 'com.apple.TextEdit')
  }

  const infoResult = await controller.handleRequest(request('computer.info', { include: ['activeWindow'] }))
  assert.equal(infoResult.ok, true)
  if (infoResult.ok) {
    const infoWindow = infoResult.result?.activeWindow as { windowId: string }
    assert.equal(infoWindow.windowId, 'fake-window-1')
  }
})

test('host-driver adapter maps window enumeration errors to structured action_failed errors', async () => {
  const hostDriver = new FakeHostDriver()
  hostDriver.listWindows = async () => {
    throw new Error('window enumeration failed')
  }
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })
  const result = await controller.handleRequest(request('computer.list_windows'))
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error?.code, 'action_failed')
    assert.match(result.error?.message ?? '', /window enumeration failed/)
  }
})

test('host-driver adapter exposes window AX read/act through the sidecar contract and maps structured errors', async () => {
  const hostDriver = new FakeHostDriver()
  const targetWindow = {
    windowId: '4242',
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    title: 'Scratch',
    bounds: { x: 120, y: 140, width: 640, height: 480 },
    displayId: 'fake-display-1',
    isActive: false,
    isOnScreen: true,
  }
  const beforeElements = [
    { ref: 'e0', depth: 0, role: 'AXWindow', title: 'Scratch', bounds: { x: 120, y: 140, width: 640, height: 480 } },
    { ref: 'e2', parentRef: 'e0', depth: 1, role: 'AXButton', title: 'Increment', enabled: true, bounds: { x: 160, y: 260, width: 120, height: 32 }, actions: ['AXPress'] },
    { ref: 'e3', parentRef: 'e0', depth: 1, role: 'AXTextField', value: 'initial', bounds: { x: 160, y: 340, width: 240, height: 28 } },
  ]
  const afterElements = [...beforeElements.slice(0, 2), { ...beforeElements[2], value: 'written secret' }]
  let actImpl: (request: { windowId: string; snapshotId: string; ref: string; action: 'press' | 'set_text'; text?: string }) => Promise<unknown> = async (request) => ({
    window: targetWindow,
    snapshotId: request.snapshotId,
    ref: request.ref,
    action: request.action,
    element: { ref: request.ref, role: 'AXTextField', bounds: { x: 160, y: 340, width: 240, height: 28 } },
    before: { elements: beforeElements },
    after: { elements: afterElements },
  })
  Object.assign(hostDriver, {
    listWindows: async () => [targetWindow],
    readWindowAX: async (request: { windowId: string; maxDepth?: number; maxElements?: number }) => ({
      window: targetWindow,
      snapshotId: 'snap-adapter-01',
      elements: beforeElements,
      elementCount: beforeElements.length,
      truncated: false,
      limits: { maxDepth: request.maxDepth ?? 8, maxElements: request.maxElements ?? 250, maxValueChars: 400 },
    }),
    actWindowAX: (request: { windowId: string; snapshotId: string; ref: string; action: 'press' | 'set_text'; text?: string }) => actImpl(request),
  })
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  assert.ok(driver.windowAccessibility)
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })

  const read = await controller.handleRequest(request('computer.read_window', { windowId: '4242', maxDepth: 3 }))
  assert.equal(read.ok, true)
  if (!read.ok) return
  assert.equal(read.result?.snapshotId, 'snap-adapter-01')
  assert.match(String(read.result?.digest), /^[0-9a-f]{16}$/)
  assert.equal((read.result?.limits as { maxDepth: number }).maxDepth, 3)

  controller.applyLeaseState({
    status: 'controlled',
    leaseId: 'lease-1',
    generation: 1,
    epoch: 1,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  const acted = await controller.handleRequest({ ...request('computer.act_window', {
    windowId: '4242',
    snapshotId: 'snap-adapter-01',
    ref: 'e3',
    action: 'set_text',
    text: 'written secret',
  }), leaseId: 'lease-1', leaseGeneration: 1, leaseEpoch: 1 })
  assert.equal(acted.ok, true)
  if (!acted.ok) return
  assert.equal(acted.result?.changed, true)
  const diff = acted.result?.diff as { changed: number; target?: { valueChanged: boolean; valueLengthAfter?: number } }
  assert.equal(diff.changed, 1)
  assert.equal(diff.target?.valueChanged, true)
  assert.equal(diff.target?.valueLengthAfter, 'written secret'.length)
  assert.equal(JSON.stringify(acted.result).includes('written secret'), false)
  assert.notEqual(acted.result?.beforeDigest, acted.result?.afterDigest)

  // Sidecar error code mapping: accessibility_not_trusted -> accessibility_permission_denied.
  actImpl = async () => {
    throw Object.assign(new Error('accessibility_not_trusted'), { code: 'accessibility_not_trusted' })
  }
  const read2 = await controller.handleRequest(request('computer.read_window', { windowId: '4242' }))
  assert.equal(read2.ok, true)
  const denied = await controller.handleRequest({ ...request('computer.act_window', {
    windowId: '4242',
    snapshotId: 'snap-adapter-01',
    ref: 'e3',
    action: 'press',
  }), leaseId: 'lease-1', leaseGeneration: 1, leaseEpoch: 1 })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error?.code, 'accessibility_permission_denied')

  // target_changed after an executed action carries partial=true so callers never retry blindly.
  actImpl = async () => {
    throw Object.assign(new Error('target_changed'), { code: 'target_changed', executed: true })
  }
  const read3 = await controller.handleRequest(request('computer.read_window', { windowId: '4242' }))
  assert.equal(read3.ok, true)
  const changed = await controller.handleRequest({ ...request('computer.act_window', {
    windowId: '4242',
    snapshotId: 'snap-adapter-01',
    ref: 'e2',
    action: 'press',
  }), leaseId: 'lease-1', leaseGeneration: 1, leaseEpoch: 1 })
  assert.equal(changed.ok, false)
  if (!changed.ok) {
    assert.equal(changed.error?.code, 'target_changed')
    assert.equal(changed.error?.details?.partial, true)
  }
})

test('host-driver adapter rechecks live target policy before sending a native AX action', async () => {
  const hostDriver = new FakeHostDriver()
  const targetWindow = {
    windowId: '4242',
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    title: 'Scratch',
    bounds: { x: 120, y: 140, width: 640, height: 480 },
    displayId: 'fake-display-1',
    isActive: false,
    isOnScreen: true,
  }
  let listImpl = async () => [targetWindow]
  let actCalls = 0
  Object.assign(hostDriver, {
    listWindows: async (options?: { includeOffscreen?: boolean }) => listImpl(),
    readWindowAX: async () => ({
      window: targetWindow,
      snapshotId: 'snap-policy-01',
      elements: [
        { ref: 'e0', depth: 0, role: 'AXWindow', title: 'Scratch', bounds: { x: 120, y: 140, width: 640, height: 480 } },
        { ref: 'e2', parentRef: 'e0', depth: 1, role: 'AXButton', title: 'Increment', enabled: true, bounds: { x: 160, y: 260, width: 120, height: 32 }, actions: ['AXPress'] },
      ],
      elementCount: 2,
      truncated: false,
      limits: { maxDepth: 8, maxElements: 250, maxValueChars: 400 },
    }),
    actWindowAX: async (request: { windowId: string; snapshotId: string; ref: string; action: 'press' | 'set_text'; text?: string }) => {
      actCalls += 1
      return {
        window: targetWindow,
        snapshotId: request.snapshotId,
        ref: request.ref,
        action: request.action,
        element: { ref: request.ref, role: 'AXButton', bounds: { x: 160, y: 260, width: 120, height: 32 } },
        before: { elements: [] },
        after: { elements: [] },
      }
    },
  })
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })
  const read = await controller.handleRequest(request('computer.read_window', { windowId: '4242' }))
  assert.equal(read.ok, true)
  if (!read.ok) return
  controller.applyLeaseState({
    status: 'controlled',
    leaseId: 'lease-1',
    generation: 1,
    epoch: 1,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  const denied = await controller.handleRequest({
    ...request('computer.act_window', {
      windowId: '4242',
      snapshotId: read.result?.snapshotId,
      ref: 'e2',
      action: 'press',
    }),
    call: {
      ...request('computer.act_window', {
        windowId: '4242',
        snapshotId: read.result?.snapshotId,
        ref: 'e2',
        action: 'press',
      }).call,
      targetPolicy: { deniedApps: ['notes'], sensitiveActions: 'ask' },
    },
    leaseId: 'lease-1',
    leaseGeneration: 1,
    leaseEpoch: 1,
  })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error?.code, 'permission_denied')
  assert.equal(actCalls, 0, 'denied live target must not reach the native AX action')

  // A window that changed to a non-allowed app between server preflight and execution also stops.
  listImpl = async () => [{ ...targetWindow, appName: 'Safari', bundleId: 'com.apple.Safari' }]
  const notAllowed = await controller.handleRequest({
    ...request('computer.act_window', {
      windowId: '4242',
      snapshotId: read.result?.snapshotId,
      ref: 'e2',
      action: 'press',
    }),
    call: {
      ...request('computer.act_window', {
        windowId: '4242',
        snapshotId: read.result?.snapshotId,
        ref: 'e2',
        action: 'press',
      }).call,
      targetPolicy: { allowedApps: ['notes'], sensitiveActions: 'ask' },
    },
    leaseId: 'lease-1',
    leaseGeneration: 1,
    leaseEpoch: 1,
  })
  assert.equal(notAllowed.ok, false)
  if (!notAllowed.ok) assert.equal(notAllowed.error?.code, 'permission_denied')
  assert.equal(actCalls, 0, 'disallowed live target must not reach the native AX action')
})

test('host-driver adapter rechecks target policy before native read and fails closed when target metadata is missing', async () => {
  const hostDriver = new FakeHostDriver()
  let targetWindow = {
    windowId: '4242',
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    title: 'Scratch',
    bounds: { x: 120, y: 140, width: 640, height: 480 },
    displayId: 'fake-display-1',
    isActive: false,
    isOnScreen: true,
  }
  let readCalls = 0
  Object.assign(hostDriver, {
    listWindows: async () => [targetWindow],
    actWindowAX: async () => { throw new Error('read policy test must not act') },
    readWindowAX: async () => {
      readCalls += 1
      return {
        window: targetWindow,
        snapshotId: 'snap-read-policy',
        elements: [{ ref: 'e0', depth: 0, role: 'AXWindow', title: 'Scratch', bounds: targetWindow.bounds }],
        elementCount: 1,
        truncated: false,
        limits: { maxDepth: 8, maxElements: 250, maxValueChars: 400 },
      }
    },
  })
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  assert.ok(driver.windowAccessibility)
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })
  const readWithPolicy = (requestId: string, targetPolicy?: Record<string, unknown>) => {
    const base = request('computer.read_window', { windowId: '4242' })
    return controller.handleRequest({
      ...base,
      requestId,
      call: {
        ...base.call,
        requestId,
        ...(targetPolicy === undefined ? { targetPolicy: undefined as never } : { targetPolicy }),
      },
    })
  }

  const denied = await readWithPolicy('read-denied', { deniedApps: ['notes'], sensitiveActions: 'ask' })
  assert.equal(denied.ok, false)
  if (!denied.ok) assert.equal(denied.error?.code, 'permission_denied')
  const notAllowed = await readWithPolicy('read-not-allowed', { allowedApps: ['safari'], sensitiveActions: 'ask' })
  assert.equal(notAllowed.ok, false)
  if (!notAllowed.ok) assert.equal(notAllowed.error?.code, 'permission_denied')
  targetWindow = { ...targetWindow, appName: '1Password', bundleId: 'com.1password.1password', title: 'Vault' }
  const ask = await readWithPolicy('read-ask', { sensitiveActions: 'ask' })
  assert.equal(ask.ok, false)
  if (!ask.ok) assert.equal(ask.error?.code, 'approval_required')
  const missingPolicy = await readWithPolicy('read-no-policy', undefined)
  assert.equal(missingPolicy.ok, false)
  if (!missingPolicy.ok) assert.equal(missingPolicy.error?.code, 'permission_denied')
  assert.equal(readCalls, 0, 'denied/ask/missing-policy reads must never reach readWindowAX')

  const approved = await readWithPolicy('read-approved', { sensitiveActions: 'ask', sensitiveApprovalGranted: true })
  assert.equal(approved.ok, true)
  assert.equal(readCalls, 1)

  targetWindow = { ...targetWindow, appName: '', bundleId: '', title: '' }
  const incomplete = await readWithPolicy('read-incomplete', { sensitiveActions: 'ask', sensitiveApprovalGranted: true })
  assert.equal(incomplete.ok, false)
  assert.equal(readCalls, 1, 'incomplete live metadata must not reach readWindowAX')
})

test('delayed live-window preflight stops with zero native AX calls when human takeover happens while waiting (read and act)', async () => {
  const hostDriver = new FakeHostDriver()
  const targetWindow = {
    windowId: '4242',
    appName: 'Notes',
    bundleId: 'com.apple.Notes',
    title: 'Scratch',
    bounds: { x: 120, y: 140, width: 640, height: 480 },
    displayId: 'fake-display-1',
    isActive: false,
    isOnScreen: true,
  }
  const elements = [
    { ref: 'e0', depth: 0, role: 'AXWindow', title: 'Scratch', bounds: targetWindow.bounds },
    { ref: 'e3', parentRef: 'e0', depth: 1, role: 'AXTextField', title: 'Message', value: 'initial', enabled: true, bounds: { x: 160, y: 340, width: 240, height: 28 }, actions: ['AXConfirm'] },
  ]
  let readCalls = 0
  let actCalls = 0
  let listWindowsImpl: () => Promise<unknown[]> = async () => [targetWindow]
  let listCalls = 0
  Object.assign(hostDriver, {
    listWindows: async () => {
      listCalls += 1
      return await listWindowsImpl()
    },
    readWindowAX: async () => {
      readCalls += 1
      return {
        window: targetWindow,
        snapshotId: `snap-delay-${readCalls}`,
        elements,
        elementCount: elements.length,
        truncated: false,
        limits: { maxDepth: 8, maxElements: 250, maxValueChars: 400 },
      }
    },
    actWindowAX: async (req: { windowId: string; snapshotId: string; ref: string; action: 'press' | 'set_text'; text?: string }) => {
      actCalls += 1
      return {
        window: targetWindow,
        snapshotId: req.snapshotId,
        ref: req.ref,
        action: req.action,
        element: { ref: req.ref, role: 'AXTextField', bounds: { x: 160, y: 340, width: 240, height: 28 } },
        before: { elements },
        after: { elements: [{ ...elements[1], value: 'changed' }] },
      }
    },
  })
  const capabilities = await hostDriver.getCapabilities({ hostVersion: 'test' })
  const driver = createHostDriverComputerToolAdapter({ driver: hostDriver, capabilities })
  const controller = createHostComputerController({ driver, computerId: 'computer-1' })
  const grantBot = (leaseId: string, generation: number) => controller.applyLeaseState({
    status: 'controlled',
    leaseId,
    generation,
    epoch: generation,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  const humanTakeover = (generation: number) => controller.applyLeaseState({
    status: 'controlled',
    leaseId: `human-${generation}`,
    generation,
    epoch: generation,
    holderActorType: 'human',
    holderActorId: 'human-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
  const base = (requestId: string, tool: 'computer.read_window' | 'computer.act_window', args: Record<string, unknown>) => {
    const msg = request(tool, args)
    return { ...msg, requestId, call: { ...msg.call, requestId } }
  }

  grantBot('lease-1', 1)
  let releaseReadList!: (value: unknown[]) => void
  listWindowsImpl = () => new Promise<unknown[]>((resolve) => { releaseReadList = resolve })
  const readPending = controller.handleRequest(base('req-read-wait', 'computer.read_window', { windowId: '4242' }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(listCalls, 1, 'read is waiting inside live window preflight')
  humanTakeover(2)
  await new Promise((resolve) => setTimeout(resolve, 0))
  releaseReadList([targetWindow])
  const delayedRead = await readPending
  assert.equal(delayedRead.ok, false)
  if (!delayedRead.ok) {
    assert.equal(delayedRead.error?.code, 'control_lost')
    assert.equal(delayedRead.error?.details?.partial, false)
  }
  assert.equal(readCalls, 0, 'takeover during read preflight must produce zero readWindowAX calls')

  // Grant a fresh bot lease and take a clean snapshot, then delay listWindows for act preflight.
  listWindowsImpl = async () => [targetWindow]
  grantBot('lease-2', 3)
  const cleanRead = await controller.handleRequest(base('req-read-clean', 'computer.read_window', { windowId: '4242' }))
  assert.equal(cleanRead.ok, true)
  if (!cleanRead.ok) return
  assert.equal(readCalls, 1)
  let releaseList!: (value: unknown[]) => void
  const delayedList = new Promise<unknown[]>((resolve) => { releaseList = resolve })
  listWindowsImpl = () => delayedList
  const listCallsBeforeAct = listCalls
  const actBase = base('req-act-wait', 'computer.act_window', {
    windowId: '4242',
    snapshotId: cleanRead.result?.snapshotId,
    ref: 'e3',
    action: 'set_text',
    text: 'must-not-write',
  })
  const actPending = controller.handleRequest({
    ...actBase,
    leaseId: 'lease-2',
    leaseGeneration: 3,
    leaseEpoch: 3,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(listCalls, listCallsBeforeAct + 1, 'act is waiting inside live window preflight')
  humanTakeover(4)
  await new Promise((resolve) => setTimeout(resolve, 0))
  releaseList([targetWindow])
  const delayedAct = await actPending
  assert.equal(delayedAct.ok, false)
  if (!delayedAct.ok) {
    assert.equal(delayedAct.error?.code, 'control_lost')
    assert.equal(delayedAct.error?.details?.partial, false)
  }
  assert.equal(actCalls, 0, 'takeover during act preflight must produce zero actWindowAX calls')
})
