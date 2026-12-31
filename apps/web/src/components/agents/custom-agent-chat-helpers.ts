// [INPUT]: Execution model options, chat messages, and raw runtime errors.
// [OUTPUT]: Pure chat display/context/error helpers for the custom agent chat panel.
// [POS]: Web-side pure helpers isolated from React rendering for the custom agent chat panel.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { normalizeUserFacingError } from '@shared/user-facing-error'
import type { TaskChatAttachment } from '@shared/task-chat-attachment'
import type { ChatMessage, ExecutionModelOption } from '@shared/types'

export const groupExecutionModelOptions = (
  models: ExecutionModelOption[],
): Array<{ providerId: string; models: ExecutionModelOption[] }> => {
  const groups = new Map<string, ExecutionModelOption[]>()

  for (const model of models) {
    const providerId = model.providerId.trim() || 'other'
    const existing = groups.get(providerId)
    if (existing) {
      existing.push(model)
    } else {
      groups.set(providerId, [model])
    }
  }

  return Array.from(groups, ([providerId, groupedModels]) => ({
    providerId,
    models: groupedModels,
  }))
}

const modelIdSuffix = (value: string) => {
  const slashIndex = value.lastIndexOf('/')
  return slashIndex >= 0 ? value.slice(slashIndex + 1) : ''
}

export const resolveActiveChatModelDisplay = (params: {
  sessionExecutionModel?: string | null
  agentPreferredModel?: string | null
  defaultModel?: string | null
  models: ExecutionModelOption[]
  language: 'zh' | 'en'
}): { activeModelId: string; isSessionOverride: boolean; label: string } => {
  const { models, language } = params
  const sessionExecutionModel = params.sessionExecutionModel?.trim() ?? ''
  const isSessionOverride = sessionExecutionModel.length > 0
  const activeModelId =
    sessionExecutionModel
    || params.agentPreferredModel?.trim()
    || params.defaultModel?.trim()
    || ''

  const defaultLabel = language === 'zh' ? '默认模型' : 'Default model'
  if (!activeModelId) {
    return { activeModelId, isSessionOverride, label: defaultLabel }
  }

  const activeSuffix = modelIdSuffix(activeModelId)
  const findMatch = (predicate: (model: ExecutionModelOption) => boolean) => models.find(predicate)
  const matchesId = (model: ExecutionModelOption) => {
    if (!activeModelId) {
      return false
    }
    if (model.id === activeModelId) {
      return true
    }
    if (activeSuffix && (model.id === activeSuffix || model.modelId === activeSuffix)) {
      return true
    }
    const modelSuffix = modelIdSuffix(model.id)
    return Boolean(modelSuffix) && modelSuffix === activeModelId
  }

  const match = findMatch(matchesId)
  const label = match ? (match.label || match.modelId || match.id) : activeModelId
  return { activeModelId, isSessionOverride, label }
}

export const findPrecedingUserPromptForAssistantMessage = (
  messages: ReadonlyArray<Pick<ChatMessage, 'id' | 'role' | 'content' | 'attachments' | 'replyToMessageId'>>,
  assistantMessageId: string,
): { content: string; attachments?: TaskChatAttachment[]; replyToMessageId?: string } | null => {
  const assistantIndex = messages.findIndex((message) => message.id === assistantMessageId)
  if (assistantIndex < 0) {
    return null
  }

  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'user') {
      continue
    }
    const hasContent = message.content.trim().length > 0
    const hasAttachments = (message.attachments?.length ?? 0) > 0
    if (!hasContent && !hasAttachments) {
      continue
    }
    return {
      content: message.content,
      attachments: message.attachments,
      replyToMessageId: message.replyToMessageId,
    }
  }

  return null
}

const extractErrorRawText = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  if (error === null || error === undefined) {
    return ''
  }
  return String(error)
}

export const formatChatFailureMessage = (error: unknown, language: 'zh' | 'en'): string => {
  return normalizeUserFacingError(extractErrorRawText(error), { language }).message
}
