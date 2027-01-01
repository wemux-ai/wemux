import assert from 'node:assert/strict'
import test from 'node:test'
import type { ChatMessage } from '@shared/types'
import { buildConversationHandoffPromptSection } from './conversation-handoff'
import {
  buildDeterministicCompactionSummary,
  computeConversationHistoryFingerprint,
  CONTEXT_COMPACTION_DEFAULTS,
  estimateContextTokens,
  resolveConversationPromptContext,
} from './conversation-context-compaction'

const filler = '历史背景记录：这是一段用于触发上下文压缩阈值的中性背景材料，不包含关键决策。'.repeat(44)
const OLD_MARKER = 'OLD_MARKER_SHOULD_NOT_APPEAR_IN_COMPACTED_PROMPT'

const message = (overrides: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'content'>): ChatMessage => ({
  createdAt: '2027-01-01T00:00:00.000Z',
  ...overrides,
})

const buildLongHistory = () => {
  const history: ChatMessage[] = [
    message({ id: 'm1', role: 'user', content: '目标：为 wemux Bot 增加长对话自动压缩与中断诊断。' }),
    message({
      id: 'm2',
      role: 'assistant',
      content: `结论：已确认主聊天每轮只拼接最近 6 条消息与 4 行旧摘要，缺少工具状态。${filler}`,
    }),
    message({
      id: 'm3',
      role: 'assistant',
      content: `分析旧的实现细节。${OLD_MARKER}。${filler}`,
      toolCalls: [
        { id: 'tool-1', name: 'read_file', args: '{"path":"apps/server/src/routes/project-main-chat.ts"}', result: 'ok', startedAt: '2027-01-01T00:00:01.000Z', finishedAt: '2027-01-01T00:00:02.000Z' },
        { id: 'tool-2', name: 'run_tests', args: '{"command":"pnpm test"}', startedAt: '2027-01-01T00:00:03.000Z', finishedAt: '2027-01-01T00:00:04.000Z' },
      ],
    }),
    message({ id: 'm4', role: 'user', content: `补充背景材料一。${filler}` }),
    message({ id: 'm5', role: 'assistant', content: `补充背景材料二。${filler}` }),
    message({ id: 'm6', role: 'user', content: `补充背景材料三。${filler}` }),
    message({ id: 'm7', role: 'assistant', content: `补充背景材料四。${filler}` }),
    message({ id: 'm8', role: 'user', content: `补充背景材料五。${filler}` }),
    message({ id: 'm9', role: 'assistant', content: `补充背景材料六。${filler}` }),
    message({ id: 'm10', role: 'user', content: `补充背景材料七。${filler}` }),
    message({ id: 'm11', role: 'assistant', content: `补充背景材料八。${filler}` }),
    message({
      id: 'm12',
      role: 'assistant',
      content: '下一步需要验证压缩失败时主对话仍能继续，并检查未完成工具状态。',
      finishReason: 'aborted',
      toolCalls: [
        { id: 'tool-3', name: 'apply_patch', args: '{"path":"apps/server/src/routes/project-main-chat.ts"}', startedAt: '2027-01-01T00:00:05.000Z' },
        { id: 'tool-1', name: 'read_file', args: '{"path":"apps/server/src/routes/project-main-chat.ts"}', result: 'ok', startedAt: '2027-01-01T00:00:01.000Z', finishedAt: '2027-01-01T00:00:02.000Z' },
      ],
    }),
    message({ id: 'r1', role: 'user', content: '最近第一轮：请继续实现压缩与诊断。' }),
    message({ id: 'r2', role: 'assistant', content: '最近第二轮：已经补充压缩服务。' }),
    message({ id: 'r3', role: 'user', content: '最近第三轮：还需要补测试。' }),
    message({ id: 'r4', role: 'assistant', content: '最近第四轮：测试已补充。' }),
    message({ id: 'r5', role: 'user', content: '最近第五轮：请检查类型。' }),
    message({
      id: 'r6',
      role: 'assistant',
      content: '最近第六轮：类型检查通过。',
      toolCalls: [
        { id: 'tool-4', name: 'browser_open', args: '{"url":"https://example.com"}', startedAt: '2027-01-01T00:00:09.000Z' },
      ],
    }),
  ]
  return history
}

test('resolveConversationPromptContext skips compaction below the token threshold', async () => {
  const messages = buildLongHistory().slice(-4)
  const result = await resolveConversationPromptContext({ messages })

  assert.equal(result.skipped, true)
  assert.equal(result.degraded, false)
  assert.equal(result.compaction, undefined)
  assert.ok(result.handoffSnapshot)
  assert.equal(result.handoffSnapshot?.recentMessages.length, 4)
})

test('resolveConversationPromptContext compacts older turns and keeps recent turns plus tool state', async () => {
  const history = buildLongHistory()
  assert.ok(estimateContextTokens(history) > CONTEXT_COMPACTION_DEFAULTS.triggerTokens)

  const result = await resolveConversationPromptContext({
    messages: history,
    options: { now: () => '2027-01-01T01:00:00.000Z' },
  })

  assert.equal(result.degraded, false)
  assert.ok(result.compaction)
  const compaction = result.compaction!
  assert.equal(compaction.version, 1)
  assert.equal(compaction.status, 'compacted')
  assert.equal(compaction.sourceMessageCount, history.length)
  assert.equal(compaction.compactedMessageCount, history.length - CONTEXT_COMPACTION_DEFAULTS.recentMessages)
  assert.equal(compaction.keptRecentCount, CONTEXT_COMPACTION_DEFAULTS.recentMessages)
  assert.equal(compaction.compactedAt, '2027-01-01T01:00:00.000Z')
  assert.ok(compaction.estimatedTokensAfter < compaction.estimatedTokensBefore)
  assert.ok(compaction.summaryText.length <= CONTEXT_COMPACTION_DEFAULTS.maxSummaryChars)

  // Key context survives.
  assert.match(compaction.summaryText, /会话目标与关键请求/)
  assert.match(compaction.summaryText, /长对话自动压缩与中断诊断/)
  assert.match(compaction.summaryText, /已确认信息与结论/)
  assert.match(compaction.summaryText, /缺少工具状态/)
  assert.match(compaction.summaryText, /待办与未决问题/)
  assert.match(compaction.summaryText, /下一步需要验证压缩失败/)
  assert.match(compaction.summaryText, /工具状态/)
  assert.match(compaction.summaryText, /read_file \[completed\]/)
  assert.match(compaction.summaryText, /apply_patch \[error\]/)
  assert.match(compaction.summaryText, /browser_open \[pending\]/)
  // Old middle raw messages are replaced by the summary, not duplicated into the prompt.
  assert.doesNotMatch(compaction.summaryText, new RegExp(OLD_MARKER))

  assert.ok(compaction.toolStates)
  assert.equal(compaction.toolStates?.some((item) => item.name === 'read_file' && item.status === 'completed'), true)
  assert.equal(compaction.toolStates?.some((item) => item.name === 'apply_patch' && item.status === 'error'), true)
  assert.equal(compaction.toolStates?.some((item) => item.name === 'browser_open' && item.status === 'pending'), true)

  const promptSection = buildConversationHandoffPromptSection(result.handoffSnapshot, compaction)
  assert.match(promptSection, /较早对话压缩摘要/)
  assert.match(promptSection, /最近对话/)
  assert.match(promptSection, /最近第六轮：类型检查通过/)
  assert.match(promptSection, /read_file \[completed\]/)
  assert.doesNotMatch(promptSection, new RegExp(OLD_MARKER))
  assert.doesNotMatch(promptSection, /历史背景记录/)
})

test('resolveConversationPromptContext keeps recent messages verbatim in handoff snapshot', async () => {
  const history = buildLongHistory()
  const result = await resolveConversationPromptContext({ messages: history })

  assert.ok(result.handoffSnapshot)
  const recentIds = result.handoffSnapshot!.recentMessages.map((item) => item.content)
  assert.equal(recentIds.length, CONTEXT_COMPACTION_DEFAULTS.recentMessages)
  assert.match(recentIds.at(-1) ?? '', /最近第六轮：类型检查通过/)
  assert.match(recentIds[0] ?? '', /最近第一轮/)
})

test('resolveConversationPromptContext reuses persisted compaction while history fingerprint is unchanged', async () => {
  const history = buildLongHistory()
  const first = await resolveConversationPromptContext({
    messages: history,
    options: { now: () => '2027-01-01T01:00:00.000Z' },
  })
  assert.ok(first.compaction)

  let summarizeCalls = 0
  const second = await resolveConversationPromptContext({
    messages: history,
    previousCompaction: first.compaction,
    options: {
      now: () => '2027-01-01T02:00:00.000Z',
      summarize: () => {
        summarizeCalls += 1
        throw new Error('should_not_summarize_same_fingerprint')
      },
    },
  })

  assert.equal(summarizeCalls, 0)
  assert.equal(second.degraded, false)
  assert.equal(second.compaction?.compactedAt, '2027-01-01T01:00:00.000Z')
  assert.equal(second.compaction?.fingerprint, first.compaction?.fingerprint)
})

test('resolveConversationPromptContext recomputes after history changes', async () => {
  const history = buildLongHistory()
  const first = await resolveConversationPromptContext({
    messages: history,
    options: { now: () => '2027-01-01T01:00:00.000Z' },
  })
  assert.ok(first.compaction)

  let summarizeCalls = 0
  const nextHistory = [
    ...history,
    message({ id: 'r7', role: 'user', content: '新的一轮：继续追加。' }),
    message({ id: 'r8', role: 'assistant', content: '新回复：已继续处理。' }),
  ]
  const second = await resolveConversationPromptContext({
    messages: nextHistory,
    previousCompaction: first.compaction,
    options: {
      now: () => '2027-01-01T02:00:00.000Z',
      summarize: ({ earlierMessages }) => {
        summarizeCalls += 1
        return `更新后的摘要：覆盖 ${earlierMessages.length} 条较早消息。`
      },
    },
  })

  assert.equal(summarizeCalls, 1)
  assert.notEqual(second.compaction?.fingerprint, first.compaction?.fingerprint)
  assert.equal(second.compaction?.compactedAt, '2027-01-01T02:00:00.000Z')
  assert.match(second.compaction?.summaryText ?? '', /更新后的摘要/)
})

test('resolveConversationPromptContext degrades safely to handoff snapshot when summarization throws', async () => {
  const history = buildLongHistory()
  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
  try {
    const result = await resolveConversationPromptContext({
      messages: history,
      options: {
        summarize: () => {
          throw new Error('summarizer_unavailable')
        },
      },
    })

    assert.equal(result.degraded, true)
    assert.equal(result.compaction, undefined)
    assert.equal(result.reason, 'summarizer_unavailable')
    assert.ok(result.handoffSnapshot)
    const promptSection = buildConversationHandoffPromptSection(result.handoffSnapshot, result.compaction)
    assert.match(promptSection, /最近对话/)
    assert.match(promptSection, /最近第六轮：类型检查通过/)
    assert.equal(warnings.length, 1)
  } finally {
    console.warn = originalWarn
  }
})

test('resolveConversationPromptContext degrades safely when summarizer returns empty output', async () => {
  const history = buildLongHistory()
  const result = await resolveConversationPromptContext({
    messages: history,
    options: { summarize: () => '   ' },
  })

  assert.equal(result.degraded, true)
  assert.equal(result.compaction, undefined)
  assert.equal(result.reason, 'empty_compaction_summary')
  assert.ok(result.handoffSnapshot)
})

test('resolveConversationPromptContext rejects summaries that do not reduce estimated tokens', async () => {
  const history = buildLongHistory()
  const result = await resolveConversationPromptContext({
    messages: history,
    options: {
      summarize: () => '未压缩的冗长输出'.repeat(3000),
      maxSummaryChars: 100_000,
    },
  })

  assert.equal(result.degraded, true)
  assert.equal(result.compaction, undefined)
  assert.equal(result.reason, 'not_compressed')
})

test('buildDeterministicCompactionSummary stays within the configured character budget', () => {
  const history = buildLongHistory()
  const earlier = history.slice(0, -CONTEXT_COMPACTION_DEFAULTS.recentMessages)
  const options = { ...CONTEXT_COMPACTION_DEFAULTS, maxSummaryChars: 420 }
  const summary = buildDeterministicCompactionSummary({
    earlierMessages: earlier,
    toolStates: [],
    options,
  })

  assert.ok(summary.length <= options.maxSummaryChars)
  assert.match(summary, /已压缩/)

  const withTools = buildDeterministicCompactionSummary({
    earlierMessages: earlier,
    toolStates: [{ name: 'apply_patch', status: 'error', summary: 'apply_patch({})' }],
    options: { ...options, maxSummaryChars: 260 },
  })
  assert.ok(withTools.length <= 260)
  assert.match(withTools, /apply_patch \[error\]/)
  assert.match(withTools, /已压缩/)
})

test('computeConversationHistoryFingerprint changes with role content finishReason and tool state', () => {
  const base = buildLongHistory()
  const fingerprint = computeConversationHistoryFingerprint(base)

  assert.notEqual(
    computeConversationHistoryFingerprint(base.map((item, index) => index === 3 ? { ...item, content: `${item.content}x` } : item)),
    fingerprint,
  )
  assert.notEqual(
    computeConversationHistoryFingerprint(base.map((item, index) => index === 2 ? { ...item, finishReason: 'aborted' } : item)),
    fingerprint,
  )
  assert.notEqual(
    computeConversationHistoryFingerprint(base.map((item, index) => index === 2
      ? { ...item, toolCalls: item.toolCalls?.map((tool, toolIndex) => toolIndex === 0 ? { ...tool, result: 'changed' } : tool) }
      : item)),
    fingerprint,
  )
})
