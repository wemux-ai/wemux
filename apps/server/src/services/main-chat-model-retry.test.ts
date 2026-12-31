import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyMainChatRetryError,
  computeExponentialBackoffMs,
  executeMainChatWithRetryAndFallback,
  formatMainChatExhaustedError,
  resolveMainChatFallbackModel,
  sleepWithAbort,
  type MainChatAttemptLike,
} from './main-chat-model-retry'

const collectSleep = () => {
  const delays: number[] = []
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms)
    },
  }
}

test('computeExponentialBackoffMs grows exponentially and caps at maxDelayMs', () => {
  assert.equal(computeExponentialBackoffMs(1), 600)
  assert.equal(computeExponentialBackoffMs(2), 1200)
  assert.equal(computeExponentialBackoffMs(3), 2400)
  assert.equal(computeExponentialBackoffMs(4), 4800)
  assert.equal(computeExponentialBackoffMs(5), 5000)
  assert.equal(computeExponentialBackoffMs(1, { baseDelayMs: 100, maxDelayMs: 250 }), 100)
  assert.equal(computeExponentialBackoffMs(3, { baseDelayMs: 100, maxDelayMs: 250 }), 250)
})

test('classifyMainChatRetryError treats transient provider failures as retryable', () => {
  const cases = [
    new Error('HTTP 429 Too Many Requests'),
    new Error('HTTP 502 Bad Gateway'),
    new Error('503 Service Unavailable'),
    new Error('Request timed out while waiting for the model'),
    new Error('fetch failed: ECONNRESET'),
    Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    new Error('model_unavailable'),
  ]

  for (const error of cases) {
    const result = classifyMainChatRetryError(error)
    assert.equal(result.retryable, true, `${String(error)} should be retryable`)
    assert.equal(result.allowFallback, true, `${String(error)} should allow fallback`)
  }
})

test('executeMainChatWithRetryAndFallback retries 429, 503, timeout, and network errors with exponential backoff', async () => {
  const transientErrors = [
    new Error('HTTP 429 Too Many Requests'),
    new Error('HTTP 503 Service Unavailable'),
    new Error('Request timed out'),
    new Error('fetch failed: ECONNREFUSED'),
  ]

  for (const transientError of transientErrors) {
    const { delays, sleep } = collectSleep()
    const statuses: string[] = []
    let calls = 0
    const result = await executeMainChatWithRetryAndFallback({
      primaryModel: 'primary',
      maxRetries: 2,
      sleep,
      onStatus: (event) => {
        statuses.push(event.status)
      },
      runAttempt: async () => {
        calls += 1
        if (calls < 3) {
          throw transientError
        }
        return { ok: true, output: 'recovered', sessionId: 's-1' }
      },
    })

    assert.equal(result.ok, true)
    if (!result.ok) {
      continue
    }
    assert.equal(result.result.output, 'recovered')
    assert.equal(result.attempts, 3)
    assert.equal(result.retries, 2)
    assert.deepEqual(delays, [600, 1200])
    assert.deepEqual(statuses, ['retrying', 'retrying'])
  }
})

test('executeMainChatWithRetryAndFallback short-circuits abort signals and non-retryable auth/client errors', async () => {
  const nonRetryableErrors = [
    new Error('HTTP 400 Bad Request'),
    new Error('HTTP 401 Unauthorized'),
    new Error('HTTP 403 Forbidden'),
    new Error('invalid_api_key'),
    new Error('missing_api_key'),
    new Error('image_input_unsupported'),
    new Error('TokenQuotaLimitError: token 配额已用完'),
    new Error('模型 gpt-4 不在本协作区允许使用的模型白名单内。'),
  ]

  for (const error of nonRetryableErrors) {
    const { delays, sleep } = collectSleep()
    let calls = 0
    const result = await executeMainChatWithRetryAndFallback({
      primaryModel: 'primary',
      customAgentFallbackModel: 'backup',
      maxRetries: 2,
      sleep,
      runAttempt: async () => {
        calls += 1
        throw error
      },
    })

    assert.equal(result.ok, false, `${error.message} should fail`)
    if (result.ok) {
      continue
    }
    assert.equal(result.classification.retryable, false)
    assert.equal(result.attempts, 1)
    assert.equal(calls, 1)
    assert.deepEqual(delays, [])
    assert.equal(result.usedFallback, false)
  }

  const controller = new AbortController()
  controller.abort('user_stop')
  let abortCalls = 0
  const aborted = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    customAgentFallbackModel: 'backup',
    signal: controller.signal,
    sleep: async () => {},
    runAttempt: async () => {
      abortCalls += 1
      return { ok: true, output: 'should not run' }
    },
  })
  assert.equal(aborted.ok, false)
  if (!aborted.ok) {
    assert.equal(aborted.aborted, true)
    assert.equal(aborted.classification.category, 'aborted')
  }
  assert.equal(abortCalls, 0)

  const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
  let abortErrorCalls = 0
  const abortErrorResult = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    customAgentFallbackModel: 'backup',
    sleep: async () => {},
    runAttempt: async () => {
      abortErrorCalls += 1
      throw abortError
    },
  })
  assert.equal(abortErrorResult.ok, false)
  if (!abortErrorResult.ok) {
    assert.equal(abortErrorResult.aborted, true)
  }
  assert.equal(abortErrorCalls, 1)
})

test('executeMainChatWithRetryAndFallback fails over to fallback model after primary retries are exhausted', async () => {
  const { delays, sleep } = collectSleep()
  const seenModels: string[] = []
  const statuses: Array<{ phase: string; model: string; status: string }> = []
  const result = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    customAgentFallbackModel: 'backup',
    runtimeDefaultModel: 'runtime-default',
    maxRetries: 2,
    sleep,
    onStatus: (event) => {
      statuses.push({ phase: event.phase, model: event.model, status: event.status })
    },
    runAttempt: async ({ model }) => {
      seenModels.push(model)
      if (model === 'primary') {
        throw new Error('HTTP 503 Service Unavailable')
      }
      return { ok: true, output: 'fallback reply', sessionId: 's-2' }
    },
  })

  assert.equal(result.ok, true)
  if (!result.ok) {
    return
  }
  assert.equal(result.result.output, 'fallback reply')
  assert.equal(result.usedFallback, true)
  assert.equal(result.model, 'backup')
  assert.equal(result.fallbackModel, 'backup')
  assert.equal(result.attempts, 4)
  assert.deepEqual(seenModels, ['primary', 'primary', 'primary', 'backup'])
  assert.deepEqual(delays, [600, 1200])
  assert.deepEqual(statuses.map((item) => item.status), ['retrying', 'retrying', 'fallback'])
})

test('executeMainChatWithRetryAndFallback handles failed result objects as retryable failures', async () => {
  const { delays, sleep } = collectSleep()
  const seenModels: string[] = []
  const result = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    runtimeDefaultModel: 'runtime-default',
    maxRetries: 1,
    sleep,
    runAttempt: async ({ model }): Promise<MainChatAttemptLike> => {
      seenModels.push(model)
      if (model === 'primary') {
        return { ok: false, output: 'HTTP 503 Service Unavailable' }
      }
      return { ok: true, output: 'ok from runtime default' }
    },
  })

  assert.equal(result.ok, true)
  if (!result.ok) {
    return
  }
  assert.equal(result.usedFallback, true)
  assert.equal(result.model, 'runtime-default')
  assert.deepEqual(seenModels, ['primary', 'primary', 'runtime-default'])
  assert.deepEqual(delays, [600])
})

test('resolveMainChatFallbackModel prefers custom agent fallback and skips empty or identical fallbacks', () => {
  assert.equal(resolveMainChatFallbackModel({
    primaryModel: 'primary',
    customAgentFallbackModel: 'custom-fallback',
    runtimeDefaultModel: 'runtime-default',
  }), 'custom-fallback')

  assert.equal(resolveMainChatFallbackModel({
    primaryModel: 'primary',
    customAgentFallbackModel: '',
    runtimeDefaultModel: 'runtime-default',
  }), 'runtime-default')

  assert.equal(resolveMainChatFallbackModel({
    primaryModel: 'primary',
    customAgentFallbackModel: ' primary ',
    runtimeDefaultModel: 'runtime-default',
  }), 'runtime-default')

  assert.equal(resolveMainChatFallbackModel({
    primaryModel: 'primary',
    customAgentFallbackModel: '',
    runtimeDefaultModel: 'primary',
  }), '')

  assert.equal(resolveMainChatFallbackModel({
    primaryModel: 'primary',
    customAgentFallbackModel: '   ',
    runtimeDefaultModel: '',
  }), '')
})

test('executeMainChatWithRetryAndFallback skips fallback when empty or identical to primary', async () => {
  for (const fallback of ['', 'primary', '  primary  ']) {
    const { delays, sleep } = collectSleep()
    const seenModels: string[] = []
    const result = await executeMainChatWithRetryAndFallback({
      primaryModel: 'primary',
      customAgentFallbackModel: fallback,
      maxRetries: 1,
      sleep,
      runAttempt: async ({ model }) => {
        seenModels.push(model)
        throw new Error('HTTP 503 Service Unavailable')
      },
    })

    assert.equal(result.ok, false)
    if (result.ok) {
      continue
    }
    assert.equal(result.usedFallback, false)
    assert.equal(result.attempts, 2)
    assert.deepEqual(seenModels, ['primary', 'primary'])
    assert.deepEqual(delays, [600])
  }
})

test('executeMainChatWithRetryAndFallback does not retry after partial assistant output was emitted', async () => {
  const { delays, sleep } = collectSleep()
  let calls = 0
  const result = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    customAgentFallbackModel: 'backup',
    maxRetries: 2,
    sleep,
    hasEmittedPartialOutput: () => true,
    runAttempt: async () => {
      calls += 1
      throw new Error('HTTP 503 Service Unavailable')
    },
  })

  assert.equal(result.ok, false)
  assert.equal(calls, 1)
  assert.deepEqual(delays, [])
  if (!result.ok) {
    assert.equal(result.usedFallback, false)
  }
})

test('executeMainChatWithRetryAndFallback resets attempt state before retry and fallback', async () => {
  const resets: Array<{ previousModel: string; nextModel: string; isFallback: boolean }> = []
  const result = await executeMainChatWithRetryAndFallback({
    primaryModel: 'primary',
    customAgentFallbackModel: 'backup',
    maxRetries: 1,
    sleep: async () => {},
    resetAttemptState: (event) => {
      resets.push(event)
    },
    runAttempt: async ({ model }) => {
      if (model === 'primary') {
        throw new Error('HTTP 503 Service Unavailable')
      }
      return { ok: true, output: 'ok' }
    },
  })

  assert.equal(result.ok, true)
  assert.deepEqual(resets, [
    { previousModel: 'primary', nextModel: 'primary', isFallback: false },
    { previousModel: 'primary', nextModel: 'backup', isFallback: true },
  ])
})

test('sleepWithAbort rejects promptly when the signal is aborted', async () => {
  const controller = new AbortController()
  const promise = sleepWithAbort(10_000, controller.signal)
  controller.abort('user_stop')
  await assert.rejects(promise, (error: unknown) => {
    return error instanceof Error && error.name === 'AbortError'
  })
})

test('formatMainChatExhaustedError produces plain-language zh and en messages without leaking raw errors', () => {
  const error = new Error('HTTP 429 Too Many Requests\n    at run (/opt/wemux-worker/lib/secret.js:12:3)\ntoken=sk-secret123456789')

  const zh = formatMainChatExhaustedError({
    error,
    attempts: 4,
    primaryModel: 'primary',
    fallbackModel: 'backup',
    usedFallback: true,
    language: 'zh',
  })
  assert.match(zh, /模型服务请求过于频繁或额度不足/)
  assert.match(zh, /已自动尝试 4 次/)
  assert.match(zh, /备用模型/)

  const en = formatMainChatExhaustedError({
    error,
    attempts: 4,
    primaryModel: 'primary',
    fallbackModel: 'backup',
    usedFallback: true,
    language: 'en',
  })
  assert.match(en, /rate-limited or out of quota/)
  assert.match(en, /Automatic retries attempted 4 times/)
  assert.match(en, /fallback model/)

  for (const message of [zh, en]) {
    assert.doesNotMatch(message, /sk-secret|\/opt\/|at run \(|HTTP 429|Too Many Requests/i)
  }

  const unknownError = formatMainChatExhaustedError({
    error: 'Something exploded with token=sk-supersecret at /usr/local/app.js\n    at handler (/tmp/x.js:1:1)',
    attempts: 1,
    language: 'en',
  })
  const unknownZh = formatMainChatExhaustedError({
    error: 'Something exploded with token=sk-supersecret at /usr/local/app.js\n    at handler (/tmp/x.js:1:1)',
    attempts: 1,
    language: 'zh',
  })
  assert.doesNotMatch(unknownError, /sk-supersecret|\/usr\/local|\/tmp\/|at handler/i)
  assert.doesNotMatch(unknownZh, /sk-supersecret|\/usr\/local|\/tmp\/|at handler/i)
  assert.match(unknownError, /could not be completed/i)
  assert.match(unknownZh, /本次执行没有完成/)
})
