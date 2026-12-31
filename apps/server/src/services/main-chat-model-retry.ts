/**
 * [INPUT]: Main-chat executor failures, abort signals, configured model candidates, and an injectable attempt runner.
 * [OUTPUT]: Error classification, abort-aware exponential backoff, fallback model resolution, retry/fallback execution, and localized exhausted errors.
 * [POS]: Main-chat model retry and failover boundary; keeps project-main-chat route orchestration minimal and independently testable.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import {
  normalizeUserFacingError,
  type UserFacingErrorCategory,
  type UserFacingErrorLanguage,
} from '@shared/user-facing-error'

export type MainChatRetryErrorCategory =
  | 'aborted'
  | 'image_input_unsupported'
  | 'missing_api_key'
  | 'invalid_api_key'
  | 'quota_blocked'
  | 'team_model_policy_blocked'
  | 'rate_limit'
  | 'server_unavailable'
  | 'timeout'
  | 'network'
  | 'model_unavailable'
  | 'executor_unavailable'
  | 'unknown'

export type MainChatRetryErrorClassification = {
  category: MainChatRetryErrorCategory
  retryable: boolean
  allowFallback: boolean
  reason: string
  statusCode?: number
}

export type MainChatRetryBackoffOptions = {
  maxRetries?: number
  baseDelayMs?: number
  maxDelayMs?: number
}

export const DEFAULT_MAIN_CHAT_MAX_RETRIES = 2
export const DEFAULT_MAIN_CHAT_BACKOFF_BASE_MS = 600
export const DEFAULT_MAIN_CHAT_BACKOFF_MAX_MS = 5000

export type MainChatAttemptLike = {
  ok?: boolean
  output?: string
  aborted?: boolean
  abortReason?: string
  retryable?: boolean
  reasonCode?: string
}

export type MainChatRetryStatusEvent = {
  phase: 'retry' | 'fallback' | 'exhausted'
  status: 'retrying' | 'fallback' | 'error'
  attempt: number
  maxAttempts: number
  model: string
  primaryModel: string
  fallbackModel: string
  usedFallback: boolean
  delayMs?: number
  currentStep: string
  message: string
}

export type MainChatAttemptContext = {
  model: string
  isFallback: boolean
  attempt: number
  totalAttempt: number
  usedFallback: boolean
}

export type ExecuteMainChatWithRetryAndFallbackParams<T extends MainChatAttemptLike> = {
  primaryModel?: string
  customAgentFallbackModel?: string
  runtimeDefaultModel?: string
  signal?: AbortSignal
  language?: UserFacingErrorLanguage
  maxRetries?: number
  baseDelayMs?: number
  maxDelayMs?: number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  onStatus?: (event: MainChatRetryStatusEvent) => void
  runAttempt: (context: MainChatAttemptContext) => Promise<T> | T
  resolveFallbackModel?: (params: {
    primaryModel: string
    customAgentFallbackModel: string
    runtimeDefaultModel: string
  }) => string
  hasEmittedPartialOutput?: () => boolean
  resetAttemptState?: (params: {
    previousModel: string
    nextModel: string
    isFallback: boolean
  }) => void
}

export type ExecuteMainChatWithRetryAndFallbackSuccess<T extends MainChatAttemptLike> = {
  ok: true
  result: T
  attempts: number
  retries: number
  primaryModel: string
  model: string
  fallbackModel: string
  usedFallback: boolean
}

export type ExecuteMainChatWithRetryAndFallbackFailure<T extends MainChatAttemptLike> = {
  ok: false
  result?: T
  error: unknown
  classification: MainChatRetryErrorClassification
  attempts: number
  retries: number
  primaryModel: string
  model: string
  fallbackModel: string
  usedFallback: boolean
  aborted: boolean
  message: string
}

export type ExecuteMainChatWithRetryAndFallbackResult<T extends MainChatAttemptLike> =
  | ExecuteMainChatWithRetryAndFallbackSuccess<T>
  | ExecuteMainChatWithRetryAndFallbackFailure<T>

const asRecord = (value: unknown): Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

const firstNonEmptyString = (...values: unknown[]): string => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return ''
}

const extractErrorMessage = (error: unknown): string => {
  if (typeof error === 'string') {
    return error.trim()
  }
  if (error instanceof Error) {
    return error.message.trim()
  }
  const record = asRecord(error)
  return firstNonEmptyString(record.message, record.output, record.error)
}

const readErrorText = (error: unknown): string => {
  const parts: string[] = []
  const message = extractErrorMessage(error)
  if (message) {
    parts.push(message)
  }
  const record = asRecord(error)
  const code = firstNonEmptyString(record.code, record.reasonCode, record.errorCode, record.abortReason)
  if (code && !parts.some((part) => part.includes(code))) {
    parts.push(code)
  }
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  if (name && name !== 'Error' && !parts.some((part) => part.includes(name))) {
    parts.push(name)
  }
  const nested = asRecord(record.attemptResult)
  const nestedCode = firstNonEmptyString(nested.reasonCode, nested.code, nested.output)
  if (nestedCode && !parts.some((part) => part.includes(nestedCode))) {
    parts.push(nestedCode)
  }
  return parts.join(' ')
}

const readHttpStatus = (error: unknown, message: string): number | undefined => {
  const record = asRecord(error)
  const response = asRecord(record.response)
  const cause = asRecord(record.cause)
  const nested = asRecord(record.attemptResult)
  const numericCandidates = [
    record.status,
    record.statusCode,
    record.httpStatus,
    response.status,
    response.statusCode,
    cause.status,
    cause.statusCode,
    nested.status,
    nested.statusCode,
  ]
  for (const candidate of numericCandidates) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599) {
      return candidate
    }
  }

  const prefixed = message.match(/\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:\s*code)?\s*[:=]?\s*)([45]\d{2})\b/i)
  if (prefixed) {
    return Number(prefixed[1])
  }

  const leading = message.match(/^\s*([45]\d{2})\b/)
  if (leading) {
    return Number(leading[1])
  }

  const suffixed = message.match(/\b([45]\d{2})\s+(?:error|bad request|unauthorized|forbidden|not found|too many requests|internal server error|bad gateway|service unavailable|gateway timeout)\b/i)
  if (suffixed) {
    return Number(suffixed[1])
  }

  return undefined
}

const resolveAbortReason = (error: unknown, signal?: AbortSignal): string => {
  const record = asRecord(error)
  const errorReason = firstNonEmptyString(record.abortReason)
  if (errorReason) {
    return errorReason
  }
  const signalReason = signal?.reason
  if (typeof signalReason === 'string' && signalReason.trim()) {
    return signalReason.trim()
  }
  const signalRecord = asRecord(signalReason)
  const nestedReason = firstNonEmptyString(signalRecord.reason)
  return nestedReason || 'unknown'
}

const isAbortLikeError = (error: unknown, signal?: AbortSignal): boolean => {
  if (signal?.aborted) {
    return true
  }

  const record = asRecord(error)
  const name = error instanceof Error ? error.name : firstNonEmptyString(record.name)
  const abortReason = firstNonEmptyString(record.abortReason)
  if (abortReason === 'server_timeout') {
    return false
  }
  if (abortReason === 'user_stop' || abortReason === 'server_abort') {
    return true
  }
  if (record.aborted === true || name === 'AbortError') {
    return true
  }

  const message = extractErrorMessage(error)
  return /user[_\s-]?(?:stop|cancel)|explicit(?:ly)?\s+cancel|已停止|用户(?:停止|取消)|本次回复已中止|operation\s+(?:was\s+)?aborted|request\s+(?:was\s+)?(?:aborted|cancelled|canceled)/i.test(message)
}

const isLocalTokenQuotaError = (error: unknown, text: string): boolean => {
  const record = asRecord(error)
  const names = [
    error instanceof Error ? error.name : '',
    firstNonEmptyString(record.name),
    firstNonEmptyString(record.code, record.reasonCode),
  ]
  if (names.some((name) => /token[_\s-]*quota/i.test(name))) {
    return true
  }
  return /token[\s_-]*quota|token\s*配额|配额.*已用完|已暂停新的\s*bot\s*执行|quota\s+limit\s+reached\s+for\s+token/i.test(text)
}

const isTeamModelPolicyBlockedError = (error: unknown, text: string): boolean => {
  const record = asRecord(error)
  const names = [
    firstNonEmptyString(record.code, record.reasonCode),
    error instanceof Error ? error.name : '',
  ]
  if (names.some((name) => /team[_\s-]*model[_\s-]*(?:policy|blocked)/i.test(name))) {
    return true
  }
  return /team[\s_-]*model[\s_-]*policy|team\s+model\s+policy|模型白名单|不在本协作区允许使用的模型白名单|not\s+(?:allowed|permitted)\s+by\s+(?:the\s+)?team\s+model\s+policy/i.test(text)
}

const classification = (
  category: MainChatRetryErrorCategory,
  retryable: boolean,
  allowFallback: boolean,
  reason: string,
  statusCode?: number,
): MainChatRetryErrorClassification => ({
  category,
  retryable,
  allowFallback,
  reason,
  ...(statusCode ? { statusCode } : {}),
})

const classifyKnownFacingCategory = (
  category: UserFacingErrorCategory,
): MainChatRetryErrorClassification | null => {
  switch (category) {
    case 'image_input_unsupported':
      return classification('image_input_unsupported', false, false, 'image_input_unsupported')
    case 'missing_api_key':
      return classification('missing_api_key', false, false, 'missing_api_key')
    case 'invalid_api_key':
      return classification('invalid_api_key', false, false, 'invalid_api_key')
    case 'rate_limited':
      return classification('rate_limit', true, true, 'rate_limited')
    case 'timeout':
      return classification('timeout', true, true, 'timeout')
    case 'network':
      return classification('network', true, true, 'network')
    case 'model_unavailable':
      return classification('model_unavailable', true, true, 'model_unavailable')
    case 'executor_unavailable':
      return classification('executor_unavailable', false, false, 'executor_unavailable')
    default:
      return null
  }
}

export const classifyMainChatRetryError = (
  error: unknown,
  signal?: AbortSignal,
): MainChatRetryErrorClassification => {
  if (isAbortLikeError(error, signal)) {
    const abortReason = resolveAbortReason(error, signal)
    return classification('aborted', false, false, `aborted:${abortReason}`)
  }

  const message = extractErrorMessage(error)
  const text = readErrorText(error)
  const probeText = text.replace(/_/g, ' ')

  if (isLocalTokenQuotaError(error, text)) {
    return classification('quota_blocked', false, false, 'token_quota_limit')
  }
  if (isTeamModelPolicyBlockedError(error, text)) {
    return classification('team_model_policy_blocked', false, false, 'team_model_policy_blocked')
  }

  const normalized = normalizeUserFacingError(probeText, { language: 'zh', mode: 'preserve' })
  if (normalized.category !== 'unknown') {
    const known = classifyKnownFacingCategory(normalized.category)
    if (known) {
      return known
    }
  }

  const explicitCodes = [
    error instanceof Error ? error.name : '',
    firstNonEmptyString(asRecord(error).code, asRecord(error).reasonCode),
    firstNonEmptyString(asRecord(asRecord(error).attemptResult).reasonCode),
  ]
  if (explicitCodes.some((code) => /image[_\s-]*input[_\s-]*unsupported/i.test(code)) || /image[_\s-]*input[_\s-]*unsupported/i.test(text)) {
    return classification('image_input_unsupported', false, false, 'image_input_unsupported')
  }
  if (explicitCodes.some((code) => /missing[_\s-]*api[_\s-]*key/i.test(code)) || /missing[_\s-]*api[_\s-]*key/i.test(text)) {
    return classification('missing_api_key', false, false, 'missing_api_key')
  }
  if (explicitCodes.some((code) => /invalid[_\s-]*api[_\s-]*key/i.test(code)) || /invalid[_\s-]*api[_\s-]*key/i.test(text)) {
    return classification('invalid_api_key', false, false, 'invalid_api_key')
  }

  const modelUnavailablePattern = /\bmodel[_\s-]*unavailable\b|\bmodel\b.{0,50}\b(?:not found|does not exist|not available|is unavailable|not supported|unknown|invalid)\b|\b(?:unknown|unsupported|invalid|no such)\s+model\b|模型.{0,20}(?:不存在|不可用|不支持|未找到|无效)|未找到.{0,10}模型/i
  if (modelUnavailablePattern.test(probeText)) {
    return classification('model_unavailable', true, true, 'model_unavailable')
  }

  const statusCode = readHttpStatus(error, message)
  if (statusCode === 400) {
    return classification('unknown', false, false, 'http_400', statusCode)
  }
  if (statusCode === 401 || statusCode === 403) {
    return classification('invalid_api_key', false, false, `http_${statusCode}`, statusCode)
  }
  if (statusCode === 404) {
    return classification('unknown', false, false, 'http_404', statusCode)
  }
  if (statusCode === 429) {
    return classification('rate_limit', true, true, 'http_429', statusCode)
  }
  if (statusCode === 408) {
    return classification('timeout', true, true, 'http_408', statusCode)
  }
  if (statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504) {
    return classification('server_unavailable', true, true, `http_${statusCode}`, statusCode)
  }

  if (/overloaded|bad\s+gateway|service\s+unavailable|internal\s+server\s+error|gateway\s+timeout|server_error|api_error/i.test(probeText)) {
    return classification('server_unavailable', true, true, 'server_transient')
  }

  if (/rate[\s_-]*limit|too\s+many\s+requests|throttl|请求过于频繁|频率限制|限流/i.test(probeText)) {
    return classification('rate_limit', true, true, 'rate_limit')
  }

  if (/timed?\s*out|timeout|etimedout|esockettimedout|server_timeout|请求超时|响应超时|生成超时/i.test(probeText)) {
    return classification('timeout', true, true, 'timeout')
  }

  if (/econnreset|econnrefused|enotfound|eai_again|enetunreach|ehostunreach|socket\s+hang\s+up|fetch\s+failed|failed\s+to\s+fetch|network\s*(?:error|request\s+failed|is\s+unreachable)|connection\s+(?:reset|refused|closed|error|failed)|无法连接模型|连接模型.*失败|网络.*(?:失败|错误|不可用)/i.test(probeText)) {
    return classification('network', true, true, 'network')
  }

  const record = asRecord(error)
  if (record.retryable === true) {
    return classification('unknown', true, true, 'retryable_result')
  }

  return classification('unknown', false, false, 'unknown')
}

export const computeExponentialBackoffMs = (
  attempt: number,
  options: MainChatRetryBackoffOptions = {},
): number => {
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_MAIN_CHAT_BACKOFF_BASE_MS)
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_MAIN_CHAT_BACKOFF_MAX_MS)
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1
  const delay = baseDelayMs * (2 ** (normalizedAttempt - 1))
  return Math.min(maxDelayMs, Math.round(delay))
}

export const createMainChatAbortError = (
  message = '已停止',
  abortReason?: string,
): Error => {
  const error = new Error(message)
  error.name = 'AbortError'
  if (abortReason) {
    ;(error as Error & { abortReason?: string }).abortReason = abortReason
  }
  return error
}

export const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) {
    return Promise.reject(createMainChatAbortError('本次回复已中止', resolveAbortReason(undefined, signal)))
  }
  if (!Number.isFinite(ms) || ms <= 0) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = () => {
      clearTimeout(timeout)
      reject(createMainChatAbortError('本次回复已中止', resolveAbortReason(undefined, signal)))
    }

    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const resolveMainChatFallbackModel = (params: {
  primaryModel?: string
  customAgentFallbackModel?: string
  runtimeDefaultModel?: string
}): string => {
  const primaryModel = params.primaryModel?.trim() ?? ''
  const customFallback = params.customAgentFallbackModel?.trim() ?? ''
  if (customFallback && customFallback !== primaryModel) {
    return customFallback
  }
  const runtimeDefault = params.runtimeDefaultModel?.trim() ?? ''
  if (runtimeDefault && runtimeDefault !== primaryModel) {
    return runtimeDefault
  }
  return ''
}

export const formatMainChatExhaustedError = (params: {
  error?: unknown
  attempts?: number
  primaryModel?: string
  fallbackModel?: string
  usedFallback?: boolean
  language?: UserFacingErrorLanguage
}): string => {
  const language: UserFacingErrorLanguage = params.language === 'en' ? 'en' : 'zh'
  const raw = params.error
  const normalized = normalizeUserFacingError(raw, { language, mode: 'generic' })
  const attempts = typeof params.attempts === 'number' && Number.isFinite(params.attempts)
    ? Math.max(0, Math.floor(params.attempts))
    : 0
  const fallbackModel = params.fallbackModel?.trim() ?? ''
  const notes: string[] = []

  if (attempts > 1) {
    notes.push(language === 'en'
      ? `Automatic retries attempted ${attempts} times.`
      : `已自动尝试 ${attempts} 次。`)
  }
  if (params.usedFallback && fallbackModel) {
    notes.push(language === 'en'
      ? `Switched to fallback model "${fallbackModel}", but the request still failed.`
      : `已切换到备用模型「${fallbackModel}」，但仍未成功。`)
  }

  return notes.length > 0 ? `${normalized.message}\n${notes.join(' ')}` : normalized.message
}

const normalizeFailedAttemptError = (result: MainChatAttemptLike): Error | null => {
  if (result.ok !== false) {
    return null
  }

  const output = typeof result.output === 'string' ? result.output.trim() : ''
  const aborted = result.aborted === true
    || Boolean(result.abortReason && result.abortReason !== 'server_timeout')
  if (aborted) {
    const abortReason = result.abortReason?.trim() || 'unknown'
    const error = createMainChatAbortError(
      output || (abortReason === 'user_stop' ? '已停止' : '本次回复已中止'),
      abortReason,
    )
    ;(error as Error & { attemptResult?: MainChatAttemptLike }).attemptResult = result
    return error
  }

  const error = new Error(output || 'Main chat model request failed.')
  error.name = 'MainChatAttemptError'
  const enriched = error as Error & {
    attemptResult?: MainChatAttemptLike
    retryable?: boolean
    reasonCode?: string
  }
  enriched.attemptResult = result
  if (typeof result.retryable === 'boolean') {
    enriched.retryable = result.retryable
  }
  if (typeof result.reasonCode === 'string' && result.reasonCode.trim()) {
    enriched.reasonCode = result.reasonCode.trim()
  }
  return error
}

const normalizeAttemptFailure = (error: unknown): {
  error: unknown
  classification: MainChatRetryErrorClassification
} => {
  const classificationResult = classifyMainChatRetryError(error)
  return { error, classification: classificationResult }
}

export const executeMainChatWithRetryAndFallback = async <T extends MainChatAttemptLike>(
  params: ExecuteMainChatWithRetryAndFallbackParams<T>,
): Promise<ExecuteMainChatWithRetryAndFallbackResult<T>> => {
  const language: UserFacingErrorLanguage = params.language === 'en' ? 'en' : 'zh'
  const primaryModel = params.primaryModel?.trim() ?? ''
  const customAgentFallbackModel = params.customAgentFallbackModel?.trim() ?? ''
  const runtimeDefaultModel = params.runtimeDefaultModel?.trim() ?? ''
  const resolvedFallback = params.resolveFallbackModel
    ? params.resolveFallbackModel({
      primaryModel,
      customAgentFallbackModel,
      runtimeDefaultModel,
    })
    : resolveMainChatFallbackModel({
      primaryModel,
      customAgentFallbackModel,
      runtimeDefaultModel,
    })
  const fallbackModel = resolvedFallback.trim()
  const maxRetries = Math.max(0, Math.floor(params.maxRetries ?? DEFAULT_MAIN_CHAT_MAX_RETRIES))
  const maxAttemptsPerModel = maxRetries + 1
  const sleep = params.sleep ?? sleepWithAbort

  let attempts = 0
  let retries = 0
  let usedFallback = false
  let lastModel = primaryModel
  let lastError: unknown = new Error('Main chat model request failed.')
  let lastResult: T | undefined
  let lastClassification = classifyMainChatRetryError(lastError, params.signal)

  const buildFailure = (
    error: unknown,
    errorClassification: MainChatRetryErrorClassification,
    options?: { result?: T; usedFallback?: boolean; model?: string },
  ): ExecuteMainChatWithRetryAndFallbackFailure<T> => {
    const aborted = errorClassification.category === 'aborted'
    const message = formatMainChatExhaustedError({
      error,
      attempts,
      primaryModel,
      fallbackModel,
      usedFallback: options?.usedFallback ?? usedFallback,
      language,
    })
    return {
      ok: false,
      ...(options?.result ? { result: options.result } : {}),
      error,
      classification: errorClassification,
      attempts,
      retries,
      primaryModel,
      model: options?.model ?? lastModel,
      fallbackModel,
      usedFallback: options?.usedFallback ?? usedFallback,
      aborted,
      message,
    }
  }

  const phases: Array<{ model: string; isFallback: boolean }> = [
    { model: primaryModel, isFallback: false },
  ]
  if (fallbackModel && fallbackModel !== primaryModel) {
    phases.push({ model: fallbackModel, isFallback: true })
  }

  let shouldTryFallback = false

  for (let phaseIndex = 0; phaseIndex < phases.length; phaseIndex += 1) {
    const phase = phases[phaseIndex]
    if (phase.isFallback) {
      if (!shouldTryFallback) {
        break
      }
      const previousModel = lastModel
      usedFallback = true
      lastModel = phase.model
      params.onStatus?.({
        phase: 'fallback',
        status: 'fallback',
        attempt: 1,
        maxAttempts: maxAttemptsPerModel,
        model: phase.model,
        primaryModel,
        fallbackModel,
        usedFallback: true,
        currentStep: language === 'en'
          ? `Switching to fallback model ${phase.model}...`
          : `主模型不可用，正在切换到备用模型 ${phase.model}...`,
        message: 'switching_to_fallback_model',
      })
      params.resetAttemptState?.({
        previousModel,
        nextModel: phase.model,
        isFallback: true,
      })
    }

    for (let attempt = 1; attempt <= maxAttemptsPerModel; attempt += 1) {
      if (params.signal?.aborted) {
        const abortError = createMainChatAbortError(
          '本次回复已中止',
          resolveAbortReason(undefined, params.signal),
        )
        lastError = abortError
        lastClassification = classifyMainChatRetryError(abortError, params.signal)
        return buildFailure(abortError, lastClassification, { result: lastResult })
      }

      if (!phase.isFallback && attempt > 1) {
        const previousModel = lastModel
        lastModel = phase.model
        params.resetAttemptState?.({
          previousModel,
          nextModel: phase.model,
          isFallback: false,
        })
      } else if (phase.isFallback && attempt > 1) {
        const previousModel = lastModel
        lastModel = phase.model
        params.resetAttemptState?.({
          previousModel,
          nextModel: phase.model,
          isFallback: true,
        })
      }

      lastModel = phase.model
      attempts += 1
      try {
        const result = await params.runAttempt({
          model: phase.model,
          isFallback: phase.isFallback,
          attempt,
          totalAttempt: attempts,
          usedFallback: phase.isFallback,
        })
        const failedResultError = normalizeFailedAttemptError(result)
        if (failedResultError) {
          throw failedResultError
        }

        return {
          ok: true,
          result,
          attempts,
          retries,
          primaryModel,
          model: phase.model,
          fallbackModel,
          usedFallback: phase.isFallback,
        }
      } catch (caught) {
        lastError = caught
        lastResult = asRecord(caught).attemptResult as T | undefined
        if (isAbortLikeError(caught, params.signal)) {
          lastClassification = classifyMainChatRetryError(caught, params.signal)
          return buildFailure(caught, lastClassification, { result: lastResult })
        }

        const normalizedFailure = normalizeAttemptFailure(caught)
        lastError = normalizedFailure.error
        lastClassification = normalizedFailure.classification

        if (!lastClassification.retryable) {
          return buildFailure(lastError, lastClassification, { result: lastResult })
        }

        if (params.hasEmittedPartialOutput?.()) {
          lastClassification = {
            ...lastClassification,
            retryable: false,
            allowFallback: false,
            reason: 'partial_output_emitted',
          }
          return buildFailure(lastError, lastClassification, { result: lastResult })
        }

        if (attempt <= maxRetries) {
          const retryNumber = attempt
          const delayMs = computeExponentialBackoffMs(retryNumber, {
            maxRetries,
            baseDelayMs: params.baseDelayMs,
            maxDelayMs: params.maxDelayMs,
          })
          retries += 1
          params.onStatus?.({
            phase: 'retry',
            status: 'retrying',
            attempt: retryNumber,
            maxAttempts: maxRetries,
            model: phase.model,
            primaryModel,
            fallbackModel,
            usedFallback: phase.isFallback,
            delayMs,
            currentStep: language === 'en'
              ? `Model request failed, retrying (${retryNumber}/${maxRetries})...`
              : `模型请求失败，正在重试（第 ${retryNumber}/${maxRetries} 次）...`,
            message: 'retrying_model_request',
          })
          try {
            await sleep(delayMs, params.signal)
          } catch (sleepError) {
            lastError = sleepError
            lastClassification = classifyMainChatRetryError(sleepError, params.signal)
            return buildFailure(lastError, lastClassification, { result: lastResult })
          }
          continue
        }

        if (!phase.isFallback && fallbackModel && fallbackModel !== primaryModel && lastClassification.allowFallback) {
          shouldTryFallback = true
          break
        }

        return buildFailure(lastError, lastClassification, { result: lastResult })
      }
    }
  }

  return buildFailure(lastError, lastClassification, { result: lastResult })
}
