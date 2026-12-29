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
