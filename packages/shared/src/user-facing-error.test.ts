import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getUserFacingErrorMessage,
  looksLikePersistedUserFacingError,
  normalizePersistedChatContent,
  normalizeUserFacingError,
  redactUserFacingErrorDetail,
  USER_FACING_ERROR_MESSAGES,
} from './user-facing-error'

const PI_MISSING_KEY_RAW = 'No API key found for the selected model. Use /login to log into a provider via OAuth or API key. See: /opt/wemux-worker/lib/node_modules/wemux-worker/node_modules/@mariozechner/pi-coding-agent/docs/providers.md .../models.md'

test('normalizes the exact Pi missing API key error without leaking paths or CLI instructions', () => {
  const zh = normalizeUserFacingError(PI_MISSING_KEY_RAW)
  assert.equal(zh.category, 'missing_api_key')
  assert.equal(zh.message, USER_FACING_ERROR_MESSAGES.missing_api_key.zh)
  assert.equal(zh.known, true)
  assert.equal(zh.rewritten, true)
  assert.doesNotMatch(zh.message, /\/opt\/|node_modules|providers\.md|\/login/i)

  const en = normalizeUserFacingError(PI_MISSING_KEY_RAW, { language: 'en' })
  assert.equal(en.message, USER_FACING_ERROR_MESSAGES.missing_api_key.en)
})

test('normalizes missing key variants including auth instructions and not authenticated', () => {
  for (const raw of [
    'No API key found for the selected model.',
    'Missing API key for provider deepseek',
    'Use /login to log into a provider via OAuth or API key',
    'Provider not authenticated',
    'API key is not configured',
  ]) {
    assert.equal(normalizeUserFacingError(raw).category, 'missing_api_key', raw)
  }
})

test('normalizes invalid API key, rate limit, timeout, network, model and image errors in zh/en', () => {
  const cases: Array<[string, string]> = [
    ['401 Unauthorized: invalid api key', 'invalid_api_key'],
    ['Request failed with status 403 forbidden', 'invalid_api_key'],
    ['Incorrect API key provided', 'invalid_api_key'],
    ['429 Too Many Requests: rate limit exceeded', 'rate_limited'],
    ['insufficient_quota: check your billing', 'rate_limited'],
    ['Request timed out after 60000ms (ETIMEDOUT)', 'timeout'],
    ['fetch failed: connect ECONNREFUSED 127.0.0.1:443', 'network'],
    ['Model deepseek/deepseek-flash not found', 'model_unavailable'],
    ['400 unsupported model: deepseek/deepseek-flash', 'model_unavailable'],
    ['This model does not support image input', 'image_input_unsupported'],
  ]

  for (const [raw, category] of cases) {
    const zh = normalizeUserFacingError(raw, { language: 'zh' })
    const en = normalizeUserFacingError(raw, { language: 'en' })
    assert.equal(zh.category, category, raw)
    assert.equal(en.category, category, raw)
    assert.equal(zh.message, USER_FACING_ERROR_MESSAGES[category as keyof typeof USER_FACING_ERROR_MESSAGES].zh, raw)
    assert.equal(en.message, USER_FACING_ERROR_MESSAGES[category as keyof typeof USER_FACING_ERROR_MESSAGES].en, raw)
  }
})

test('unknown errors fall back to a clean generic message in generic mode and avoid internal paths', () => {
  const raw = 'Request failed with HTTP 500 from /opt/wemux-worker/lib/node_modules/pi-coding-agent/docs/models.md'
  const generic = normalizeUserFacingError(raw, { mode: 'generic' })
  assert.equal(generic.category, 'unknown')
  assert.equal(generic.message, USER_FACING_ERROR_MESSAGES.unknown.zh)
  assert.doesNotMatch(generic.message, /\/opt\/|node_modules|\.md/i)

  const auto = normalizeUserFacingError(raw, { mode: 'auto' })
  assert.equal(auto.message, USER_FACING_ERROR_MESSAGES.unknown.zh)

  const preserved = normalizeUserFacingError('当前工作目录不存在：/tmp/demo', { mode: 'preserve' })
  assert.equal(preserved.message, '当前工作目录不存在：/tmp/demo')
  assert.equal(preserved.rewritten, false)
})

test('unknown errors replace the whole Pi raw error even when no category matches', () => {
  const raw = 'Something odd happened while contacting the provider; see /opt/wemux-worker/lib/node_modules/x/docs/providers.md'
  const normalized = normalizeUserFacingError(raw, { mode: 'generic', language: 'en' })
  assert.equal(normalized.message, USER_FACING_ERROR_MESSAGES.unknown.en)
})

test('known friendly messages are preserved and can be localized without reclassification', () => {
  const zhFriendly = USER_FACING_ERROR_MESSAGES.missing_api_key.zh
  const same = normalizeUserFacingError(zhFriendly, { language: 'zh' })
  assert.equal(same.message, zhFriendly)
  assert.equal(same.category, 'missing_api_key')
  assert.equal(same.rewritten, false)

  const translated = normalizeUserFacingError(zhFriendly, { language: 'en' })
  assert.equal(translated.message, USER_FACING_ERROR_MESSAGES.missing_api_key.en)
  assert.equal(translated.rewritten, true)
})

test('redactUserFacingErrorDetail strips keys, absolute paths, doc paths, and truncates safely', () => {
  const raw = `401 Unauthorized: invalid api key sk-test-1234567890abcdef for /opt/wemux-worker/lib/node_modules/pkg/docs/models.md Authorization: Bearer abcdef123456`
  const detail = redactUserFacingErrorDetail(raw)
  assert.doesNotMatch(detail, /sk-test-1234567890abcdef/)
  assert.doesNotMatch(detail, /abcdef123456/)
  assert.doesNotMatch(detail, /\/opt\/wemux-worker/)
  assert.doesNotMatch(detail, /models\.md/)
  assert.match(detail, /<redacted-key>/)
  assert.match(detail, /<path>/)
  assert.ok(redactUserFacingErrorDetail('x'.repeat(1000)).length <= 600)
})

test('persisted chat normalization only rewrites raw error-looking assistant content', () => {
  assert.equal(looksLikePersistedUserFacingError(PI_MISSING_KEY_RAW), true)
  assert.equal(normalizePersistedChatContent(PI_MISSING_KEY_RAW, 'zh'), USER_FACING_ERROR_MESSAGES.missing_api_key.zh)
  assert.equal(normalizePersistedChatContent(PI_MISSING_KEY_RAW, 'en'), USER_FACING_ERROR_MESSAGES.missing_api_key.en)

  assert.equal(
    normalizePersistedChatContent("400 Invalid 'input[6].call_id': empty string.", 'zh'),
    USER_FACING_ERROR_MESSAGES.unknown.zh,
  )
  const pathDomainError = '当前工作目录不存在：/Users/demo/project'
  assert.equal(normalizeUserFacingError(pathDomainError, { mode: 'auto' }).message, pathDomainError)

  const normalAnswer = '如果接口返回 401 Unauthorized，通常是密钥不正确；可以到设置里检查 API Key。'
  assert.equal(looksLikePersistedUserFacingError(normalAnswer), false)
  assert.equal(normalizePersistedChatContent(normalAnswer, 'zh'), normalAnswer)

  const modelAnswer = 'The selected model is unavailable in some regions, so I used a fallback.'
  assert.equal(looksLikePersistedUserFacingError(modelAnswer), false)
  assert.equal(normalizePersistedChatContent(modelAnswer, 'en'), modelAnswer)

  assert.equal(
    normalizePersistedChatContent(USER_FACING_ERROR_MESSAGES.missing_api_key.zh, 'en'),
    USER_FACING_ERROR_MESSAGES.missing_api_key.en,
  )
})

test('normalizes executor-unavailable/internal runtime config errors without leaking env names', () => {
  const raw = '当前没有可用的执行节点（Managed cloud runtime provider is disabled. Set VIBEMUX_MANAGED_CLOUD_RUNTIME_PROVIDER=boxlite-cli and restart），请先连接一个执行器后再试。'
  const zh = normalizeUserFacingError(raw, { language: 'zh' })
  assert.equal(zh.category, 'executor_unavailable')
  assert.equal(zh.message, USER_FACING_ERROR_MESSAGES.executor_unavailable.zh)
  assert.doesNotMatch(zh.message, /VIBEMUX_|boxlite-cli|Managed cloud runtime/i)

  const en = normalizeUserFacingError(raw, { language: 'en' })
  assert.equal(en.message, USER_FACING_ERROR_MESSAGES.executor_unavailable.en)
  assert.match(en.message, /execution node/i)

  // 历史已落库的原始错误在会话正文/侧栏预览中会被归一化为可操作提示。
  assert.equal(looksLikePersistedUserFacingError(raw), true)
  assert.equal(normalizePersistedChatContent(raw, 'zh'), USER_FACING_ERROR_MESSAGES.executor_unavailable.zh)
  assert.equal(
    normalizeUserFacingError('本机执行节点（Worker）尚未连接到控制面，请稍后重试。').category,
    'executor_unavailable',
  )
})

test('getUserFacingErrorMessage returns a string for worker/server boundaries', () => {
  assert.equal(
    getUserFacingErrorMessage(PI_MISSING_KEY_RAW, { mode: 'generic' }),
    USER_FACING_ERROR_MESSAGES.missing_api_key.zh,
  )
  assert.equal(
    getUserFacingErrorMessage('unexpected crash without details', { mode: 'generic' }),
    USER_FACING_ERROR_MESSAGES.unknown.zh,
  )
})
