import assert from 'node:assert/strict'
import test from 'node:test'

import type { ComputerHostCapabilities } from '@shared/types'
import { buildHostCapabilities } from '../host-capabilities'
import { createHostComputerController } from './controller'
import { createFakeHostComputerDriver } from './fake-driver'

const createCapabilities = (): ComputerHostCapabilities => ({
  ...buildHostCapabilities({ platform: 'darwin', hostVersion: 'test', driver: 'fake' }),
  screen: {
    available: true,
    permission: 'granted',
    displays: [
      { id: 'main', width: 3024, height: 1964, scale: 2, primary: true },
      { id: 'side', width: 1920, height: 1080, scale: 1, primary: false },
    ],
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

const createHarness = () => {
  let clock = '2026-12-18T00:00:00.000Z'
  let idSequence = 0
  const driver = createFakeHostComputerDriver({ capabilities: createCapabilities() })
  const controller = createHostComputerController({
    driver,
    computerId: 'computer-1',
    now: () => clock,
    generateId: () => `id-${++idSequence}`,
  })
  return {
    driver,
    controller,
    advanceClock: (ms: number) => { clock = new Date(Date.parse(clock) + ms).toISOString() },
  }
}

const request = (overrides: Partial<Parameters<ReturnType<typeof createHostComputerController>['handleRequest']>[0]> = {}) => ({
  executorId: 'computer-1',
  requestId: 'req-1',
  call: {
    requestId: 'req-1',
    computerId: 'computer-1',
    botId: 'bot-a',
    ownerUserId: 'user-a',
    tool: 'computer.info' as const,
    arguments: {},
    timeoutMs: 10_000,
    at: '2026-12-18T00:00:00.000Z',
  },
  at: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

const grantBotLease = (
  controller: ReturnType<typeof createHostComputerController>,
  leaseId = 'lease-1',
  generation = 1,
) => {
  controller.applyLeaseState({
    status: 'controlled',
    leaseId,
    generation,
    epoch: generation,
    holderActorType: 'bot',
    holderActorId: 'bot-a',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })
}

test('worker controller handles read-only info/screenshot without lease and maps normalized coordinates', async () => {
  const { controller } = createHarness()
  const info = await controller.handleRequest(request())
  assert.equal(info.ok, true)
  if (info.ok) {
    assert.equal((info.result?.displays as Array<{ displayId: string }>)[0]?.displayId, 'main')
    assert.equal((info.result?.permissions as { screenRecording: boolean }).screenRecording, true)
  }

  const screenshot = await controller.handleRequest(request({
    requestId: 'req-shot',
    call: { ...request().call, requestId: 'req-shot', tool: 'computer.screenshot', arguments: { maxLongEdge: 1280 } },
  }))
  assert.equal(screenshot.ok, true)
  if (screenshot.ok) {
    assert.equal(typeof screenshot.result?.imageBase64, 'string')
    assert.equal(screenshot.result?.coordinateSpace, 'logical')
    assert.ok((screenshot.result?.imageWidth as number) <= 1280)
  }

  grantBotLease(controller, 'lease-move', 2)
  const move = await controller.handleRequest(request({
    requestId: 'req-move',
    leaseId: 'lease-move',
    leaseGeneration: 2,
    leaseEpoch: 2,
    call: {
      ...request().call,
      requestId: 'req-move',
      tool: 'computer.move',
      arguments: { x: 0.5, y: 0.5, coordinateSpace: 'normalized', displayId: 'side' },
    },
  }))
  assert.equal(move.ok, true)
  if (move.ok) {
    const cursor = move.result?.cursor as { x: number; y: number; displayId: string }
    // main logical width = 1512; side origin.x = 1512, side logical width = 1920 -> 1512 + 960
    assert.equal(cursor.x, 2472)
    assert.equal(cursor.y, 540)
    assert.equal(cursor.displayId, 'side')
  }
})

test('worker controller fails closed without matching lease and rejects input while human controls', async () => {
  const { controller } = createHarness()
  const noLease = await controller.handleRequest(request({
    requestId: 'req-click-nolease',
    call: { ...request().call, requestId: 'req-click-nolease', tool: 'computer.click', arguments: { x: 10, y: 10 } },
  }))
  assert.equal(noLease.ok, false)
  if (!noLease.ok) assert.equal(noLease.error?.code, 'control_lost')

  grantBotLease(controller, 'lease-1', 1)
  const wrongEpoch = await controller.handleRequest(request({
    requestId: 'req-click-wrong',
    leaseId: 'lease-1',
    leaseGeneration: 9,
    call: { ...request().call, requestId: 'req-click-wrong', tool: 'computer.click', arguments: { x: 10, y: 10 } },
  }))
  assert.equal(wrongEpoch.ok, false)
  if (!wrongEpoch.ok) assert.equal(wrongEpoch.error?.code, 'control_lost')

  controller.applyLeaseState({
    status: 'controlled',
    leaseId: 'lease-human',
    generation: 3,
    epoch: 3,
    holderActorType: 'human',
    holderActorId: 'user-a',
  })
  const humanHolds = await controller.handleRequest(request({
    requestId: 'req-click-human',
    leaseId: 'lease-human',
    leaseGeneration: 3,
    call: { ...request().call, requestId: 'req-click-human', tool: 'computer.click', arguments: { x: 10, y: 10 } },
  }))
  assert.equal(humanHolds.ok, false)
  if (!humanHolds.ok) assert.equal(humanHolds.error?.code, 'control_busy')
})

test('worker controller is idempotent per requestId and redacts typed text from events/results', async () => {
  const { controller, driver } = createHarness()
  grantBotLease(controller, 'lease-1', 1)
  const clickRequest = request({
    requestId: 'req-click-1',
    leaseId: 'lease-1',
    leaseGeneration: 1,
    call: { ...request().call, requestId: 'req-click-1', tool: 'computer.click', arguments: { x: 100, y: 150 } },
  })
  const first = await controller.handleRequest(clickRequest)
  const duplicate = await controller.handleRequest(clickRequest)
  assert.equal(first.ok, true)
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.actionId, first.actionId)
  assert.equal(driver.actions.filter((action) => action.type === 'click').length, 1)

  const secretText = 'hunter2-秘密'
  const typeResult = await controller.handleRequest(request({
    requestId: 'req-type-1',
    leaseId: 'lease-1',
    leaseGeneration: 1,
    call: {
      ...request().call,
      requestId: 'req-type-1',
      tool: 'computer.type',
      arguments: { text: secretText },
    },
  }))
  assert.equal(typeResult.ok, true)
  if (typeResult.ok) {
    assert.equal(typeResult.result?.typedChars, secretText.length)
    assert.equal(JSON.stringify(typeResult.result).includes(secretText), false)
    assert.equal(JSON.stringify(typeResult.events ?? []).includes(secretText), false)
    const typeEvent = (typeResult.events ?? []).find((event) => event.type === 'type')
    assert.deepEqual(typeEvent?.data, {
      chars: secretText.length,
      redacted: true,
      typing: true,
      targetApp: 'TextEdit',
    })
  }
})

test('human takeover aborts in-progress typing with partial control_lost and releases modifiers', async () => {
  const { controller, driver } = createHarness()
  grantBotLease(controller, 'lease-1', 1)
  const text = 'abcdefghijklmnopqrstuvwxyz'
  const pending = controller.handleRequest(request({
    requestId: 'req-type-takeover',
    leaseId: 'lease-1',
    leaseGeneration: 1,
    call: {
      ...request().call,
      requestId: 'req-type-takeover',
      tool: 'computer.type',
      arguments: { text, intervalMs: 20 },
    },
  }))
  await new Promise((resolve) => setTimeout(resolve, 55))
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
  if (!result.ok) {
    assert.equal(result.error?.code, 'control_lost')
    assert.equal(result.error?.details?.partial, true)
  }
  const typedCount = driver.actions.filter((action) => action.type === 'type').length
  assert.ok(typedCount > 0 && typedCount < text.length)
  assert.equal(driver.actions.some((action) => action.type === 'release_modifiers'), true)
})

test('worker controller maps sensitive permission failures and launch_app behavior', async () => {
  const { controller } = createHarness()
  grantBotLease(controller, 'lease-1', 1)
  const launch = await controller.handleRequest(request({
    requestId: 'req-launch',
    leaseId: 'lease-1',
    leaseGeneration: 1,
    call: {
      ...request().call,
      requestId: 'req-launch',
      tool: 'computer.launch_app',
      arguments: { app: 'Safari' },
    },
  }))
  assert.equal(launch.ok, true)
  if (launch.ok) {
    assert.equal(launch.result?.launched, true)
  }
  const notFound = await controller.handleRequest(request({
    requestId: 'req-launch-missing',
    leaseId: 'lease-1',
    leaseGeneration: 1,
    call: {
      ...request().call,
      requestId: 'req-launch-missing',
      tool: 'computer.launch_app',
      arguments: { app: 'not-found-app' },
    },
  }))
  assert.equal(notFound.ok, false)
  if (!notFound.ok) assert.equal(notFound.error?.code, 'app_not_found')
})
