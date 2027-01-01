import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isBotInterruptionReason,
  isBotRuntimeEventKind,
  isBotRuntimeEventSurface,
  MAX_BOT_RUNTIME_EVENT_SUMMARY_LENGTH,
  redactBotDiagnosticText,
  sanitizeBotRuntimeEventMetadata,
} from './bot-runtime-diagnostics'

test('redactBotDiagnosticText removes credentials, tokens, emails and query secrets', () => {
  const raw = [
    'Authorization: Bearer abcdef123456',
    'api_key=sk-1234567890abcdef',
    'https://user:pass@example.com/path?token=secretvalue&sig=abcdef',
    'contact owner@example.com',
    'password: hunter2',
  ].join(' ')

  const redacted = redactBotDiagnosticText(raw, 500)

  assert.doesNotMatch(redacted, /abcdef123456/)
  assert.doesNotMatch(redacted, /sk-1234567890abcdef/)
  assert.doesNotMatch(redacted, /user:pass/)
  assert.doesNotMatch(redacted, /secretvalue/)
  assert.doesNotMatch(redacted, /owner@example\.com/)
  assert.doesNotMatch(redacted, /hunter2/)
  assert.match(redacted, /\[REDACTED\]/)
  assert.match(redacted, /\[REDACTED_EMAIL\]/)
})

test('redactBotDiagnosticText collapses whitespace and bounds length with an ellipsis', () => {
  const long = `第一行\n\n第二行   ${'很长的错误信息'.repeat(100)}`
  const redacted = redactBotDiagnosticText(long)

  assert.equal(redacted.length, MAX_BOT_RUNTIME_EVENT_SUMMARY_LENGTH)
  assert.ok(redacted.endsWith('…'))
  assert.doesNotMatch(redacted, /\n/)
})

test('redactBotDiagnosticText leaves ordinary error summaries readable', () => {
  const summary = '执行器心跳已超时（>45s）。'
  assert.equal(redactBotDiagnosticText(summary), summary)
})

test('sanitizeBotRuntimeEventMetadata drops sensitive keys and bounds nested values', () => {
  const sanitized = sanitizeBotRuntimeEventMetadata({
    abortReason: 'server_timeout',
    apiKey: 'sk-secret',
    token: 'abc',
    prompt: 'conversation body',
    nested: {
      password: 'x',
      model: 'openai/gpt-5',
      attempts: 3,
      ok: true,
      ignored: null,
      arrays: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'],
    },
    authorization: 'Bearer abc',
    longText: 'x'.repeat(500),
  })

  assert.ok(sanitized)
  assert.equal(sanitized?.abortReason, 'server_timeout')
  assert.equal(sanitized?.apiKey, undefined)
  assert.equal(sanitized?.token, undefined)
  assert.equal(sanitized?.prompt, undefined)
  assert.equal(sanitized?.authorization, undefined)
  assert.equal((sanitized?.longText as string).length, 160)
  const nested = sanitized?.nested as Record<string, unknown>
  assert.equal(nested.password, undefined)
  assert.equal(nested.model, 'openai/gpt-5')
  assert.equal(nested.attempts, 3)
  assert.equal(nested.ok, true)
  assert.equal(nested.ignored, undefined)
  assert.equal((nested.arrays as unknown[]).length, 10)
  assert.equal(sanitizeBotRuntimeEventMetadata({ token: 'only-secret' }), undefined)
})

test('runtime diagnostic type guards accept only known enum values', () => {
  assert.equal(isBotRuntimeEventKind('interruption'), true)
  assert.equal(isBotRuntimeEventKind('node_offline'), true)
  assert.equal(isBotRuntimeEventKind('other'), false)
  assert.equal(isBotInterruptionReason('user_cancel'), true)
  assert.equal(isBotInterruptionReason('heartbeat_timeout'), true)
  assert.equal(isBotInterruptionReason('oops'), false)
  assert.equal(isBotRuntimeEventSurface('workspace_chat'), true)
  assert.equal(isBotRuntimeEventSurface('other'), false)
})
