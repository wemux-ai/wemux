// [INPUT]: Bot chat history messages, optional previously persisted compaction state, and thresholds.
// [OUTPUT]: Bounded structured summary + recent-turn handoff context; deterministic, injectable, safely degradable.
// [POS]: Long-conversation context compaction boundary; sits in front of prompt assembly, never mutates persisted messages.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createHash } from 'node:crypto'
import type {
  ChatMessage,
  ContextCompactionToolState,
  ConversationContextCompaction,
  ConversationHandoffSnapshot,
} from '@shared/types'
import { buildConversationHandoffSnapshot } from './conversation-handoff'

export const CONTEXT_COMPACTION_DEFAULTS = {
  /** Estimated-token threshold above which older turns are folded into a structured summary. */
  triggerTokens: 4000,
  /** Recent messages kept verbatim in the prompt handoff window (aligned with handoff recent limit). */
  recentMessages: 6,
  /** Hard cap for the generated summary text. */
  maxSummaryChars: 3600,
  /** Per-line cap inside summary sections. */
  lineChars: 180,
  maxGoalLines: 6,
  maxDecisionLines: 8,
  maxOpenItemLines: 6,
  maxToolStates: 12,
}

export type ResolvedCompactionOptions = typeof CONTEXT_COMPACTION_DEFAULTS

export type ContextCompactionOptions = Partial<ResolvedCompactionOptions> & {
  now?: () => string
  /** Injectable summarizer (tests / future model-backed summarizer). Throwing triggers safe fallback. */
  summarize?: (input: {
    earlierMessages: ChatMessage[]
    recentMessages: ChatMessage[]
    toolStates: ContextCompactionToolState[]
    options: ResolvedCompactionOptions
  }) => string | Promise<string>
}

export type ResolvedConversationPromptContext = {
  handoffSnapshot?: ConversationHandoffSnapshot
  /** Only present when a fresh, valid compaction is active; stale/failed results are never returned. */
  compaction?: ConversationContextCompaction
  degraded: boolean
  skipped?: boolean
  reason?: string
}

const resolveOptions = (options?: ContextCompactionOptions): ResolvedCompactionOptions => ({
  triggerTokens: options?.triggerTokens ?? CONTEXT_COMPACTION_DEFAULTS.triggerTokens,
  recentMessages: options?.recentMessages ?? CONTEXT_COMPACTION_DEFAULTS.recentMessages,
  maxSummaryChars: options?.maxSummaryChars ?? CONTEXT_COMPACTION_DEFAULTS.maxSummaryChars,
  lineChars: options?.lineChars ?? CONTEXT_COMPACTION_DEFAULTS.lineChars,
  maxGoalLines: options?.maxGoalLines ?? CONTEXT_COMPACTION_DEFAULTS.maxGoalLines,
  maxDecisionLines: options?.maxDecisionLines ?? CONTEXT_COMPACTION_DEFAULTS.maxDecisionLines,
  maxOpenItemLines: options?.maxOpenItemLines ?? CONTEXT_COMPACTION_DEFAULTS.maxOpenItemLines,
  maxToolStates: options?.maxToolStates ?? CONTEXT_COMPACTION_DEFAULTS.maxToolStates,
})

const normalizeInlineText = (content: string) => content.replace(/\s+/g, ' ').trim()

const clipText = (content: string, limit: number) => {
  const normalized = normalizeInlineText(content)
  if (normalized.length <= limit) {
    return normalized
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

/**
 * Conservative mixed CJK/Latin token estimate. Deterministic and dependency-free so it can
 * run on every turn without calling a tokenizer or external service.
 */
export const estimateContextTokens = (messages: Array<Pick<ChatMessage, 'content' | 'toolCalls'>>) => {
  let chars = 0
  for (const message of messages) {
    chars += message.content?.length ?? 0
    for (const toolCall of message.toolCalls ?? []) {
      chars += (toolCall.name?.length ?? 0) + (toolCall.args?.length ?? 0) + (toolCall.result?.length ?? 0)
    }
  }
  return Math.ceil(chars / 3)
}

export const computeConversationHistoryFingerprint = (messages: Array<Pick<ChatMessage, 'id' | 'role' | 'content' | 'createdAt' | 'finishReason' | 'toolCalls'>>) => {
  const hash = createHash('sha256')
  for (const message of messages) {
    hash.update(message.id || '')
    hash.update('\u0000')
    hash.update(message.role || '')
    hash.update('\u0000')
    hash.update(message.content || '')
    hash.update('\u0000')
    hash.update(message.createdAt || '')
    hash.update('\u0000')
    hash.update(message.finishReason ?? '')
    hash.update('\u0000')
    for (const toolCall of message.toolCalls ?? []) {
      hash.update(toolCall.id || '')
      hash.update('\u0001')
      hash.update(toolCall.name || '')
      hash.update('\u0001')
      hash.update(toolCall.args || '')
      hash.update('\u0001')
      hash.update(toolCall.result || '')
      hash.update('\u0001')
      hash.update(toolCall.finishedAt || '')
      hash.update('\u0002')
    }
    hash.update('\n')
  }
  return hash.digest('hex').slice(0, 24)
}

const extractMessageLines = (content: string, lineChars: number) => {
  const lines: string[] = []
  for (const rawLine of content.split(/\r?\n+/)) {
    const cleaned = rawLine
      .replace(/^\s*(?:[-*•]|\d+[.)、])\s+/, '')
      .replace(/\*\*/g, '')
      .trim()
    if (!cleaned) {
      continue
    }
    const sentences = cleaned.split(/(?<=[。！？!?；;])/)
    for (const sentence of sentences) {
      const clipped = clipText(sentence, lineChars)
      if (clipped) {
        lines.push(clipped)
      }
    }
  }
  return lines
}

const pushUniqueLine = (target: string[], seen: Set<string>, value: string, limit: number) => {
  if (target.length >= limit) {
    return
  }
  const key = value.toLowerCase().replace(/\s+/g, ' ')
  if (!key || seen.has(key)) {
    return
  }
  seen.add(key)
  target.push(value)
}

const DECISION_CUE = /(?:结论|决定|已确认|确认了|已修复|已合入|已完成|已实现|已添加|已通过|根因|原因是|问题在|采用|保留|位于|PR\s*#?\d+|提交|SHA|commit|merged|fixed|resolved)/i
const OPEN_ITEM_CUE = /(?:TODO|待办|待确认|待处理|待补|待验证|下一步|尚未|未完成|未覆盖|未测|未验证|阻塞|需要|后续|follow[-\s]?up|pending|remaining|blocked|open item)/i

const collectToolStates = (messages: ChatMessage[], maxToolStates: number): ContextCompactionToolState[] => {
  const byId = new Map<string, ContextCompactionToolState>()
  const order: string[] = []
  for (const message of messages) {
    for (const toolCall of message.toolCalls ?? []) {
      if (!toolCall?.name?.trim()) {
        continue
      }
      const status: ContextCompactionToolState['status'] = toolCall.finishedAt
        ? 'completed'
        : message.finishReason === 'aborted' || message.finishReason === 'error'
          ? 'error'
          : 'pending'
      const argsSummary = clipText(toolCall.args || '', 96)
      const summary = clipText(argsSummary ? `${toolCall.name.trim()}(${argsSummary})` : toolCall.name.trim(), 132)
      const key = toolCall.id?.trim() || `${toolCall.name}:${toolCall.startedAt ?? ''}`
      if (!byId.has(key)) {
        order.push(key)
      }
      byId.set(key, { name: toolCall.name.trim(), status, summary })
    }
  }

  const ordered = order
    .map((key) => byId.get(key))
    .filter((item): item is ContextCompactionToolState => Boolean(item))
  // Keep unresolved/error tools first, then the most recent completed tools, bounded by maxToolStates.
  const active = ordered.filter((item) => item.status !== 'completed')
  const completed = ordered.filter((item) => item.status === 'completed')
  const selected = new Set<ContextCompactionToolState>()
  for (const item of [...active, ...completed].slice(-maxToolStates)) {
    selected.add(item)
  }
  return ordered.filter((item) => selected.has(item))
}

const fallbackEarlierSnippets = (earlierMessages: ChatMessage[], lineChars: number, maxLines: number) => {
  const lines: string[] = []
  const seen = new Set<string>()
  for (const message of earlierMessages.slice(-maxLines)) {
    const snippet = clipText(message.content, lineChars)
    if (snippet) {
      pushUniqueLine(lines, seen, `${message.role === 'user' ? '用户' : '助手'}：${snippet}`, maxLines)
    }
  }
  return lines
}

/**
 * Deterministic extractive summarizer: no LLM dependency and no raw old-message dump.
 * Keeps goals, confirmed facts/decisions, open items, and tool states within a hard char budget.
 */
export const buildDeterministicCompactionSummary = (params: {
  earlierMessages: ChatMessage[]
  toolStates: ContextCompactionToolState[]
  options: ReturnType<typeof resolveOptions>
}) => {
  const { earlierMessages, toolStates, options } = params
  const goals: string[] = []
  const goalSeen = new Set<string>()
  const userMessages = earlierMessages.filter((message) => message.role === 'user')
  const pickedUserMessages = userMessages.length <= options.maxGoalLines
    ? userMessages
    : [userMessages[0]!, ...userMessages.slice(-(options.maxGoalLines - 1))]
  for (const message of pickedUserMessages) {
    const lines = extractMessageLines(message.content, options.lineChars)
    const first = lines[0]
    if (first) {
      pushUniqueLine(goals, goalSeen, first, options.maxGoalLines)
    }
  }

  const decisions: string[] = []
  const decisionSeen = new Set<string>()
  const decisionCandidates: string[] = []
  for (const message of earlierMessages.filter((item) => item.role === 'assistant')) {
    for (const line of extractMessageLines(message.content, options.lineChars)) {
      if (DECISION_CUE.test(line)) {
        decisionCandidates.push(line)
      }
    }
  }
  // Prefer the most recent confirmed statements while keeping chronological order in the output.
  for (const line of decisionCandidates.slice(-options.maxDecisionLines * 2)) {
    pushUniqueLine(decisions, decisionSeen, line, options.maxDecisionLines)
  }
  if (decisions.length === 0) {
    const latestAssistant = earlierMessages.filter((item) => item.role === 'assistant').slice(-2)
    for (const message of latestAssistant) {
      for (const line of extractMessageLines(message.content, options.lineChars).slice(0, 2)) {
        pushUniqueLine(decisions, decisionSeen, line, options.maxDecisionLines)
      }
    }
  }

  const openItems: string[] = []
  const openSeen = new Set<string>()
  for (const message of earlierMessages) {
    for (const line of extractMessageLines(message.content, options.lineChars)) {
      if (OPEN_ITEM_CUE.test(line)) {
        pushUniqueLine(openItems, openSeen, line, options.maxOpenItemLines)
      }
    }
  }

  const primarySections: string[] = []
  if (goals.length > 0) {
    primarySections.push('【会话目标与关键请求】', ...goals.map((line, index) => `${index + 1}. ${line}`))
  }
  if (decisions.length > 0) {
    primarySections.push('【已确认信息与结论】', ...decisions.map((line) => `- ${line}`))
  }
  if (openItems.length > 0) {
    primarySections.push('【待办与未决问题】', ...openItems.map((line) => `- ${line}`))
  }
  if (primarySections.length === 0) {
    const fallback = fallbackEarlierSnippets(earlierMessages, options.lineChars, 4)
    if (fallback.length > 0) {
      primarySections.push('【较早对话要点】', ...fallback.map((line) => `- ${line}`))
    }
  }
  if (primarySections.length === 0 && toolStates.length === 0) {
    throw new Error('empty_compaction_summary')
  }

  const toolSection = toolStates.length > 0
    ? [
        '【工具状态】',
        ...toolStates.map((item) => `- ${item.name} [${item.status}]${item.summary && item.summary !== item.name ? ` ${item.summary}` : ''}`),
      ].join('\n')
    : ''
  const footer = `（已压缩 ${earlierMessages.length} 条较早消息，保留最近 ${Math.max(0, options.recentMessages)} 条原文。）`

  // Reserve budget for tool state first so tight budgets never drop unresolved/error tool calls.
  let primaryText = primarySections.join('\n')
  const toolAndFooterLength = footer.length + (toolSection ? toolSection.length + 1 : 0)
  const separatorLength = toolSection ? 2 : 1
  const primaryBudget = Math.max(0, options.maxSummaryChars - toolAndFooterLength - separatorLength)
  if (primaryText.length > primaryBudget) {
    primaryText = primaryBudget > 1
      ? `${primaryText.slice(0, primaryBudget - 1).trimEnd()}…`
      : ''
  }
  const joined = [primaryText, toolSection, footer].filter(Boolean).join('\n')
  return joined.length > options.maxSummaryChars
    ? `${joined.slice(0, Math.max(0, options.maxSummaryChars - 1)).trimEnd()}…`
    : joined
}

const truncateSummaryHard = (text: string, limit: number) => {
  const normalized = text.trim()
  if (normalized.length <= limit) {
    return normalized
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

export const resolveConversationPromptContext = async (params: {
  messages: ChatMessage[]
  previousCompaction?: ConversationContextCompaction
  options?: ContextCompactionOptions
}): Promise<ResolvedConversationPromptContext> => {
  const messages = params.messages ?? []
  const options = resolveOptions(params.options)
  const summarize = params.options?.summarize
  const now = params.options?.now
  const handoffSnapshot = buildConversationHandoffSnapshot(messages.map((message) => ({
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
  })))
  const estimatedTokensBefore = estimateContextTokens(messages)

  if (messages.length <= options.recentMessages || estimatedTokensBefore <= options.triggerTokens) {
    return {
      handoffSnapshot,
      compaction: undefined,
      degraded: false,
      skipped: true,
    }
  }

  const fingerprint = computeConversationHistoryFingerprint(messages)
  const previous = params.previousCompaction
  if (
    previous
    && previous.version === 1
    && previous.status === 'compacted'
    && previous.fingerprint === fingerprint
    && previous.summaryText.trim()
    && previous.sourceMessageCount === messages.length
  ) {
    return {
      handoffSnapshot,
      compaction: previous,
      degraded: false,
    }
  }

  const recentCount = Math.max(1, Math.floor(options.recentMessages))
  const earlierMessages = messages.slice(0, Math.max(0, messages.length - recentCount))
  const recentMessages = messages.slice(-recentCount)
  const toolStates = collectToolStates(messages, options.maxToolStates)

  try {
    if (earlierMessages.length === 0) {
      throw new Error('no_earlier_messages')
    }
    const summaryText = truncateSummaryHard(
      String(await (summarize
        ? summarize({ earlierMessages, recentMessages, toolStates, options })
        : buildDeterministicCompactionSummary({ earlierMessages, toolStates, options })) ?? ''),
      options.maxSummaryChars,
    )
    if (!summaryText) {
      throw new Error('empty_compaction_summary')
    }

    const estimatedTokensAfter = estimateContextTokens([
      { content: summaryText, toolCalls: [] },
      ...recentMessages,
    ])
    if (estimatedTokensAfter >= estimatedTokensBefore) {
      return {
        handoffSnapshot,
        compaction: undefined,
        degraded: true,
        reason: 'not_compressed',
      }
    }

    const compaction: ConversationContextCompaction = {
      version: 1,
      status: 'compacted',
      fingerprint,
      compactedAt: now?.() ?? new Date().toISOString(),
      sourceMessageCount: messages.length,
      compactedMessageCount: earlierMessages.length,
      keptRecentCount: recentMessages.length,
      estimatedTokensBefore,
      estimatedTokensAfter,
      summaryText,
      ...(toolStates.length > 0 ? { toolStates } : {}),
    }

    return {
      handoffSnapshot,
      compaction,
      degraded: false,
    }
  } catch (error) {
    const reason = error instanceof Error && error.message ? error.message : 'compaction_failed'
    // Never log conversation content; only the failure reason code/message.
    console.warn('[context-compaction] degraded to handoff fallback', JSON.stringify({
      reason: reason.slice(0, 120),
      messageCount: messages.length,
    }))
    return {
      handoffSnapshot,
      compaction: undefined,
      degraded: true,
      reason: reason.slice(0, 120),
    }
  }
}
