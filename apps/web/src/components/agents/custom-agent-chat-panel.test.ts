import assert from 'node:assert/strict'
import test from 'node:test'
import type { ChatMessage, ExecutionModelOption } from '@shared/types'
import { USER_FACING_ERROR_MESSAGES } from '@shared/user-facing-error'
import type { ChatBubbleMessage } from '../../routes/-chat-route/chat-route-types'
import { appendPendingChatBubbleMessages } from './custom-agent-chat-panel'
import {
  findPrecedingUserPromptForAssistantMessage,
  formatChatFailureMessage,
  groupExecutionModelOptions,
  resolveActiveChatModelDisplay,
} from './custom-agent-chat-helpers'

const bubble = (id: string, role: 'user' | 'assistant', timelineOrder: number): ChatBubbleMessage => ({
  id,
  role,
  content: '已有消息',
  createdAt: '2026-07-21T00:00:00.000Z',
  timelineOrder,
})

const optimisticUser = (clientMessageId: string): ChatMessage => ({
  id: `pending:${clientMessageId}`,
  role: 'user',
  content: '帮我看看',
  createdAt: '2026-07-21T00:01:00.000Z',
})

test('pending adapter passes through when there is no optimistic message', () => {
  const base = [bubble('m1', 'user', 1), bubble('m2', 'assistant', 2)]
  assert.equal(appendPendingChatBubbleMessages(base, [], true), base)
})

test('pending adapter appends optimistic user bubbles with clientMessageId-derived ids', () => {
  const merged = appendPendingChatBubbleMessages(
    [bubble('m1', 'assistant', 1)],
    [optimisticUser('client-1')],
    false,
  )

  assert.equal(merged.length, 2)
  assert.equal(merged[1]?.id, 'pending:client-1')
  assert.equal(merged[1]?.role, 'user')
  assert.equal(merged[1]?.content, '帮我看看')
  assert.equal(merged[1]?.timelineOrder, 2)
  assert.equal(merged[1]?.streaming, false)
})

test('pending adapter appends a streaming assistant working bubble when streaming', () => {
  const merged = appendPendingChatBubbleMessages(
    [bubble('m1', 'user', 1)],
    [optimisticUser('client-2')],
    true,
  )

  assert.equal(merged.length, 3)
  assert.equal(merged[1]?.id, 'pending:client-2')
  assert.equal(merged[1]?.role, 'user')
  assert.equal(merged[2]?.id, 'pending:client-2:assistant')
  assert.equal(merged[2]?.role, 'assistant')
  assert.equal(merged[2]?.content, '')
  assert.equal(merged[2]?.streaming, true)
  assert.equal(merged[2]?.timelineOrder, 3)
})

const model = (
  id: string,
  providerId: string,
  extra: Partial<ExecutionModelOption> = {},
): ExecutionModelOption => ({
  id,
  providerId,
  modelId: id.includes('/') ? id.slice(id.indexOf('/') + 1) : id,
  label: '',
  ...extra,
})

test('groupExecutionModelOptions preserves first-seen provider order and falls back to other', () => {
  const openaiA = model('openai/gpt-4o', ' openai ')
  const anthropic = model('anthropic/claude', 'anthropic')
  const openaiB = model('openai/gpt-4.1', 'openai')
  const missing = model('custom/x', '   ')

  const groups = groupExecutionModelOptions([openaiA, anthropic, openaiB, missing])

  assert.deepEqual(groups.map((group) => group.providerId), ['openai', 'anthropic', 'other'])
  assert.deepEqual(groups[0]?.models, [openaiA, openaiB])
  assert.deepEqual(groups[1]?.models, [anthropic])
  assert.deepEqual(groups[2]?.models, [missing])
})

test('resolveActiveChatModelDisplay prioritizes session override then agent preference then default', () => {
  const models = [
    model('openai/gpt-4o', 'openai', { label: 'GPT-4o 标签', modelId: 'gpt-4o' }),
    model('anthropic/claude', 'anthropic', { label: '', modelId: 'claude-sonnet' }),
  ]

  assert.deepEqual(
    resolveActiveChatModelDisplay({
      sessionExecutionModel: ' openai/gpt-4o ',
      agentPreferredModel: 'anthropic/claude',
      defaultModel: 'fallback',
      models,
      language: 'zh',
    }),
    { activeModelId: 'openai/gpt-4o', isSessionOverride: true, label: 'GPT-4o 标签' },
  )

  assert.deepEqual(
    resolveActiveChatModelDisplay({
      sessionExecutionModel: '   ',
      agentPreferredModel: 'anthropic/claude',
      defaultModel: 'fallback',
      models,
      language: 'en',
    }),
    { activeModelId: 'anthropic/claude', isSessionOverride: false, label: 'claude-sonnet' },
  )

  assert.deepEqual(
    resolveActiveChatModelDisplay({
      sessionExecutionModel: null,
      agentPreferredModel: null,
      defaultModel: 'openai/gpt-4o',
      models,
      language: 'en',
    }),
    { activeModelId: 'openai/gpt-4o', isSessionOverride: false, label: 'GPT-4o 标签' },
  )
})

test('resolveActiveChatModelDisplay matches bare model suffix and falls back to raw id or localized default', () => {
  const models = [
    model('openai/gpt-4o', 'openai', { label: 'GPT-4o', modelId: 'gpt-4o' }),
    model('plain-model', 'other', { modelId: 'plain-model' }),
  ]

  assert.equal(
    resolveActiveChatModelDisplay({
      sessionExecutionModel: 'gpt-4o',
      models,
      language: 'zh',
    }).label,
    'GPT-4o',
  )

  assert.deepEqual(
    resolveActiveChatModelDisplay({
      sessionExecutionModel: 'unknown/model',
      models,
      language: 'zh',
    }),
    { activeModelId: 'unknown/model', isSessionOverride: true, label: 'unknown/model' },
  )

  assert.equal(
    resolveActiveChatModelDisplay({ models, language: 'zh' }).label,
    '默认模型',
  )
  assert.deepEqual(
    resolveActiveChatModelDisplay({ models: [], language: 'en' }),
    { activeModelId: '', isSessionOverride: false, label: 'Default model' },
  )
})

test('findPrecedingUserPromptForAssistantMessage finds nearest non-empty user prompt', () => {
  const attachment = {
    id: 'att-1',
    url: 'https://example.com/a.png',
    filename: 'a.png',
  }
  const messages = [
    { id: 'u0', role: 'user' as const, content: '第一条', attachments: undefined, replyToMessageId: undefined },
    { id: 'a0', role: 'assistant' as const, content: '回复', attachments: undefined, replyToMessageId: undefined },
    { id: 'u-empty', role: 'user' as const, content: '   ', attachments: [], replyToMessageId: undefined },
    { id: 'u-attach', role: 'user' as const, content: '  ', attachments: [attachment], replyToMessageId: 'a0' },
    { id: 'a1', role: 'assistant' as const, content: '回复 1', attachments: undefined, replyToMessageId: undefined },
  ]

  assert.deepEqual(findPrecedingUserPromptForAssistantMessage(messages, 'a1'), {
    content: '  ',
    attachments: [attachment],
    replyToMessageId: 'a0',
  })
  assert.deepEqual(findPrecedingUserPromptForAssistantMessage(messages, 'a0'), {
    content: '第一条',
    attachments: undefined,
    replyToMessageId: undefined,
  })
})

test('findPrecedingUserPromptForAssistantMessage returns null for missing assistant or no eligible prompt', () => {
  const messages = [
    { id: 'u-empty', role: 'user' as const, content: '   ', attachments: [], replyToMessageId: undefined },
    { id: 'a1', role: 'assistant' as const, content: '回复', attachments: undefined, replyToMessageId: undefined },
  ]

  assert.equal(findPrecedingUserPromptForAssistantMessage(messages, 'a1'), null)
  assert.equal(findPrecedingUserPromptForAssistantMessage(messages, 'missing'), null)
})

test('formatChatFailureMessage normalizes errors for zh and en', () => {
  assert.equal(
    formatChatFailureMessage(new Error('401 Unauthorized'), 'zh'),
    USER_FACING_ERROR_MESSAGES.invalid_api_key.zh,
  )
  assert.equal(
    formatChatFailureMessage('401 Unauthorized', 'en'),
    USER_FACING_ERROR_MESSAGES.invalid_api_key.en,
  )
  assert.equal(
    formatChatFailureMessage(null, 'zh'),
    USER_FACING_ERROR_MESSAGES.unknown.zh,
  )
  assert.equal(
    formatChatFailureMessage('自定义错误信息', 'en'),
    '自定义错误信息',
  )
})
