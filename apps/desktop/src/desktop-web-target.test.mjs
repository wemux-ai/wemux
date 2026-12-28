import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BUNDLED_LOCAL_ORIGIN,
  BUNDLED_LOCAL_URL,
  DESKTOP_WEB_URL_ENV,
  REMOTE_ALLOWED_IPC_COMMANDS,
  REMOTE_FALLBACK_HASH,
  authorizeDesktopIpc,
  buildLocalFallbackUrl,
  evaluateNavigationPolicy,
  evaluatePermissionDecision,
  getRemotePartitionName,
  getUrlOrigin,
  resolveDesktopWebTarget,
  resolveExternalHttpUrl,
  resolveLocalWebTarget,
  validateRemoteWebUrl,
} from './desktop-web-target.mjs'

test('unset or blank WEMUX_DESKTOP_WEB_URL keeps the bundled local frontend', () => {
  const packaged = resolveDesktopWebTarget({ env: {}, isPackaged: true })
  assert.equal(packaged.mode, 'local')
  assert.equal(packaged.source, 'bundled')
  assert.equal(packaged.url, BUNDLED_LOCAL_URL)
  assert.equal(packaged.origin, BUNDLED_LOCAL_ORIGIN)
  assert.equal(packaged.invalidRemoteConfigReason, undefined)

  const blank = resolveDesktopWebTarget({
    env: { [DESKTOP_WEB_URL_ENV]: '   ' },
    isPackaged: true,
  })
  assert.equal(blank.mode, 'local')
  assert.equal(blank.url, BUNDLED_LOCAL_URL)

  const dev = resolveDesktopWebTarget({
    env: {},
    isPackaged: false,
    devUrl: 'http://127.0.0.1:15173/chat',
  })
  assert.equal(dev.mode, 'local')
  assert.equal(dev.source, 'dev')
  assert.equal(dev.url, 'http://127.0.0.1:15173/chat')
  assert.equal(dev.origin, 'http://127.0.0.1:15173')
})

test('valid HTTPS remote targets are accepted and normalized to exact origin', () => {
  const official = resolveDesktopWebTarget({
    env: { [DESKTOP_WEB_URL_ENV]: ' https://wemux.ai/chat?tab=home ' },
    isPackaged: true,
  })
  assert.equal(official.mode, 'remote')
  assert.equal(official.url, 'https://wemux.ai/chat?tab=home')
  assert.equal(official.origin, 'https://wemux.ai')
  assert.equal(official.protocol, 'https:')

  const selfHosted = validateRemoteWebUrl('https://app.example.com:8443/wemux/chat')
  assert.equal(selfHosted.ok, true)
  assert.equal(selfHosted.origin, 'https://app.example.com:8443')
  assert.equal(selfHosted.port, '8443')
  assert.equal(selfHosted.pathname, '/wemux/chat')

  const root = validateRemoteWebUrl('https://wemux.ai')
  assert.equal(root.ok, true)
  assert.equal(root.origin, 'https://wemux.ai')
})

test('plaintext HTTP is only accepted for loopback development hosts', () => {
  for (const raw of [
    'http://localhost:15173/chat',
    'http://127.0.0.1:8080',
    'http://[::1]:5173/chat',
  ]) {
    const result = validateRemoteWebUrl(raw)
    assert.equal(result.ok, true, raw)
  }
  assert.deepEqual(validateRemoteWebUrl('http://wemux.ai'), {
    ok: false,
    reason: 'insecure_http_non_loopback',
  })
  assert.deepEqual(validateRemoteWebUrl('http://192.168.1.10:15173'), {
    ok: false,
    reason: 'insecure_http_non_loopback',
  })
  assert.deepEqual(validateRemoteWebUrl('http://127.0.0.2:15173'), {
    ok: false,
    reason: 'insecure_http_non_loopback',
  })
  assert.deepEqual(validateRemoteWebUrl('http://localhost.evil.test'), {
    ok: false,
    reason: 'insecure_http_non_loopback',
  })
})

test('invalid remote configuration is rejected with clear reason and falls back local', () => {
  const cases = [
    ['/relative/path', 'invalid_url'],
    ['not a url', 'invalid_url'],
    ['file:///C:/Windows/System32/cmd.exe', 'unsupported_protocol'],
    ['javascript:alert(1)', 'unsupported_protocol'],
    ['data:text/html,hello', 'unsupported_protocol'],
    ['wemux-app://local/chat', 'unsupported_protocol'],
    ['ftp://wemux.ai/chat', 'unsupported_protocol'],
    ['https://user:secret@wemux.ai/chat', 'credentials_not_allowed'],
    ['https://user@wemux.ai/chat', 'credentials_not_allowed'],
    ['https://wemux.ai/chat#fragment', 'fragment_not_allowed'],
    ['https://wemux.ai/#', 'fragment_not_allowed'],
  ]
  for (const [raw, reason] of cases) {
    assert.deepEqual(validateRemoteWebUrl(raw), { ok: false, reason }, raw)
    const resolved = resolveDesktopWebTarget({
      env: { [DESKTOP_WEB_URL_ENV]: raw },
      isPackaged: true,
    })
    assert.equal(resolved.mode, 'local', raw)
    assert.equal(resolved.url, BUNDLED_LOCAL_URL, raw)
    assert.equal(resolved.invalidRemoteConfigReason, reason, raw)
    assert.equal(JSON.stringify(resolved).includes('secret'), false)
  }
})

test('remote partition is a deterministic persistent hash scoped by exact origin', () => {
  const a = getRemotePartitionName('https://wemux.ai')
  const b = getRemotePartitionName('https://wemux.ai/')
  const c = getRemotePartitionName('https://selfhosted.example.com')
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.match(a, /^persist:desktop-remote-[0-9a-f]{24}$/)
  assert.equal(a.includes('wemux.ai'), false)
  assert.equal(c.includes('selfhosted'), false)
})

test('local fallback URL preserves the local target and adds only the offline flag hash', () => {
  assert.equal(
    buildLocalFallbackUrl(BUNDLED_LOCAL_URL),
    `${BUNDLED_LOCAL_URL}${REMOTE_FALLBACK_HASH}`,
  )
  assert.equal(
    buildLocalFallbackUrl('http://127.0.0.1:15173/chat?x=1'),
    `http://127.0.0.1:15173/chat?x=1${REMOTE_FALLBACK_HASH}`,
  )
  const resolved = resolveLocalWebTarget({ isPackaged: true })
  assert.equal(resolved.url, BUNDLED_LOCAL_URL)
  assert.equal(buildLocalFallbackUrl(resolved.url).startsWith('https://'), false)
})

test('navigation policy enforces exact origin for main frame and subframes', () => {
  const trusted = 'https://wemux.ai'
  assert.equal(evaluateNavigationPolicy({ url: 'https://wemux.ai/chat', trustedOrigin: trusted }).allowed, true)
  assert.equal(evaluateNavigationPolicy({ url: 'https://wemux.ai/workspace?id=1', trustedOrigin: trusted }).allowed, true)
  assert.equal(evaluateNavigationPolicy({ url: 'https://wemux.ai:444/chat', trustedOrigin: trusted }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'http://wemux.ai/chat', trustedOrigin: trusted }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'https://evil.wemux.ai/chat', trustedOrigin: trusted }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'https://wemux.ai.evil.test/', trustedOrigin: trusted }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'javascript:alert(1)', trustedOrigin: trusted }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'about:blank', trustedOrigin: trusted, isMainFrame: true }).allowed, false)
  assert.equal(evaluateNavigationPolicy({ url: 'about:blank', trustedOrigin: trusted, isMainFrame: false }).allowed, true)
  assert.equal(evaluateNavigationPolicy({ url: 'about:srcdoc', trustedOrigin: trusted, isMainFrame: false }).allowed, true)

  assert.equal(evaluateNavigationPolicy({ url: 'https://wemux.ai/frame', trustedOrigin: trusted, isMainFrame: false }).allowed, true)
  const subframe = evaluateNavigationPolicy({ url: 'https://evil.test/frame', trustedOrigin: trusted, isMainFrame: false })
  assert.equal(subframe.allowed, false)
  assert.equal(subframe.reason, 'untrusted_subframe_origin')

  assert.equal(getUrlOrigin('wemux-app://local/chat'), 'wemux-app://local')
  assert.equal(getUrlOrigin('https://wemux.ai/chat'), 'https://wemux.ai')
  assert.equal(getUrlOrigin('file:///tmp/x'), null)
  assert.equal(evaluateNavigationPolicy({ url: 'wemux-app://local/chat', trustedOrigin: 'wemux-app://local' }).allowed, true)
})

test('external URLs only open http(s) in the OS browser', () => {
  assert.equal(resolveExternalHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(resolveExternalHttpUrl('http://localhost:8080/'), 'http://localhost:8080/')
  assert.equal(resolveExternalHttpUrl('javascript:alert(1)'), null)
  assert.equal(resolveExternalHttpUrl('file:///C:/secret.txt'), null)
  assert.equal(resolveExternalHttpUrl('wemux-app://local/chat'), null)
  assert.equal(resolveExternalHttpUrl('not a url'), null)
})

test('permission matrix only allows trusted main-window main-frame media/notifications', () => {
  const base = {
    webContentsIsMainWindow: true,
    isMainFrame: true,
    origin: 'https://wemux.ai',
    trustedOrigin: 'https://wemux.ai',
  }
  for (const mode of ['local', 'remote']) {
    assert.equal(evaluatePermissionDecision({ ...base, mode, permission: 'media' }).allowed, true)
    assert.equal(evaluatePermissionDecision({ ...base, mode, permission: 'notifications' }).allowed, true)
    for (const permission of [
      'geolocation',
      'clipboard-read',
      'openExternal',
      'pointerLock',
      'fullscreen',
      'midi',
      'storage-access',
      'fileSystem',
      'display-capture',
    ]) {
      assert.equal(evaluatePermissionDecision({ ...base, mode, permission }).allowed, false, `${mode}:${permission}`)
    }
  }
  assert.equal(evaluatePermissionDecision({ ...base, mode: 'remote', permission: 'media', isMainFrame: false }).allowed, false)
  assert.equal(evaluatePermissionDecision({ ...base, mode: 'remote', permission: 'media', webContentsIsMainWindow: false }).allowed, false)
  assert.equal(evaluatePermissionDecision({ ...base, mode: 'remote', permission: 'media', origin: 'https://evil.test' }).allowed, false)
  assert.equal(evaluatePermissionDecision({ ...base, mode: 'remote', permission: 'media', origin: 'http://wemux.ai' }).allowed, false)
  assert.equal(evaluatePermissionDecision({ ...base, mode: 'remote', permission: 'media', trustedOrigin: 'https://wemux.ai:444' }).allowed, false)
})

test('IPC authorization rejects remote privileged commands, subframes, and untrusted origins', () => {
  const localBase = {
    mode: 'local',
    command: 'computer_host_status',
    senderIsMainWindow: true,
    senderIsMainFrame: true,
    senderOrigin: 'wemux-app://local',
    trustedOrigin: 'wemux-app://local',
  }
  assert.equal(authorizeDesktopIpc(localBase).allowed, true)
  assert.equal(authorizeDesktopIpc({ ...localBase, senderIsMainFrame: false }).allowed, false)
  assert.equal(authorizeDesktopIpc({ ...localBase, senderIsMainWindow: false }).allowed, false)
  assert.equal(authorizeDesktopIpc({ ...localBase, senderOrigin: 'http://127.0.0.1:15173' }).allowed, false)
  assert.equal(authorizeDesktopIpc({ ...localBase, command: '   ' }).allowed, false)

  assert.deepEqual(REMOTE_ALLOWED_IPC_COMMANDS, [])
  const remoteBase = {
    mode: 'remote',
    senderIsMainWindow: true,
    senderIsMainFrame: true,
    senderOrigin: 'https://wemux.ai',
    trustedOrigin: 'https://wemux.ai',
  }
  for (const command of [
    'app_version',
    'worker_daemon_status',
    'worker_daemon_ensure',
    'ensure_local_worker',
    'pair_local_worker',
    'computer_host_status',
    'computer_host_enable',
    'computer_host_get_approval_code',
    'computer_host_rotate_approval_code',
    'computer_host_unpair',
    'computer_host_open_permission_settings',
    'computer_host_stop',
    'computer_host_emergency_stop',
    'computer_host_enroll',
    'select_directory',
    'meeting_models_status',
    'meeting_model_download',
    'meeting_model_delete',
    'meeting_runtime_transcribe',
    'show_notification',
    'autostart_is_enabled',
    'autostart_set_enabled',
    'take_pending_deep_links',
    'check_for_update',
    'pending_update',
    'install_update',
    'restart_app',
  ]) {
    const result = authorizeDesktopIpc({ ...remoteBase, command })
    assert.equal(result.allowed, false, command)
    assert.equal(result.reason, 'remote_ipc_denied', command)
  }
  assert.equal(authorizeDesktopIpc({ ...remoteBase, command: 'app_version', senderIsMainFrame: false }).reason, 'sender_not_main_frame')
  assert.equal(authorizeDesktopIpc({ ...remoteBase, command: 'app_version', senderOrigin: 'https://evil.test' }).reason, 'untrusted_origin')
  assert.equal(authorizeDesktopIpc({ ...remoteBase, command: 'app_version', trustedOrigin: 'https://selfhosted.example.com' }).reason, 'untrusted_origin')
})
