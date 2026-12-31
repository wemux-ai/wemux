import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildWorkerHostApiUrl,
  createComputerHostIpcHandler,
  isAuthorizedIpcSender,
  isComputerHostCommand,
  parseHostRemoteControlState,
  parseHostTrayState,
  requestWorkerHostApi,
  resolvePermissionSettingsUrl,
} from './computer-host.mjs'

const jsonResponse = (status, payload) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
})

test('permission settings deep links are platform-specific and validated', () => {
  assert.equal(
    resolvePermissionSettingsUrl('screenRecording', 'darwin'),
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  )
  assert.equal(
    resolvePermissionSettingsUrl('accessibility', 'darwin'),
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  )
  assert.equal(resolvePermissionSettingsUrl('screenRecording', 'win32'), 'ms-settings:privacy')
  assert.equal(resolvePermissionSettingsUrl('accessibility', 'win32'), null)
  assert.equal(resolvePermissionSettingsUrl('screenRecording', 'linux'), null)
  assert.equal(resolvePermissionSettingsUrl('../evil', 'darwin'), null)
})

test('host IPC handler only accepts whitelisted commands and rejects unknown commands', async () => {
  const handler = createComputerHostIpcHandler({
    resolveWorkerPort: async () => 48100,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:48100/api/host/status')
      assert.equal(init.method, 'GET')
      return jsonResponse(200, { hostEnabled: true, paired: true })
    },
  })

  assert.equal(isComputerHostCommand('computer_host_status'), true)
  assert.equal(isComputerHostCommand('open_devtools'), false)
  assert.equal(isAuthorizedIpcSender({}, null), false)
  const webContents = { id: 1 }
  assert.equal(isAuthorizedIpcSender(webContents, { webContents }), true)
  assert.equal(isAuthorizedIpcSender({ id: 2 }, { webContents }), false)

  const status = await handler('computer_host_status')
  assert.deepEqual(status, { ok: true, statusCode: 200, data: { hostEnabled: true, paired: true } })
  await assert.rejects(() => handler('computer_host_unknown'), /unsupported computer host command/)
})

test('host IPC handler safely degrades when local worker is unavailable', async () => {
  const handler = createComputerHostIpcHandler({
    resolveWorkerPort: async () => null,
    fetchImpl: async () => {
      throw new Error('should not fetch without a port')
    },
  })
  const result = await handler('computer_host_status')
  assert.deepEqual(result, { ok: false, unavailable: true, error: 'local worker unavailable' })
})

test('host IPC handler extracts approval code, enrolls, unpairs, and opens permission settings', async () => {
  const calls = []
  const opened = []
  const handler = createComputerHostIpcHandler({
    resolveWorkerPort: async () => 48121,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null })
      if (url.endsWith('/api/host/status')) {
        return jsonResponse(200, {
          approvalCode: 'ABCD2345',
          approvalCodeExpiresAt: '2026-12-18T01:00:00.000Z',
          approvalStatus: 'pending_approval',
          computerId: 'computer-1',
          name: 'My Mac',
        })
      }
      if (url.endsWith('/api/host/enroll')) {
        return jsonResponse(200, { executorId: 'executor-1', hostEnabled: false })
      }
      if (url.endsWith('/api/host/unpair')) {
        return jsonResponse(200, { ok: true })
      }
      return jsonResponse(200, { ok: true })
    },
    openExternal: async (url) => {
      opened.push(url)
    },
    platform: 'darwin',
  })

  const approval = await handler('computer_host_get_approval_code')
  assert.equal(approval.ok, true)
  assert.deepEqual(approval.data, {
    approvalCode: 'ABCD2345',
    approvalCodeExpiresAt: '2026-12-18T01:00:00.000Z',
    approvalStatus: 'pending_approval',
    computerId: 'computer-1',
    name: 'My Mac',
  })

  const enrollMissing = await handler('computer_host_enroll', {})
  assert.deepEqual(enrollMissing, { ok: false, error: 'enrollmentCode is required' })

  const enroll = await handler('computer_host_enroll', {
    enrollmentCode: ' enrollment-code ',
    name: ' My Mac ',
    platform: 'darwin',
    ignored: 'value',
  })
  assert.equal(enroll.ok, true)
  assert.deepEqual(calls.at(-1)?.body, {
    enrollmentCode: 'enrollment-code',
    name: 'My Mac',
    platform: 'darwin',
  })

  const unpair = await handler('computer_host_unpair')
  assert.equal(unpair.ok, true)

  const stop = await handler('computer_host_stop')
  assert.equal(stop.ok, true)
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48121/api/host/stop')
  assert.equal(calls.at(-1)?.method, 'POST')
  assert.deepEqual(calls.at(-1)?.body, {})

  const permission = await handler('computer_host_open_permission_settings', { target: 'accessibility' })
  assert.equal(permission.ok, true)
  assert.deepEqual(opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])

  const badPermission = await handler('computer_host_open_permission_settings', { target: 'camera' })
  assert.equal(badPermission.ok, false)

  const shortcut = await handler('computer_host_emergency_shortcut')
  assert.deepEqual(shortcut, {
    ok: true,
    data: { shortcut: 'CommandOrControl+Alt+Shift+Escape', label: '⌘⌥⇧Esc' },
  })

  const invalidPrompt = await handler('computer_host_prompt_permission', { target: 'camera' })
  assert.equal(invalidPrompt.ok, false)

  const prompt = await handler('computer_host_prompt_permission', { target: 'accessibility' })
  assert.equal(prompt.ok, true)
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48121/api/host/permissions/prompt')
  assert.equal(calls.at(-1)?.method, 'POST')
  assert.deepEqual(calls.at(-1)?.body, { target: 'accessibility' })

  const refresh = await handler('computer_host_refresh_permissions')
  assert.equal(refresh.ok, true)
  assert.equal(calls.at(-1)?.url, 'http://127.0.0.1:48121/api/host/permissions/refresh')
  assert.equal(calls.at(-1)?.method, 'POST')
  assert.deepEqual(calls.at(-1)?.body, {})
})

test('worker host API requests validate paths, surface HTTP errors, and map network failures', async () => {
  assert.equal(buildWorkerHostApiUrl(48100, '/api/host/status'), 'http://127.0.0.1:48100/api/host/status')
  assert.equal(buildWorkerHostApiUrl(0, '/api/host/status'), null)
  assert.equal(buildWorkerHostApiUrl(48100, '/api/control-plane/executors/enroll'), null)

  const failed = await requestWorkerHostApi({
    port: 48100,
    path: '/api/host/status',
    fetchImpl: async () => jsonResponse(409, { message: 'Worker is not enrolled yet.' }),
  })
  assert.deepEqual(failed, { ok: false, statusCode: 409, error: 'Worker is not enrolled yet.' })

  const offline = await requestWorkerHostApi({
    port: 48100,
    path: '/api/host/status',
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED')
    },
  })
  assert.equal(offline.ok, false)
  assert.equal(offline.unavailable, true)
})

test('remote-control state parser accepts optional planned fields and tolerates legacy status', () => {
  assert.deepEqual(parseHostRemoteControlState(null), { active: false })
  assert.deepEqual(parseHostRemoteControlState({ hostEnabled: true }), { active: false })
  assert.deepEqual(parseHostRemoteControlState({ remoteControlActive: true }), { active: true })
  assert.deepEqual(parseHostRemoteControlState({ activeDesktopSession: { status: 'active' } }), {
    active: true,
    sessionStatus: 'active',
  })
  assert.deepEqual(parseHostRemoteControlState({ beingControlled: true }), { active: true })
  assert.deepEqual(parseHostRemoteControlState({
    control: { status: 'controlled', holderActorType: 'bot', holderActorId: 'bot-a' },
  }), {
    active: true,
    controlActive: true,
    holderActorType: 'bot',
  })
  assert.deepEqual(parseHostRemoteControlState({
    control: {
      status: 'controlled',
      holderActorType: 'human',
      holderActorId: 'user-a',
      holderName: ' MacBook Pro ',
    },
  }), {
    active: true,
    controlActive: true,
    holderActorType: 'human',
    holderName: 'MacBook Pro',
  })
  assert.deepEqual(parseHostRemoteControlState({ control: { status: 'yielded' } }), { active: false })
})

test('tray state parser extracts host approval, permission, and control holder state without arbitrary fields', () => {
  const state = parseHostTrayState({
    hostEnabled: true,
    featureFlagEnabled: true,
    reportingActive: true,
    paired: true,
    connected: true,
    approvalStatus: 'pending_approval',
    computerId: ' computer-1 ',
    name: ' My Mac ',
    approvalCode: ' ABCD2345 ',
    approvalCodeExpiresAt: '2026-12-18T01:00:00.000Z',
    permissions: { screenRecording: 'granted', accessibility: 'denied' },
    control: { status: 'controlled', holderActorType: 'bot', holderActorId: 'bot-a' },
    emergencyStoppedAt: '2026-12-18T00:30:00.000Z',
    driver: 'darwin',
    sidecarAvailable: true,
    token: 'secret-token',
    executorToken: 'secret-executor-token',
  })
  assert.equal(state.available, true)
  assert.equal(state.active, true)
  assert.equal(state.controlActive, true)
  assert.equal(state.holderActorType, 'bot')
  assert.equal(state.hostEnabled, true)
  assert.equal(state.reportingActive, true)
  assert.equal(state.approvalStatus, 'pending_approval')
  assert.equal(state.computerId, 'computer-1')
  assert.equal(state.name, 'My Mac')
  assert.equal(state.approvalCode, 'ABCD2345')
  assert.equal(state.screenRecording, 'granted')
  assert.equal(state.accessibility, 'denied')
  assert.equal(state.control.status, 'controlled')
  assert.equal(state.control.holderActorType, 'bot')
  assert.equal(state.control.holderActorId, 'bot-a')
  assert.equal(state.sidecarAvailable, true)
  assert.equal('token' in state, false)
  assert.equal('executorToken' in state, false)
  assert.equal(JSON.stringify(state).includes('secret'), false)

  const legacy = parseHostTrayState({
    hostEnabled: false,
    capabilities: {
      screen: { permission: 'denied' },
      input: { permission: 'granted' },
    },
    permissions: { screenRecording: 'bogus' },
  })
  assert.equal(legacy.available, true)
  assert.equal(legacy.active, false)
  assert.equal(legacy.screenRecording, 'unknown')
  assert.equal(legacy.accessibility, 'granted')
  assert.equal(legacy.control, null)

  const empty = parseHostTrayState(null)
  assert.equal(empty.available, false)
  assert.equal(empty.active, false)
  assert.equal(empty.screenRecording, 'unknown')
})
