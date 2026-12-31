import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildFailClosedDarwinCapabilities,
  createDarwinSidecarDriver,
  describeMissingHostDarwinSidecar,
  HOST_DARWIN_SIDECAR_MISSING_DETAIL,
  normalizeSidecarWindowInfo,
  resolveHostNativeBinaryPath,
} from './darwin-sidecar-driver'
import type { HostDriverFrame, HostDriverStatusEvent } from './types'

const waitFor = async <T,>(probe: () => T | undefined | false | null, label = 'condition', timeoutMs = 3_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = probe()
    if (value) {
      return value
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const FIXTURE_SCRIPT = `
import fs from 'node:fs'
import readline from 'node:readline'

const token = process.env.WEMUX_HOST_NATIVE_TOKEN
const logPath = process.env.FAKE_SIDECAR_LOG
const write = (object) => process.stdout.write(JSON.stringify(object) + '\\n')
const logCommand = (command) => {
  if (logPath) fs.appendFileSync(logPath, JSON.stringify(command) + '\\n')
}

const reader = readline.createInterface({ input: process.stdin })
reader.on('line', (line) => {
  let command
  try {
    command = JSON.parse(line)
  } catch {
    write({ id: null, ok: false, error: 'invalid_json' })
    return
  }
  if (command.token !== token) {
    write({ id: command.id ?? null, ok: false, error: 'unauthorized' })
    return
  }
  if (command.type === 'hello') {
    write({
      id: command.id,
      ok: true,
      protocolVersion: 'wemux-host-darwin.v1',
      screenRecording: 'granted',
      accessibility: 'granted',
      displays: [{ id: '1', width: 1512, height: 982, scale: 2, primary: true }],
      encoders: ['h264', 'jpeg'],
    })
    return
  }
  if (command.type === 'permissions') {
    write({ id: command.id, ok: true, screenRecording: 'granted', accessibility: 'granted' })
    return
  }
  if (command.type === 'promptScreenRecording' || command.type === 'promptAccessibility') {
    logCommand(command)
    write({ id: command.id, ok: true, screenRecording: 'granted', accessibility: 'granted' })
    return
  }
  if (command.type === 'windows') {
    logCommand(command)
    write({
      id: command.id,
      ok: true,
      windows: [
        {
          windowId: 101,
          appName: 'TextEdit',
          bundleId: 'com.apple.TextEdit',
          title: 'notes.txt',
          bounds: { x: 10, y: 20, width: 800, height: 600 },
          displayId: '1',
          isActive: true,
          isOnScreen: true,
        },
        {
          windowId: 'bad-window',
          appName: 'NoBounds',
          title: '',
          bounds: {},
          isActive: false,
          isOnScreen: true,
        },
      ],
    })
    return
  }
  if (command.type === 'activeWindow') {
    logCommand(command)
    write({
      id: command.id,
      ok: true,
      window: {
        windowId: '202',
        appName: 'Safari',
        bundleId: 'com.apple.Safari',
        title: 'Docs',
        bounds: { x: 0, y: 0, width: 1440, height: 900 },
        displayId: '1',
        isActive: true,
        isOnScreen: true,
      },
      app: { pid: 42, appName: 'Safari', bundleId: 'com.apple.Safari' },
    })
    return
  }
  if (command.type === 'startCapture') {
    logCommand(command)
    write({ id: command.id, ok: true })
    write({
      type: 'event',
      event: 'frame',
      header: {
        codec: command.config.codec,
        keyframe: true,
        tsMs: 1234,
        width: 640,
        height: 360,
        displayId: '1',
      },
      dataBase64: Buffer.from([1, 2, 3]).toString('base64'),
    })
    return
  }
  if (command.type === 'configure' || command.type === 'input' || command.type === 'releaseAllInput' || command.type === 'stopCapture') {
    logCommand(command)
    write({ id: command.id, ok: true })
    return
  }
  if (command.type === 'stop') {
    logCommand(command)
    write({ id: command.id, ok: true })
    reader.close()
    return
  }
  write({ id: command.id, ok: false, error: 'unknown_command' })
})
`

test('resolveHostNativeBinaryPath honors explicit env paths and macOS-only candidates', () => {
  assert.equal(resolveHostNativeBinaryPath({ platform: 'linux', env: {}, exists: () => true }), null)
  assert.equal(
    resolveHostNativeBinaryPath({
      platform: 'darwin',
      env: { WEMUX_HOST_NATIVE_BINARY: '/custom/bin/wemux-host-darwin' },
      exists: (filePath) => filePath === '/custom/bin/wemux-host-darwin',
    }),
    '/custom/bin/wemux-host-darwin',
  )
  assert.equal(
    resolveHostNativeBinaryPath({
      platform: 'darwin',
      env: { WEMUX_HOST_NATIVE_BINARY: '/missing/wemux-host-darwin' },
      exists: () => false,
      homedir: '/tmp/home',
    }),
    null,
  )
  assert.equal(
    resolveHostNativeBinaryPath({
      platform: 'darwin',
      env: { WEMUX_HOST_NATIVE_DIR: '/sidecar-dir' },
      exists: (filePath) => filePath === '/sidecar-dir/wemux-host-darwin',
    }),
    '/sidecar-dir/wemux-host-darwin',
  )
  const fallback = resolveHostNativeBinaryPath({
    platform: 'darwin',
    env: {},
    exists: (filePath) => filePath.endsWith('/apps/worker/native/host-darwin/build/wemux-host-darwin'),
    homedir: '/tmp/home',
  })
  assert.ok(fallback?.endsWith('/apps/worker/native/host-darwin/build/wemux-host-darwin'))
  const archFallback = resolveHostNativeBinaryPath({
    platform: 'darwin',
    arch: 'x64',
    env: {},
    exists: (filePath) => filePath.endsWith('/apps/worker/native/host-darwin/build/x64/wemux-host-darwin'),
    homedir: '/tmp/home',
  })
  assert.ok(archFallback?.endsWith('/apps/worker/native/host-darwin/build/x64/wemux-host-darwin'))
})

test('standalone worker reports a clear fail-closed sidecar boundary when the binary is missing', async () => {
  const detail = describeMissingHostDarwinSidecar({
    platform: 'darwin',
    env: {},
  })
  assert.equal(detail, HOST_DARWIN_SIDECAR_MISSING_DETAIL)
  assert.match(detail, /Standalone npm\/installer workers do not bundle the macOS sidecar/)
  assert.match(detail, /never compile it at runtime/)
  assert.match(detail, /pnpm build:host-native/)
  assert.match(detail, /WEMUX_HOST_NATIVE_BINARY/)
  assert.match(detail, /fail-closed/)

  const driver = createDarwinSidecarDriver({
    platform: 'darwin',
    env: {},
    exists: () => false,
  })
  assert.equal(driver.isAvailable(), false)
  assert.equal(driver.getDetail(), HOST_DARWIN_SIDECAR_MISSING_DETAIL)
  const capabilities = await driver.getCapabilities({ hostVersion: '0.3.133' })
  assert.equal(capabilities.screen.available, false)
  assert.equal(capabilities.input.available, false)
  const injected = await driver.injectInput({ kind: 'pointer.move', x: 0.1, y: 0.1 })
  assert.equal(injected.ok, false)
  assert.equal(injected.message, HOST_DARWIN_SIDECAR_MISSING_DETAIL)
})

test('darwin sidecar driver speaks token-authenticated local IPC, frames, and mapped input', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wemux-darwin-driver-test-'))
  const fixturePath = path.join(directory, 'fake-sidecar.mjs')
  const logPath = path.join(directory, 'commands.log')
  await writeFile(fixturePath, FIXTURE_SCRIPT, 'utf8')
  const driver = createDarwinSidecarDriver({
    binaryPath: process.execPath,
    spawnArgs: [fixturePath],
    env: { FAKE_SIDECAR_LOG: logPath },
    platform: 'darwin',
    requestTimeoutMs: 2_000,
  })
  const frames: HostDriverFrame[] = []
  const statusEvents: HostDriverStatusEvent[] = []
  try {
    assert.equal(driver.isAvailable(), true)
    const capabilities = await driver.getCapabilities({ hostVersion: '0.3.132' })
    assert.equal(capabilities.screen.available, true)
    assert.equal(capabilities.screen.permission, 'granted')
    assert.deepEqual(capabilities.screen.displays, [
      { id: '1', width: 1512, height: 982, scale: 2, primary: true },
    ])
    assert.deepEqual(capabilities.screen.encoders, ['h264', 'jpeg'])
    assert.equal(capabilities.input.available, true)
    assert.equal(capabilities.input.permission, 'granted')

    assert.deepEqual(await driver.probePermissions(), {
      screenRecording: 'granted',
      accessibility: 'granted',
    })
    assert.deepEqual(await driver.promptPermission('screenRecording'), {
      screenRecording: 'granted',
      accessibility: 'granted',
    })
    assert.deepEqual(await driver.promptPermission('accessibility'), {
      screenRecording: 'granted',
      accessibility: 'granted',
    })

    const windows = await driver.listWindows({ includeOffscreen: true })
    assert.deepEqual(windows, [
      {
        windowId: '101',
        appName: 'TextEdit',
        bundleId: 'com.apple.TextEdit',
        title: 'notes.txt',
        bounds: { x: 10, y: 20, width: 800, height: 600 },
        displayId: '1',
        isActive: true,
        isOnScreen: true,
      },
    ])
    const activeWindow = await driver.getActiveWindow()
    assert.deepEqual(activeWindow, {
      windowId: '202',
      appName: 'Safari',
      bundleId: 'com.apple.Safari',
      title: 'Docs',
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      displayId: '1',
      isActive: true,
      isOnScreen: true,
    })

    await driver.startCapture({
      onFrame: (frame) => frames.push(frame),
      onStatus: (status) => statusEvents.push(status),
    }, {
      codec: 'jpeg',
      maxFps: 10,
      maxBitrateKbps: 1_500,
      maxWidth: 640,
      maxHeight: 360,
    }, { displayId: '1' })
    const frame = await waitFor(() => frames[0], 'captured frame')
    assert.equal(frame.codec, 'jpeg')
    assert.equal(frame.keyframe, true)
    assert.equal(frame.tsMs, 1234)
    assert.equal(frame.width, 640)
    assert.equal(frame.displayId, '1')
    assert.deepEqual(Array.from(frame.payload), [1, 2, 3])

    assert.deepEqual(await driver.injectInput({ kind: 'pointer.move', x: 0.25, y: 0.75 }), { ok: true })
    assert.deepEqual(await driver.injectInput({
      kind: 'pointer.button',
      x: 0.5,
      y: 0.5,
      button: 'left',
      action: 'down',
      displayId: '1',
    }), { ok: true })
    assert.deepEqual(await driver.injectInput({
      kind: 'pointer.wheel',
      x: 0.5,
      y: 0.5,
      deltaX: 10,
      deltaY: -20,
      displayId: '1',
    }), { ok: true })
    assert.deepEqual(await driver.injectInput({
      kind: 'key.down',
      code: 'KeyA',
      modifiers: ['meta', 'shift'],
    }), { ok: true })
    assert.deepEqual(await driver.injectInput({ kind: 'text', text: '中文abc' }), { ok: true })
    assert.deepEqual(await driver.injectInput({ kind: 'key.down', code: 'NotAKey' }), {
      ok: false,
      reason: 'unsupported_event',
      message: 'unsupported_key_code',
    })

    await driver.configure({
      codec: 'h264',
      maxFps: 20,
      maxBitrateKbps: 2_500,
      maxWidth: 1_280,
      maxHeight: 720,
    }, { displayId: '1' })
    await driver.releaseAllInput()
    await driver.stopCapture()
    await driver.dispose()

    const logged = (await readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    assert.equal(logged.some((entry) => entry.type === 'promptScreenRecording'), true)
    assert.equal(logged.some((entry) => entry.type === 'promptAccessibility'), true)
    const startCapture = logged.find((entry) => entry.type === 'startCapture')
    assert.equal(startCapture?.displayId, '1')
    assert.deepEqual(startCapture?.config, {
      codec: 'jpeg',
      maxFps: 10,
      maxBitrateKbps: 1_500,
      maxWidth: 640,
      maxHeight: 360,
    })
    const windowsCommand = logged.find((entry) => entry.type === 'windows')
    assert.equal(windowsCommand?.includeOffscreen, true)
    assert.equal(logged.some((entry) => entry.type === 'activeWindow'), true)
    const inputs = logged.filter((entry) => entry.type === 'input').map((entry) => entry.input as Record<string, unknown>)
    assert.deepEqual(inputs[0], { kind: 'pointer.move', x: 0.25, y: 0.75 })
    assert.deepEqual(inputs[1], {
      kind: 'pointer.button',
      x: 0.5,
      y: 0.5,
      button: 'left',
      action: 'down',
      displayId: '1',
    })
    assert.deepEqual(inputs[2], {
      kind: 'pointer.wheel',
      x: 0.5,
      y: 0.5,
      deltaX: 10,
      deltaY: -20,
      displayId: '1',
    })
    assert.deepEqual(inputs[3], { kind: 'key', action: 'down', keyCode: 0, flags: ['cmd', 'shift'] })
    assert.deepEqual(inputs[4], { kind: 'text', text: '中文abc' })
    assert.equal(logged.some((entry) => entry.type === 'releaseAllInput'), true)
    const configureCommand = logged.find((entry) => entry.type === 'configure' && (entry.config as { codec?: string }).codec === 'h264')
    assert.equal(configureCommand?.displayId, '1')
    assert.equal(statusEvents.length, 0)
  } finally {
    await driver.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})

test('darwin sidecar rejects local IPC commands with a wrong token', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wemux-darwin-token-test-'))
  const fixturePath = path.join(directory, 'fake-sidecar.mjs')
  await writeFile(fixturePath, FIXTURE_SCRIPT, 'utf8')
  try {
    const child = spawn(process.execPath, [fixturePath], {
      env: { ...process.env, WEMUX_HOST_NATIVE_TOKEN: 'expected-token' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    try {
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += String(chunk)
      })
      child.stdin.write(`${JSON.stringify({ id: 1, token: 'wrong-token', type: 'hello' })}\n`)
      await waitFor(() => output.includes('\n'), 'unauthorized response')
      const response = JSON.parse(output.split('\n')[0] ?? '{}') as { ok?: boolean; error?: string }
      assert.equal(response.ok, false)
      assert.equal(response.error, 'unauthorized')
    } finally {
      child.kill('SIGTERM')
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('sidecar window normalizer rejects malformed bounds and fills required metadata', () => {
  assert.equal(normalizeSidecarWindowInfo(null), null)
  assert.equal(normalizeSidecarWindowInfo({ windowId: 'w-1', bounds: { x: 0, y: 0, width: 0, height: 10 } }), null)
  assert.equal(normalizeSidecarWindowInfo({ appName: 'NoId', bounds: { x: 0, y: 0, width: 10, height: 10 } }), null)
  assert.deepEqual(normalizeSidecarWindowInfo({
    windowId: 7,
    appName: '',
    title: 'Untitled',
    bounds: { x: -10, y: 5, width: 400, height: 300 },
    isActive: false,
    isOnScreen: true,
  }), {
    windowId: '7',
    appName: 'Unknown',
    title: 'Untitled',
    bounds: { x: -10, y: 5, width: 400, height: 300 },
    isActive: false,
    isOnScreen: true,
  })
})

test('fail-closed darwin capabilities advertise no capture/input support', () => {
  const capabilities = buildFailClosedDarwinCapabilities({ hostVersion: '0.3.132' })
  assert.equal(capabilities.protocolVersion, 'computer-desktop.v1')
  assert.equal(capabilities.screen.available, false)
  assert.equal(capabilities.screen.permission, 'unknown')
  assert.deepEqual(capabilities.screen.encoders, [])
  assert.equal(capabilities.input.available, false)
  assert.deepEqual(capabilities.input.methods, [])
  assert.equal(capabilities.hostVersion, '0.3.132')
})

const realBinaryPath = resolveHostNativeBinaryPath()
test(
  'built darwin sidecar binary responds to hello, permissions, and window info over token-authenticated IPC',
  { skip: realBinaryPath ? false : 'wemux-host-darwin binary not built on this host' },
  async () => {
    const driver = createDarwinSidecarDriver({ binaryPath: realBinaryPath ?? undefined })
    try {
      const capabilities = await driver.getCapabilities({ hostVersion: '0.3.132' })
      assert.equal(capabilities.os.family, 'macos')
      assert.equal(capabilities.hostVersion, '0.3.132')
      assert.deepEqual(capabilities.screen.encoders, ['h264', 'jpeg'])
      assert.equal(capabilities.input.available, capabilities.input.permission === 'granted')
      const permissions = await driver.probePermissions()
      assert.ok(permissions.screenRecording === 'granted' || permissions.screenRecording === 'denied')
      assert.ok(permissions.accessibility === 'granted' || permissions.accessibility === 'denied')
      const windows = await driver.listWindows()
      assert.ok(Array.isArray(windows))
      const activeWindow = await driver.getActiveWindow()
      assert.ok(activeWindow === null || typeof activeWindow.windowId === 'string')
    } finally {
      await driver.dispose()
    }
  },
)

const AX_FIXTURE_SCRIPT = `
import fs from 'node:fs'
import readline from 'node:readline'

const token = process.env.WEMUX_HOST_NATIVE_TOKEN
const logPath = process.env.FAKE_SIDECAR_LOG
const write = (object) => process.stdout.write(JSON.stringify(object) + '\\n')
const logCommand = (command) => {
  if (logPath) fs.appendFileSync(logPath, JSON.stringify(command) + '\\n')
}
const windowInfo = {
  windowId: 4242,
  appName: 'Notes',
  bundleId: 'com.apple.Notes',
  title: 'Scratch',
  bounds: { x: 120, y: 140, width: 640, height: 480 },
  displayId: '1',
  isActive: false,
  isOnScreen: true,
}
const beforeElements = [
  { ref: 'e0', depth: 0, role: 'AXWindow', title: 'Scratch', bounds: { x: 120, y: 140, width: 640, height: 480 } },
  { ref: 'e2', parentRef: 'e0', depth: 1, role: 'AXButton', title: 'Increment', enabled: true, bounds: { x: 160, y: 260, width: 120, height: 32 }, actions: ['AXPress'] },
  { ref: 'e3', parentRef: 'e0', depth: 1, role: 'AXTextField', value: 'initial', bounds: { x: 160, y: 340, width: 240, height: 28 } },
]
const afterElements = [
  beforeElements[0],
  beforeElements[1],
  { ...beforeElements[2], value: 'changed value' },
]

const reader = readline.createInterface({ input: process.stdin })
reader.on('line', (line) => {
  let command
  try {
    command = JSON.parse(line)
  } catch {
    write({ id: null, ok: false, error: 'invalid_json' })
    return
  }
  if (command.token !== token) {
    write({ id: command.id ?? null, ok: false, error: 'unauthorized' })
    return
  }
  logCommand(command)
  if (command.type === 'hello') {
    write({ id: command.id, ok: true, protocolVersion: 'wemux-host-darwin.v1', screenRecording: 'granted', accessibility: 'granted', displays: [{ id: '1', width: 1512, height: 982, scale: 2, primary: true }], encoders: ['h264', 'jpeg'] })
    return
  }
  if (command.type === 'readWindowAX') {
    if (command.windowId === '403') {
      write({ id: command.id, ok: false, error: 'window_not_found' })
      return
    }
    if (command.windowId === '401') {
      write({ id: command.id, ok: false, error: 'accessibility_not_trusted' })
      return
    }
    write({
      id: command.id,
      ok: true,
      window: windowInfo,
      snapshotId: 'snap-12345678',
      elements: beforeElements,
      elementCount: 3,
      truncated: false,
    })
    return
  }
  if (command.type === 'actWindowAX') {
    if (command.snapshotId === 'snap-expired-1') {
      write({ id: command.id, ok: false, error: 'stale_snapshot' })
      return
    }
    if (command.snapshotId === 'snap-changed-1') {
      write({ id: command.id, ok: false, error: 'target_changed', executed: true })
      return
    }
    write({
      id: command.id,
      ok: true,
      window: windowInfo,
      snapshotId: command.snapshotId,
      ref: command.ref,
      action: command.action,
      element: { ref: command.ref, role: 'AXButton', bounds: { x: 160, y: 260, width: 120, height: 32 } },
      executed: true,
      before: { elements: beforeElements },
      after: { elements: afterElements },
    })
    return
  }
  if (command.type === 'releaseAllInput' || command.type === 'stop') {
    write({ id: command.id, ok: true })
    return
  }
  write({ id: command.id, ok: false, error: 'unknown_command' })
})
`

test('darwin sidecar driver adapts window-scoped AX read/act commands and maps structured errors', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wemux-darwin-ax-test-'))
  const fixturePath = path.join(directory, 'fake-ax-sidecar.mjs')
  const logPath = path.join(directory, 'commands.log')
  await writeFile(fixturePath, AX_FIXTURE_SCRIPT, 'utf8')
  const driver = createDarwinSidecarDriver({
    binaryPath: process.execPath,
    spawnArgs: [fixturePath],
    env: { FAKE_SIDECAR_LOG: logPath },
    platform: 'darwin',
    requestTimeoutMs: 2_000,
  })
  try {
    const read = await driver.readWindowAX({ windowId: '4242', maxDepth: 4, maxElements: 40 })
    assert.equal(read.window.windowId, '4242')
    assert.equal(read.window.appName, 'Notes')
    assert.equal(read.window.isActive, false)
    assert.equal(read.snapshotId, 'snap-12345678')
    assert.deepEqual(read.limits, { maxDepth: 4, maxElements: 40, maxValueChars: 400 })
    assert.equal(read.truncated, false)
    assert.deepEqual(read.elements.map((element) => element.ref), ['e0', 'e2', 'e3'])

    const acted = await driver.actWindowAX({
      windowId: '4242',
      snapshotId: 'snap-12345678',
      ref: 'e3',
      action: 'set_text',
      text: 'changed value',
    })
    assert.equal(acted.action, 'set_text')
    assert.equal(acted.element.role, 'AXButton')
    assert.deepEqual(acted.element.bounds, { x: 160, y: 260, width: 120, height: 32 })
    assert.equal(acted.before.elements.find((element) => element.ref === 'e3')?.value, 'initial')
    assert.equal(acted.after.elements.find((element) => element.ref === 'e3')?.value, 'changed value')

    await assert.rejects(
      () => driver.readWindowAX({ windowId: '403' }),
      (error: Error & { code?: string }) => error.code === 'window_not_found',
    )
    await assert.rejects(
      () => driver.readWindowAX({ windowId: '401' }),
      (error: Error & { code?: string }) => error.code === 'accessibility_not_trusted',
    )
    await assert.rejects(
      () => driver.actWindowAX({ windowId: '4242', snapshotId: 'snap-expired-1', ref: 'e2', action: 'press' }),
      (error: Error & { code?: string }) => error.code === 'stale_snapshot',
    )
    await assert.rejects(
      () => driver.actWindowAX({ windowId: '4242', snapshotId: 'snap-changed-1', ref: 'e2', action: 'press' }),
      (error: Error & { code?: string; executed?: boolean }) => error.code === 'target_changed' && error.executed === true,
    )

    await driver.releaseAllInput()
    await driver.dispose()

    const logged = (await readFile(logPath, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    const readCommand = logged.find((entry) => entry.type === 'readWindowAX')
    assert.equal(readCommand?.windowId, '4242')
    assert.equal(readCommand?.maxDepth, 4)
    assert.equal(readCommand?.maxElements, 40)
    const actCommand = logged.find((entry) => entry.type === 'actWindowAX' && entry.snapshotId === 'snap-12345678')
    assert.equal(actCommand?.action, 'set_text')
    assert.equal(actCommand?.text, 'changed value')
    // press commands never carry a text field.
    const pressCommand = logged.find((entry) => entry.type === 'actWindowAX' && entry.snapshotId === 'snap-expired-1')
    assert.equal(pressCommand && 'text' in pressCommand, false)
    assert.equal(logged.some((entry) => entry.type === 'input'), false, 'window AX commands never use global input injection')
  } finally {
    await driver.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
