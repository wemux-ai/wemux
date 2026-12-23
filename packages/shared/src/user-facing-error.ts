// [INPUT]: Raw runtime / model-provider / persisted chat error text and target language
// [OUTPUT]: Friendly localized user-facing error messages, category classification, and redacted debug detail
// [POS]: Shared pure user-facing error normalization boundary for worker runners, server persistence, and web rendering
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type UserFacingErrorLanguage = 'zh' | 'en'

export type UserFacingErrorCategory =
  | 'image_input_unsupported'
  | 'missing_api_key'
  | 'invalid_api_key'
  | 'rate_limited'
  | 'timeout'
  | 'network'
  | 'model_unavailable'
  | 'executor_unavailable'
  | 'unknown'

export type UserFacingErrorMessageMode = 'auto' | 'generic' | 'preserve'

export type NormalizeUserFacingErrorOptions = {
  language?: UserFacingErrorLanguage
  mode?: UserFacingErrorMessageMode
}

export type NormalizedUserFacingError = {
  category: UserFacingErrorCategory
  message: string
  detail: string
  known: boolean
  rewritten: boolean
}

export const USER_FACING_ERROR_MESSAGES: Record<UserFacingErrorCategory, Record<UserFacingErrorLanguage, string>> = {
  image_input_unsupported: {
    zh: '当前模型不支持图片输入，请移除图片后重试，或切换到支持图片的模型。',
    en: 'The current model does not support image input. Remove the images and retry, or switch to a model that supports images.',
  },
  missing_api_key: {
    zh: '当前模型还没有配置可用的 API 密钥，请到「设置 → 模型」里配置后再重试。',
    en: 'This model does not have an API key configured yet. Add one in Settings → Models and try again.',
  },
  invalid_api_key: {
    zh: '模型 API 密钥无效或已过期，请到「设置 → 模型」检查或更新。',
    en: 'The model API key is invalid or expired. Check or update it in Settings → Models.',
  },
  rate_limited: {
    zh: '模型服务请求过于频繁或额度不足，请稍后重试或检查模型账户额度。',
    en: 'The model service is rate-limited or out of quota. Try again later or check your model account quota.',
  },
  timeout: {
    zh: '连接模型服务超时，请稍后重试或检查网络与模型地址。',
    en: 'Connecting to the model service timed out. Try again later or check your network and model endpoint.',
  },
  network: {
    zh: '连接模型服务失败，请稍后重试或检查网络与模型地址。',
    en: 'Failed to connect to the model service. Try again later or check your network and model endpoint.',
  },
  model_unavailable: {
    zh: '当前选择的模型不可用，请在「设置 → 模型」中重新选择。',
    en: 'The selected model is unavailable. Choose another model in Settings → Models.',
  },
  executor_unavailable: {
    zh: '当前没有可用的执行节点。请先连接电脑或本地执行节点，或在「执行」页启用官方云节点后再试。',
    en: 'No execution node is available. Connect a computer or local worker, or enable Hosted Cloud on the Execution page, then try again.',
  },
  unknown: {
    zh: '本次执行没有完成，请稍后重试；如果问题持续，请检查模型设置或执行日志。',
    en: 'The request could not be completed. Try again later; if the problem persists, check your model settings or execution logs.',
  },
}

type KnownUserFacingErrorCategory = Exclude<UserFacingErrorCategory, 'unknown'>

const CATEGORY_ORDER: KnownUserFacingErrorCategory[] = [
  'image_input_unsupported',
  'missing_api_key',
  'invalid_api_key',
  'rate_limited',
  'timeout',
  'network',
  'model_unavailable',
  'executor_unavailable',
]

const CATEGORY_PATTERNS: Record<KnownUserFacingErrorCategory, RegExp[]> = {
  image_input_unsupported: [
    /does not support image input/i,
    /image input(?:\s+is)?\s+not supported/i,
    /unsupported image input/i,
    /不支持图片输入/,
  ],
  missing_api_key: [
    /no api key (?:found|configured|provided|available)/i,
    /api key (?:is )?(?:missing|not set|not configured|required|unavailable)/i,
    /missing (?:api[_\s-]?key|api key)/i,
    /\/login\s+to\s+log\s+into\s+a\s+provider/i,
    /log\s+into\s+a\s+provider\s+via\s+oauth/i,
    /\bnot authenticated\b/i,
    /\bno credentials (?:found|configured|available)\b/i,
    /未配置.*api\s*密钥/i,
  ],
  invalid_api_key: [
    /\b(?:http\s*)?401\b/i,
    /\b(?:http\s*)?403\b/i,
    /\bunauthorized\b/i,
    /\binvalid\s+(?:api\s*)?key\b/i,
    /\bincorrect\s+api\s*key\b/i,
    /\binvalid\s+x-api-key\b/i,
    /\bapi\s*key\b.{0,24}\b(?:invalid|expired|revoked|incorrect|rejected)\b/i,
    /\b(?:invalid|expired|revoked|incorrect)\b.{0,24}\bapi\s*key\b/i,
    /\bauthentication\s+failed\b/i,
  ],
  rate_limited: [
    /\b(?:http\s*)?429\b/i,
    /\brate[\s_-]?limit(?:ed|ing)?\b/i,
    /\btoo many requests\b/i,
    /\binsufficient[_\s-]?quota\b/i,
    /\bquota\b/i,
    /\bexceeded\b.{0,30}\b(?:quota|limit|rate)\b/i,
    /请求过于频繁|频率限制|限流|配额不足|额度不足|余额不足/,
  ],
  timeout: [
    /\btime(?:d)?\s*out\b/i,
    /\btimeout\b/i,
    /\bETIMEDOUT\b/i,
    /\bESOCKETTIMEDOUT\b/i,
    /请求超时|连接模型.*超时|模型.*超时|响应超时|生成超时/,
  ],
  network: [
    /\bECONNREFUSED\b/i,
    /\bECONNRESET\b/i,
    /\bENOTFOUND\b/i,
    /\bEAI_AGAIN\b/i,
    /\bEHOSTUNREACH\b/i,
    /\bENETUNREACH\b/i,
    /\bfetch failed\b/i,
    /\bnetwork (?:error|is unreachable|request failed)\b/i,
    /\bfailed to fetch\b/i,
    /\bsocket hang up\b/i,
    /\bconnection (?:refused|reset|closed|error|failed|timed out)\b/i,
    /\b(?:cannot|unable to|failed to)\s+(?:connect|resolve|reach)\b/i,
    /网络.*(?:失败|错误|不可用)|无法连接模型|连接模型.*失败|模型服务.*连接失败/,
  ],
  model_unavailable: [
    /\bmodel\b.{0,40}\b(?:not found|does not exist|not available|is unavailable|unsupported|not supported|unknown|invalid)\b/i,
    /\b(?:unknown|unsupported|invalid|no such)\s+model\b/i,
    /\bdoes not exist\b.{0,30}\bmodel\b/i,
    /\bmodel\b.{0,30}\b404\b/i,
    /\b404\b.{0,30}\bmodel\b/i,
    /模型.{0,20}(?:不存在|不可用|不支持|未找到|无效)|未找到.{0,10}模型|不支持.{0,10}模型/,
  ],
  executor_unavailable: [
    /Managed cloud runtime provider is disabled/i,
    /当前没有可用的执行节点/,
    /本机执行节点（Worker）尚未连接/,
    /当前\s*BOT\s*绑定的电脑执行节点不可用/i,
    /当前主对话绑定的执行节点不可见或无权限访问/,
    /托管云节点当前不可用/,
    /\bno (?:available )?execution (?:node|executor)\b/i,
    /\bmanaged cloud runtime (?:is )?(?:disabled|unavailable)\b/i,
    /\b(?:no|zero) (?:online )?(?:workers?|executors?) (?:are )?(?:available|connected)\b/i,
  ],
}

const KNOWN_FRIENDLY_LOOKUP = new Map<string, { category: UserFacingErrorCategory; language: UserFacingErrorLanguage }>()
for (const category of Object.keys(USER_FACING_ERROR_MESSAGES) as UserFacingErrorCategory[]) {
  for (const language of ['zh', 'en'] as const) {
    KNOWN_FRIENDLY_LOOKUP.set(USER_FACING_ERROR_MESSAGES[category][language].trim(), { category, language })
  }
}

const INTERNAL_PATH_OR_DOC_PATTERN = /(?:\/opt\/|\/usr\/local\/|node_modules[\\/]|docs\/(?:providers|models)\.md\b)/i
const STRONG_RAW_ERROR_PREFIX_PATTERN = /^(?:\d{3}\s+\S+|error:|apierror:|typeerror:|referenceerror:|unexpected status\s+\d{3}\b|request failed\b|failed to\s+[a-z]+\b|fetch failed\b|no api key\b|cannot (?:connect|resolve|reach)\b)/i
const STACK_TRACE_PATTERN = /\n\s+at\s+\S+\s*\(|\b(?:TypeError|ReferenceError|SyntaxError|RangeError|UnhandledPromiseRejection)\b/i
const RAW_ERROR_LINE_PATTERN = /^(?:error\b|apierror\b|unexpected status\s+\d{3}\b|request failed\b|failed to\b|fetch failed\b|no api key\b|api key\b|invalid api key\b|incorrect api key\b|missing api key\b|unauthorized\b|forbidden\b|rate limit\b|too many requests\b|insufficient[_\s-]?(?:quota|balance|credits)\b|quota\b|timeout\b|request timed out\b|network (?:error|request)\b|econn(?:refused|reset)\b|enotfound\b|socket hang up\b|connection (?:refused|reset|error|closed)\b|cannot (?:connect|resolve|reach)\b|the model\b.*\b(?:not found|not supported|does not exist|unavailable)\b|model\b.*\b(?:not found|not supported|does not exist|unavailable)\b|(?:4\d\d|5\d\d)\s+\S+)/i
const RAW_TECHNICAL_ERROR_PATTERN = new RegExp(
  `${STACK_TRACE_PATTERN.source}|${INTERNAL_PATH_OR_DOC_PATTERN.source}|\/login\\s+to\\s+log\\s+into\\s+a\\s+provider|see:\\s*\\S*\\.md\\b`,
  'i',
)

const normalizeRaw = (raw: unknown): string => {
  if (typeof raw === 'string') {
    return raw.trim()
  }
  if (raw instanceof Error) {
    return raw.message.trim()
  }
  return ''
}

const detectCategory = (raw: string): UserFacingErrorCategory => {
  if (!raw) {
    return 'unknown'
  }

  for (const category of CATEGORY_ORDER) {
    if (CATEGORY_PATTERNS[category].some((pattern) => pattern.test(raw))) {
      return category
    }
  }

  return 'unknown'
}

const isRawTechnicalError = (raw: string) => {
  return RAW_TECHNICAL_ERROR_PATTERN.test(raw)
}

const isErrorLikeRawText = (raw: string) => {
  return RAW_ERROR_LINE_PATTERN.test(raw) || isRawTechnicalError(raw)
}

const resolveFriendlyMessage = (category: UserFacingErrorCategory, language: UserFacingErrorLanguage) => {
  return USER_FACING_ERROR_MESSAGES[category][language]
}

/**
 * 仅提取可安全写入日志/诊断信息的错误摘要：去掉密钥、绝对路径、文档路径并截断。
 * 这个值不能直接展示给终端用户。
 */
export const redactUserFacingErrorDetail = (raw: unknown, maxLength = 600) => {
  const normalized = normalizeRaw(raw)
  if (!normalized) {
    return ''
  }

  let detail = normalized
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer <redacted>')
    .replace(/\b(?:sk|rk|pk)-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g, '<redacted-key>')
    .replace(/\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|authorization|password)\s*[:=]\s*["']?[^\s"',;]+/gi, '<redacted>')
    .replace(/\b[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/(?:^|[\s(:"'`])\/(?:opt|usr|home|Users|var|tmp|etc|root|private)\/[^\s"'`,)]*/g, (match) => {
      const prefix = match.match(/^[\s(:"'`]/)?.[0] ?? ''
      return `${prefix}<path>`
    })
    .replace(/\b[^\s"'`,)]*\.md\b/g, '<doc>')
    .replace(/\s+/g, ' ')
    .trim()

  if (detail.length > maxLength) {
    detail = `${detail.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`
  }

  return detail
}

export const normalizeUserFacingError = (
  raw: unknown,
  options: NormalizeUserFacingErrorOptions = {},
): NormalizedUserFacingError => {
  const language = options.language ?? 'zh'
  const mode = options.mode ?? 'auto'
  const text = normalizeRaw(raw)
  const detail = redactUserFacingErrorDetail(text)

  if (!text) {
    const message = resolveFriendlyMessage('unknown', language)
    return {
      category: 'unknown',
      message,
      detail,
      known: false,
      rewritten: mode !== 'preserve',
    }
  }

  const knownFriendly = KNOWN_FRIENDLY_LOOKUP.get(text)
  if (knownFriendly) {
    const message = resolveFriendlyMessage(knownFriendly.category, language)
    return {
      category: knownFriendly.category,
      message,
      detail,
      known: true,
      rewritten: message !== text,
    }
  }

  const category = detectCategory(text)
  if (category !== 'unknown') {
    const message = resolveFriendlyMessage(category, language)
    return {
      category,
      message,
      detail,
      known: true,
      rewritten: message !== text,
    }
  }

  if (mode === 'generic') {
    return {
      category: 'unknown',
      message: resolveFriendlyMessage('unknown', language),
      detail,
      known: false,
      rewritten: true,
    }
  }

  if (mode === 'auto' && isRawTechnicalError(text)) {
    return {
      category: 'unknown',
      message: resolveFriendlyMessage('unknown', language),
      detail,
      known: false,
      rewritten: true,
    }
  }

  return {
    category: 'unknown',
    message: text,
    detail,
    known: false,
    rewritten: false,
  }
}

export const getUserFacingErrorMessage = (
  raw: unknown,
  options: NormalizeUserFacingErrorOptions = {},
) => normalizeUserFacingError(raw, options).message

/**
 * 判断一段历史持久化内容是否像“整条消息就是原始错误”（而不是正常包含错误码的助手正文）。
 * 仅对明确错误签名或内部路径/文档路径触发，避免误伤正常回答。
 */
export const looksLikePersistedUserFacingError = (content: string) => {
  const trimmed = content.trim()
  if (!trimmed || trimmed.length > 1200) {
    return false
  }

  if (KNOWN_FRIENDLY_LOOKUP.has(trimmed)) {
    return false
  }

  if (CATEGORY_PATTERNS.executor_unavailable.some((pattern) => pattern.test(trimmed))) {
    return true
  }

  if (isRawTechnicalError(trimmed)) {
    return true
  }

  if (STRONG_RAW_ERROR_PREFIX_PATTERN.test(trimmed)) {
    return true
  }

  if (!RAW_ERROR_LINE_PATTERN.test(trimmed)) {
    return false
  }

  return detectCategory(trimmed) !== 'unknown'
}

/**
 * 面向聊天正文/侧栏预览的保守规范化：只改整条原始错误消息，正常助手正文原样保留。
 */
export const normalizePersistedChatContent = (
  content: string,
  language: UserFacingErrorLanguage = 'zh',
) => {
  const trimmed = content.trim()
  if (!trimmed) {
    return content
  }

  const knownFriendly = KNOWN_FRIENDLY_LOOKUP.get(trimmed)
  if (knownFriendly) {
    return resolveFriendlyMessage(knownFriendly.category, language)
  }

  if (!looksLikePersistedUserFacingError(trimmed)) {
    return content
  }

  return getUserFacingErrorMessage(trimmed, { language, mode: 'generic' })
}
