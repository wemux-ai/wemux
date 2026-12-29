import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_BOTS,
  OVERLAY_ACTION_TYPES,
  OVERLAY_CHANNELS,
  OVERLAY_NOTICES,
  TERMINAL_STATUS_TTL_MS,
  buildMainChatTarget,
  isAllowedOverlaySender,
  normalizeBotStatus,
  normalizeOverlayNotice,
  sanitizeBotId,
  sanitizeBotName,
  sanitizeOverlaySnapshot,
  validateOverlayAction,
} from './overlay-contract.mjs'

test('snapshot sanitizer keeps only id/name/status/updatedAt/canStop and drops sensitive fields', () => {
  const now = 1_800_000_000_000
  const raw = {
    revision: 7,
    locale: 'en',
    messages: [{ content: 'secret message' }],
    approvalCode: '123456',
    token: 'sk-secret',
    bots: [
      {
        id: 'bot-alpha',
        name: 'Alpha',
        status: 'thinking',
        updatedAt: now - 1000,
        canStop: true,
        currentStep: 'reading /Users/x/private/file',
        title: 'Private chat title',
        prompt: 'approve this',
        approvalCode: '654321',
        sessionId: 'session-secret',
        workspaceSessionId: 'workspace-session-secret',
        token: 'ghp_1234567890abcdef',
        messages: ['do not leak'],
      },
      {
        id: 'bot-beta',
        name: 'Beta',
        status: 'waiting',
        updatedAt: now - 2000,
        canStop: true,
        approvalCode: 'APPROVAL-CODE-999',
      },
      {
        id: 'bot-gamma',
        name: 'Gamma',
        status: 'complete',
        updatedAt: now - 3000,
        canStop: true,
      },
      {
        id: 'bot-delta',
        name: 'Delta',
        status: 'error',
        updatedAt: now - 4000,
        canStop: false,
      },
      {
        id: 'bot-idle',
        name: 'Idle',
        status: 'idle',
        updatedAt: now - 5000,
        canStop: true,
      },
    ],
  }
  const snapshot = sanitizeOverlaySnapshot(raw, { nowMs: now })
  assert.deepEqual(Object.keys(snapshot).sort(), ['bots', 'locale', 'revision', 'updatedAt'])
  assert.equal(snapshot.revision, 7)
  assert.equal(snapshot.locale, 'en')
  assert.equal(snapshot.updatedAt, now)
  assert.equal(snapshot.bots.length, 5)
  for (const bot of snapshot.bots) {
    assert.deepEqual(Object.keys(bot).sort(), ['canStop', 'id', 'name', 'status', 'updatedAt'])
  }
  const alpha = snapshot.bots.find((bot) => bot.id === 'bot-alpha')
  assert.equal(alpha.status, 'running')
  assert.equal(alpha.canStop, true)
  assert.equal(alpha.name, 'Alpha')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-beta').status, 'waiting')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-gamma').status, 'completed')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-gamma').canStop, false)
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-delta').status, 'error')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-idle').status, 'idle')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'bot-idle').canStop, false)
  const serialized = JSON.stringify(snapshot)
  for (const secret of ['secret message', '123456', '654321', 'APPROVAL-CODE-999', 'sk-secret', 'ghp_', '/Users/x', 'session-secret', 'workspace-session-secret', 'Private chat title', 'approve this', 'do not leak']) {
    assert.equal(serialized.includes(secret), false, `snapshot leaked ${secret}`)
  }
})

test('snapshot sanitizer maps Wemux statuses, deduplicates ids, bounds count, and defaults locale', () => {
  const raw = {
    bots: [
      { id: 'a', name: 'A', status: 'executing', canStop: true },
      { id: 'b', name: 'B', status: 'pending_approval', canStop: true },
      { id: 'c', name: 'C', status: 'failed' },
      { id: 'd', name: 'D', status: 'unknown-status' },
      { id: 'a', name: 'A newer', status: 'complete' },
      { id: 'bad id with spaces', name: 'Bad', status: 'running' },
      { id: '', name: 'Empty', status: 'running' },
      null,
      'not-an-object',
    ],
  }
  const snapshot = sanitizeOverlaySnapshot(raw, { nowMs: 1000 })
  assert.equal(snapshot.locale, 'zh')
  assert.equal(snapshot.bots.length, 4)
  const a = snapshot.bots.find((bot) => bot.id === 'a')
  assert.equal(a.name, 'A newer')
  assert.equal(a.status, 'completed')
  assert.equal(a.canStop, false)
  assert.equal(snapshot.bots.find((bot) => bot.id === 'b').status, 'waiting')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'c').status, 'error')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'd').status, 'idle')

  const many = Array.from({ length: MAX_BOTS + 5 }, (_, index) => ({ id: `bot-${index}`, name: `Bot ${index}`, status: 'running' }))
  assert.equal(sanitizeOverlaySnapshot({ bots: many }).bots.length, MAX_BOTS)
  assert.equal(sanitizeOverlaySnapshot({ bots: many }, { maxBots: 3 }).bots.length, 3)
  assert.deepEqual(sanitizeOverlaySnapshot(null).bots, [])
})

test('bot names redact links, emails, credentials, paths, control/bidi chars, and truncate safely', () => {
  assert.equal(sanitizeBotName('Wemux Dev'), 'Wemux Dev')
  assert.equal(sanitizeBotName('  Wemux\u0000\u202e Dev  '), 'Wemux Dev')
  assert.equal(sanitizeBotName('see https://example.com/a?token=1 now'), 'see [link] now')
  assert.equal(sanitizeBotName('mail me@example.com'), 'mail [email]')
  assert.equal(sanitizeBotName('key sk-abcdefgh12345678'), 'key [redacted]')
  assert.equal(sanitizeBotName('Bearer abcdefgh12345678'), '[redacted]')
  assert.equal(sanitizeBotName('path /Users/x/private/file.txt'), 'path [path]')
  assert.equal(sanitizeBotName('token abcdefghijklmnop1234567890'), 'token [redacted]')
  assert.equal(sanitizeBotName(''), 'Bot')
  assert.equal(sanitizeBotName(null), 'Bot')
  const longName = 'Bot-' + 'x'.repeat(80)
  const truncated = sanitizeBotName(longName)
  assert.equal(Array.from(truncated).length, 40)
  assert.equal(truncated.endsWith('…'), true)
  assert.equal(sanitizeBotId(' bot-1 '), 'bot-1')
  assert.equal(sanitizeBotId('bad id'), '')
  assert.equal(sanitizeBotId('x'.repeat(129)), '')
})

test('terminal completed/error statuses decay to idle after the TTL', () => {
  const now = 10_000_000
  const snapshot = sanitizeOverlaySnapshot({
    bots: [
      { id: 'old-complete', name: 'Old complete', status: 'complete', updatedAt: now - TERMINAL_STATUS_TTL_MS - 1, canStop: true },
      { id: 'old-error', name: 'Old error', status: 'error', updatedAt: new Date(now - TERMINAL_STATUS_TTL_MS - 1).toISOString(), canStop: true },
      { id: 'new-complete', name: 'New complete', status: 'complete', updatedAt: now - 1000, canStop: true },
      { id: 'new-error', name: 'New error', status: 'error', updatedAt: now - 1000, canStop: true },
      { id: 'no-time', name: 'No time', status: 'error', canStop: true },
    ],
  }, { nowMs: now })
  assert.equal(snapshot.bots.find((bot) => bot.id === 'old-complete').status, 'idle')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'old-error').status, 'idle')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'new-complete').status, 'completed')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'new-error').status, 'error')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'no-time').status, 'error')
  assert.equal(snapshot.bots.find((bot) => bot.id === 'new-complete').canStop, false)
  assert.equal(snapshot.bots.find((bot) => bot.id === 'new-error').canStop, false)
  assert.equal(normalizeBotStatus('executing'), 'running')
  assert.equal(normalizeBotStatus('complete'), 'completed')
  assert.equal(normalizeBotStatus('nonsense'), 'idle')
})

test('snapshot sanitizer keeps only a valid opaque stopVersion for stoppable Bots and never stopTargetKey', () => {
  const snapshot = sanitizeOverlaySnapshot({
    bots: [
      { id: 'valid', name: 'Valid', status: 'running', updatedAt: 100, canStop: true, stopVersion: 7, stopTargetKey: '0123456789abcdef' },
      { id: 'missing', name: 'Missing', status: 'running', updatedAt: 100, canStop: true },
      { id: 'invalid', name: 'Invalid', status: 'running', updatedAt: 100, canStop: true, stopVersion: 0 },
      { id: 'string', name: 'String', status: 'running', updatedAt: 100, canStop: true, stopVersion: '7' },
      { id: 'idle', name: 'Idle', status: 'idle', updatedAt: 100, canStop: true, stopVersion: 9 },
      { id: 'stopped', name: 'Stopped', status: 'complete', updatedAt: 100, canStop: false, stopVersion: 9 },
    ],
  }, { nowMs: 1_000 })
  assert.equal(snapshot.bots.find((bot) => bot.id === 'valid').stopVersion, 7)
  for (const id of ['missing', 'invalid', 'string', 'idle', 'stopped']) {
    assert.equal(Object.hasOwn(snapshot.bots.find((bot) => bot.id === id), 'stopVersion'), false, id)
  }
  assert.equal(JSON.stringify(snapshot).includes('0123456789abcdef'), false)
})

test('action allowlist accepts only overlay actions and never approval/rejection', () => {
  assert.deepEqual(OVERLAY_ACTION_TYPES, ['open-chat', 'stop-bot', 'set-expanded', 'collapse', 'dismiss'])
  assert.deepEqual(validateOverlayAction({ type: 'open-chat', botId: 'bot-1', sessionId: 'secret' }), {
    ok: true,
    action: { type: 'open-chat', botId: 'bot-1' },
  })
  assert.deepEqual(validateOverlayAction({
    type: 'stop-bot',
    botId: 'bot-1',
    stopVersion: 4,
    actionId: 'stop-action-1',
    approve: true,
    stopTargetKey: '0123456789abcdef',
    sessionId: 'secret',
  }), {
    ok: true,
    action: { type: 'stop-bot', botId: 'bot-1', stopVersion: 4, actionId: 'stop-action-1' },
  })
  assert.deepEqual(validateOverlayAction({ type: 'set-expanded', expanded: true }), {
    ok: true,
    action: { type: 'set-expanded', expanded: true },
  })
  assert.deepEqual(validateOverlayAction({ type: 'collapse' }), { ok: true, action: { type: 'collapse' } })
  assert.deepEqual(validateOverlayAction({ type: 'dismiss' }), { ok: true, action: { type: 'dismiss' } })
  for (const forbidden of [
    { type: 'approve', botId: 'bot-1' },
    { type: 'reject', botId: 'bot-1' },
    { type: 'respond', botId: 'bot-1', decision: 'approve' },
    { type: 'permission', botId: 'bot-1' },
    { type: 'enable-permission' },
    { type: 'stop-bot', botId: 'bad id', stopVersion: 4 },
    { type: 'stop-bot', botId: 'bot-1' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 0 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: -1 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: '4' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 1.5 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: Number.MAX_SAFE_INTEGER + 1 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 4 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 4, actionId: 'short' },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 4, actionId: 12345678 },
    { type: 'stop-bot', botId: 'bot-1', stopVersion: 4, actionId: 'bad id with spaces' },
    { type: 'open-chat' },
    { type: 'set-expanded', expanded: 'yes' },
    { type: 'unknown' },
    null,
    [],
    'stop-bot',
  ]) {
    const result = validateOverlayAction(forbidden)
    assert.equal(result.ok, false, JSON.stringify(forbidden))
  }
})

test('main chat target is always /chat?agentId=<botId>, never a sub-session target', () => {
  const target = buildMainChatTarget('bot-1')
  assert.deepEqual(target, { route: '/chat', query: { agentId: 'bot-1' } })
  assert.deepEqual(Object.keys(target), ['route', 'query'])
  assert.deepEqual(Object.keys(target.query), ['agentId'])
  assert.equal('sessionId' in target.query, false)
  assert.equal('workspaceSessionId' in target.query, false)
  assert.equal('subSession' in target.query, false)
  assert.equal(buildMainChatTarget('bad id'), null)
  assert.equal(buildMainChatTarget(''), null)
})

test('notice codes and sender authorization are strict', () => {
  for (const code of OVERLAY_NOTICES) assert.equal(normalizeOverlayNotice(code), code)
  assert.equal(normalizeOverlayNotice('raw error: token=abc'), null)
  assert.equal(normalizeOverlayNotice(null), null)
  assert.equal(isAllowedOverlaySender(11, new Set([11, 12])), true)
  assert.equal(isAllowedOverlaySender(13, new Set([11, 12])), false)
  assert.equal(isAllowedOverlaySender(11, [11]), true)
  assert.equal(isAllowedOverlaySender('11', new Set([11])), false)
  assert.equal(isAllowedOverlaySender(11, null), false)
  assert.equal(OVERLAY_CHANNELS.action, 'wemux:overlay:action')
})
