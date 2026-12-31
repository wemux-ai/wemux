import { useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, ChevronUp, Copy, CornerDownLeft, Download, FileText, FolderOpen, ImagePlus, Loader2, MessageSquareText, RefreshCw, Send, Smile, Sparkles, Square, X } from 'lucide-react'
import { toggleMessageReaction } from '@shared/message-reactions'
import { sortMainChatSessions, isMainChatSessionVisibleInWorkspace, pickDefaultMainChatSessionForAgent } from '@shared/main-chat-session'
import { readCustomAgentConfig } from '@shared/custom-agent'
import type { TaskChatAttachment } from '@shared/task-chat-attachment'
import { isExecutorEffectivelyOnline } from '../../lib/managed-cloud-executor'
import { toast } from 'sonner'
import type { ChatTimelineInteraction } from '@shared/timeline'
import type { ChatMessage, ExecutionModelOption, MainChatSession, ToolCall } from '@shared/types'
import {
  findPrecedingUserPromptForAssistantMessage,
  formatChatFailureMessage,
  groupExecutionModelOptions,
  resolveActiveChatModelDisplay,
} from './custom-agent-chat-helpers'
import type { AgentRecord, AgentWorkdirFileEntry, AgentWorkdirSummary } from '../../lib/api'
import { api, resolveMediaUrl } from '../../lib/api'
import { normalizeBuiltInAgentAvatarUrl } from '../../lib/agent-avatar'
import { useAuth } from '../../lib/auth-context'
import { useApp } from '../../lib/app-provider'
import { COLLABORATION_WORKSPACE_CHANGE_EVENT, getStoredCollaborationWorkspaceId } from '../../lib/collaboration-workspace'
import { isImeComposingKeyboardEvent } from '../../lib/ime-keyboard'
import { useTranslation } from '../../lib/i18n/react'
import { insertSkillMentionToken } from '../../lib/skill-mentions'
import { useSmoothAutoScroll } from '../../lib/use-smooth-auto-scroll'
import { useAvailableSkills } from '../../lib/use-available-skills'
import { useThread } from '../../lib/thread/use-thread'
import { cn } from '../../lib/utils'
import { ChatComposer } from '../chat/chat-composer'
import { ChatComposerOverlay } from '../chat/chat-composer-overlay'
import { ChatTranscript } from '../chat/chat-transcript'
import type { ChatMentionOption } from '../chat/chat-mention-list'
import { EmojiPicker } from '../chat/emoji-picker'
import { buildMessageChrome as sharedBuildMessageChrome, type MessageChromeInput } from '../chat/message-chrome'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { buildMainChatTranscriptTurns, chatMessagesToChatBubbleMessages } from '../chat/main-chat-transcript-turns'
import { useRealtimeMainChat } from '../../lib/realtime/useRealtime'
import { applyStateSelection } from '../../routes/-chat-route/chat-route-helpers'
import type { ChatBubbleMessage } from '../../routes/-chat-route/chat-route-types'
import { SkillMentionPicker } from '../chat/skill-mention-picker'
import { getAgentInitials } from './custom-agent-detail-panel-shared'
import { Button } from '../ui/button'
import { ExecutorSelect } from '../ui/executor-select'

type ChatMessageItem = ChatMessage
type ChatImage = NonNullable<ChatMessage['attachments']>[number]

const copyTextToClipboard = async (value: string): Promise<boolean> => {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      // Fall through to the textarea fallback when clipboard permissions are unavailable.
    }
  }
  if (typeof document === 'undefined') {
    return false
  }
  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}

/**
 * 把 useThread 的乐观队列（发送中的 user 消息，id 为 `pending:<clientMessageId>`）
 * 合成进 `ChatBubbleMessage[]`：追加乐观 user 气泡，streaming 时再追加一条空
 * assistant 工作气泡（id 派生自最后一条乐观消息）。合成后的数组直接喂给
 * `buildMainChatTranscriptTurns`，后者不感知发送过程。
 */
export const appendPendingChatBubbleMessages = (
  messages: ChatBubbleMessage[],
  optimisticMessages: ChatMessageItem[],
  isStreaming: boolean,
): ChatBubbleMessage[] => {
  if (optimisticMessages.length === 0) {
    return messages
  }

  const appended = [
    ...messages,
    ...optimisticMessages.map((message, index) => ({
      ...message,
      streaming: false,
      timelineOrder: messages.length + index + 1,
    })),
  ]

  if (!isStreaming) {
    return appended
  }

  const lastOptimisticId = optimisticMessages[optimisticMessages.length - 1]?.id ?? 'pending-user'
  return [
    ...appended,
    {
      id: `${lastOptimisticId}:assistant`,
      role: 'assistant' as const,
      content: '',
      createdAt: new Date().toISOString(),
      timelineOrder: appended.length + 1,
      streaming: true,
    },
  ]
}

const isDisconnectedAgentStreamError = (error: unknown, aborted: boolean) => {
  if (aborted) {
    return false
  }
  if (error && typeof error === 'object' && 'httpStatus' in error) {
    const httpStatus = (error as { httpStatus?: unknown }).httpStatus
    if (typeof httpStatus === 'number') {
      return false
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return error instanceof TypeError
    || /failed to fetch|networkerror|network error|load failed|fetch failed|socket hang up|连接中断/i.test(message)
}

export function CustomAgentChatPanel({
  agent,
  blockedReason = '',
  workdirSummary,
  workdirFiles,
  workdirLoading,
  workdirRefreshing,
  onRefreshWorkdir,
  onDownloadWorkdirFile,
}: {
  agent: AgentRecord | null
  blockedReason?: string
  workdirSummary: AgentWorkdirSummary | null
  workdirFiles: AgentWorkdirFileEntry[]
  workdirLoading: boolean
  workdirRefreshing: boolean
  onRefreshWorkdir: () => Promise<void>
  onDownloadWorkdirFile: (relativePath: string) => Promise<void>
}) {
  const { language, t } = useTranslation()
  const { user } = useAuth()
  const { state, setState, setSelectedProjectId, setSelectedTaskId } = useApp()
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState(() => getStoredCollaborationWorkspaceId())
  const [selectedSessionId, setSelectedSessionId] = useState('')
  const [input, setInput] = useState('')
  const [executors, setExecutors] = useState<Array<{ executorId: string; name: string; status: string }>>([])
  const [executorLoading, setExecutorLoading] = useState(false)
  const [executorSaving, setExecutorSaving] = useState(false)
  const [isStreaming, setIsStreaming] = useState(false)
  const [isRemoteStreaming, setIsRemoteStreaming] = useState(false)
  const [executorMenuOpen, setExecutorMenuOpen] = useState(false)
  const [streamError, setStreamError] = useState('')
  const [images, setImages] = useState<ChatImage[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const [historyLoadingSessionId, setHistoryLoadingSessionId] = useState('')
  const [filesDrawerOpen, setFilesDrawerOpen] = useState(false)
  const [modelOptions, setModelOptions] = useState<ExecutionModelOption[]>([])
  const [defaultModel, setDefaultModel] = useState('')
  const [modelLoading, setModelLoading] = useState(false)
  const [modelUpdating, setModelUpdating] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [failedTurn, setFailedTurn] = useState<{
    message: string
    attachments: TaskChatAttachment[]
    replyToMessageId?: string
    errorMessage: string
  } | null>(null)
  const [copiedMessageId, setCopiedMessageId] = useState('')
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 悬浮输入区高度 → 消息区底部内边距（飞书式：输入框浮在会话上方）
  const [composerAreaHeight, setComposerAreaHeight] = useState(0)
  const { skills: mentionSkills, loading: mentionSkillsLoading } = useAvailableSkills(undefined, { workspaceId: currentWorkspaceId || undefined })

  // @文档 候选：输入 @ 后按 query 异步搜索个人 Drive（query 为空显示最近文件）
  const [mentionQuery, setMentionQuery] = useState('')
  const [driveMentionOptions, setDriveMentionOptions] = useState<ChatMentionOption[]>([])
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const mine = await api.searchMyDrive(mentionQuery).catch(() => ({ results: [] }))
      if (cancelled) return
      setDriveMentionOptions(
        mine.results
          .filter((result) => result.fileType === 'file')
          .slice(0, 8)
          .map((result) => ({
            id: `doc:${result.id}`,
            kind: 'doc' as const,
            label: result.name,
            description: t('agents.custom.chat.mentionDocKind', { defaultValue: '文档' }),
            kindLabel: t('agents.custom.chat.mentionDocKind', { defaultValue: '文档' }),
            keywords: [result.name, result.contentType],
          })),
      )
    })()
    return () => { cancelled = true }
  }, [mentionQuery, t])

  // @候选：技能（@slug 由服务端展开技能说明）+ 文档（reference_doc 引用）
  const mentionOptions = useMemo<ChatMentionOption[]>(() => {
    const skillOptions: ChatMentionOption[] = mentionSkills.map((skill) => ({
      id: `skill:${skill.id}`,
      kind: 'skill' as const,
      label: skill.slug,
      description: skill.description?.trim() || skill.name,
      kindLabel: t('agents.custom.chat.mentionSkillKind', { defaultValue: '技能' }),
      keywords: [skill.slug, skill.name, skill.description ?? ''],
    }))
    return [...skillOptions, ...driveMentionOptions]
  }, [driveMentionOptions, mentionSkills, t])
  const { autoScrollToBottom, resumeAutoScroll, scrollRef, updateStickiness } = useSmoothAutoScroll()
  const streamAbortRef = useRef<AbortController | null>(null)
  const createSessionInFlightRef = useRef(false)
  const sendInFlightRef = useRef(false)

  useEffect(() => {
    const handleWorkspaceChange = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string }>).detail
      setCurrentWorkspaceId(detail?.workspaceId?.trim() || '')
    }
    window.addEventListener(COLLABORATION_WORKSPACE_CHANGE_EVENT, handleWorkspaceChange)
    return () => window.removeEventListener(COLLABORATION_WORKSPACE_CHANGE_EVENT, handleWorkspaceChange)
  }, [])

  const sessions = useMemo(
    () => agent
      ? sortMainChatSessions(state.mainChatSessions
        .filter((session) => session.customAgentId === agent.id)
        .filter((session) => isMainChatSessionVisibleInWorkspace(session, currentWorkspaceId)))
      : [],
    [agent, currentWorkspaceId, state.mainChatSessions],
  )
  /** 回复态：被回复消息的发送者标签。 */
  const defaultSession = useMemo(
    () => (agent ? pickDefaultMainChatSessionForAgent(sessions, agent.id) : null),
    [agent, sessions],
  )
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === selectedSessionId) ?? defaultSession ?? sessions[0] ?? null,
    [defaultSession, selectedSessionId, sessions],
  )
  // 线程级消息状态（已确认 + 乐观队列），会话切换时自动重置，调用方负责重新冷加载。
  const thread = useThread<ChatMessage>(activeSession?.id)
  // 流式完成回调里判断“是否还在当前会话”，避免把旧会话的消息写进新会话的 hook 状态。
  const activeSessionIdRef = useRef<string | undefined>(undefined)
  activeSessionIdRef.current = activeSession?.id
  const selectedExecutor = useMemo(
    () => executors.find((executor) => executor.executorId === activeSession?.executorId) ?? null,
    [activeSession?.executorId, executors],
  )
  const sessionRunningStatus = activeSession?.agentRunningStatus
  const isSessionRunning = sessionRunningStatus === 'thinking'
    || sessionRunningStatus === 'executing'
    || sessionRunningStatus === 'waiting'
  const isBusy = isStreaming || isRemoteStreaming || isSessionRunning
  const executorDisabled = executorLoading || executorSaving || isBusy
  const chatBlocked = Boolean(blockedReason)
  const agentPreferredModel = useMemo(
    () => (agent ? readCustomAgentConfig(agent.config).preferredModel : ''),
    [agent],
  )
  const activeModelDisplay = useMemo(() => resolveActiveChatModelDisplay({
    sessionExecutionModel: activeSession?.executionModel,
    agentPreferredModel,
    defaultModel,
    models: modelOptions,
    language,
  }), [activeSession?.executionModel, agentPreferredModel, defaultModel, language, modelOptions])
  const hasOnlineExecutor = executors.some((executor) => isExecutorEffectivelyOnline(executor))
  const showExecutorGuidance = !isBusy && !activeSession?.executorId && !hasOnlineExecutor
  const streamErrorNeedsExecutor = /执行节点|托管云|电脑|Worker/i.test(streamError)
  const assistantLabel = agent?.name?.trim() || 'Bot'
  const assistantAvatarUrl = useMemo(() => {
    if (!agent) {
      return undefined
    }

    const avatarUrl = readCustomAgentConfig(agent.config).avatarUrl.trim()
    return avatarUrl ? normalizeBuiltInAgentAvatarUrl(avatarUrl) : undefined
  }, [agent])
  const userLabel = user?.name?.trim() || (language === 'zh' ? '你' : 'You')
  const userAvatarUrl = user?.avatarUrl?.trim() || undefined
  const workdirFileCount = workdirSummary?.totalFiles ?? workdirFiles.filter((file) => file.type === 'file').length
  const emptyChatTitle = language === 'zh' ? '发起一段新对话' : 'Start a new conversation'
  const emptyChatDescription = language === 'zh'
    ? '发送一条消息，在当前 Bot 的任务上下文中继续协作。'
    : 'Send a message to continue working with this agent in context.'

  const [liveStreamText, setLiveStreamText] = useState('')
  const [liveStreamReasoning, setLiveStreamReasoning] = useState<string[]>([])
  const [liveStreamToolCalls, setLiveStreamToolCalls] = useState<ToolCall[]>([])
  const [liveInteraction, setLiveInteraction] = useState<ChatTimelineInteraction | null>(null)
  /** R8.1 回复态：被回复消息 id。 */
  const [replyToMessageId, setReplyToMessageId] = useState('')

  /** 回复态：被回复消息的发送者标签。 */
  const replyTargetLabel = useMemo(() => {
    if (!replyToMessageId) {
      return ''
    }
    const target = thread.messages.find((m) => m.id === replyToMessageId)
    if (!target) {
      return ''
    }
    return target.role === 'user' ? t('chat.main.you') : (target.authorName || t('agents.custom.chat.headerTitle'))
  }, [replyToMessageId, thread.messages, t])
  /** R8.1 消息表情/点赞：乐观更新 + 通用端点 + 失败回滚。 */
  const [reactionsOverrides, setReactionsOverrides] = useState<Record<string, MessageChromeInput['reactions']>>({})

  const toggleReaction = useMemo(() => async (messageId: string, emoji: string, active: boolean) => {
    const conversationId = activeSession?.id
    const currentUserId = user?.id
    if (!conversationId || !currentUserId) {
      return
    }
    const base = thread.messages.find((m) => m.id === messageId)?.reactions
    const current = reactionsOverrides[messageId] ?? base ?? []
    const optimistic = toggleMessageReaction(current, emoji, currentUserId, active)
    setReactionsOverrides((prev) => ({ ...prev, [messageId]: optimistic }))
    try {
      const result = await api.toggleConversationMessageReaction(conversationId, messageId, { emoji, active })
      setReactionsOverrides((prev) => ({ ...prev, [messageId]: result.reactions }))
    } catch (error) {
      setReactionsOverrides((prev) => ({
        ...prev,
        [messageId]: toggleMessageReaction(optimistic, emoji, currentUserId, !active),
      }))
      toast.error(error instanceof Error ? error.message : '表情回复失败')
    }
  }, [activeSession?.id, reactionsOverrides, thread.messages, user?.id])
  // 会话切换时清掉其它会话的流式增量，避免跨会话泄漏。
  useEffect(() => {
    setIsRemoteStreaming(false)
    setLiveStreamText('')
    setLiveStreamReasoning([])
    setLiveStreamToolCalls([])
    setLiveInteraction(null)
  }, [activeSession?.id])

  // Bot / 会话切换时清掉失败重试态与模型菜单，避免跨会话残留。
  useEffect(() => {
    setFailedTurn(null)
    setModelMenuOpen(false)
    setCopiedMessageId('')
  }, [agent?.id, activeSession?.id])

  useEffect(() => () => {
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const agentId = agent?.id
    const sessionId = activeSession?.id
    if (!agentId || !sessionId) {
      setModelOptions([])
      setDefaultModel('')
      setModelLoading(false)
      return
    }

    setModelLoading(true)
    void api.listCustomAgentChatSessionModels(agentId, sessionId)
      .then((response) => {
        if (cancelled) {
          return
        }
        setModelOptions(response.models ?? [])
        setDefaultModel(response.defaultModel ?? '')
      })
      .catch(() => {
        if (cancelled) {
          return
        }
        setModelOptions([])
        setDefaultModel('')
      })
      .finally(() => {
        if (!cancelled) {
          setModelLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [agent?.id, activeSession?.id, activeSession?.executorId])

  const handleModelChange = async (nextModel: string) => {
    if (!agent || !activeSession || modelUpdating) {
      return
    }

    const agentId = agent.id
    const sessionId = activeSession.id
    setModelUpdating(true)
    try {
      const response = await api.updateCustomAgentChatSessionModel(agentId, sessionId, nextModel)
      applyStateSelection(response.state, setState, setSelectedProjectId, setSelectedTaskId)
      setModelMenuOpen(false)
    } catch (error) {
      toast.error(formatChatFailureMessage(error, language))
    } finally {
      setModelUpdating(false)
    }
  }

  const submitChatTurn = async ({
    message: rawMessage,
    attachments,
    replyToMessageId: rawReplyToMessageId,
  }: {
    message: string
    attachments: TaskChatAttachment[]
    replyToMessageId?: string
  }) => {
    if (sendInFlightRef.current) {
      return
    }
    if (chatBlocked) {
      toast.error(blockedReason)
      return
    }
    if (!agent || !activeSession) {
      toast.error(t('agents.custom.chat.errors.createSession'))
      return
    }
    if (isBusy) {
      return
    }

    const message = rawMessage.trim() || (attachments.length > 0
      ? t(attachments.length > 1 ? 'agents.custom.chat.imagePrompt.multiple' : 'agents.custom.chat.imagePrompt.single')
      : '')
    if (!message && attachments.length === 0) {
      return
    }

    const sessionId = activeSession.id
    const clientMessageId = crypto.randomUUID()
    const replyTo = rawReplyToMessageId?.trim() || undefined
    sendInFlightRef.current = true
    setFailedTurn(null)
    setStreamError('')
    setIsStreaming(true)
    // 乐观 user 气泡进 useThread 队列，id 用 clientMessageId 派生；工作气泡由
    // appendPendingChatBubbleMessages 在 streaming 时补上。
    thread.applyOptimistic({
      id: `pending:${clientMessageId}`,
      role: 'user',
      content: message,
      createdAt: new Date().toISOString(),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(replyTo ? { replyToMessageId: replyTo } : {}),
    }, clientMessageId)
    const abortController = new AbortController()
    streamAbortRef.current = abortController

    try {
      const result = await api.customAgentChatStream(agent.id, sessionId, message, (event) => {
        if (event.type === 'done' && event.state) {
          // 服务端已落库回显：把新消息合进已确认列表并销账，乐观气泡让位给真实消息。
          // 流式中可能已切走会话——旧会话的完成结果只更新 AppState，不写进新会话的 hook。
          if (activeSessionIdRef.current === sessionId) {
            thread.applyIncoming(
              event.state.mainChatSessions.find((session) => session.id === sessionId)?.messages ?? [],
            )
            thread.settleOptimistic(clientMessageId)
          }
          applyStateSelection(event.state, setState, setSelectedProjectId, setSelectedTaskId)
          setFailedTurn(null)
          return
        }

        if (event.type === 'interaction' && event.interaction) {
          setLiveInteraction(event.interaction)
          return
        }

        if (event.type === 'error') {
          thread.settleOptimistic(clientMessageId)
          if (!abortController.signal.aborted) {
            setStreamError(formatChatFailureMessage(event.content || '', language))
          }
        }
      }, abortController.signal, attachments, clientMessageId, replyTo)

      if (result.disconnected) {
        // 网络/SSE 连接中断不是回复失败：释放本地流式态，让主聊天 WS 续传并在 message_saved 时同步。
        return
      }

      if (!result.ok && !result.aborted) {
        const error = new Error(result.output) as Error & { httpStatus?: number }
        error.httpStatus = result.httpStatus
        throw error
      }
      if (result.ok) {
        setFailedTurn(null)
      }
    } catch (error) {
      if (isDisconnectedAgentStreamError(error, abortController.signal.aborted)) {
        return
      }
      thread.settleOptimistic(clientMessageId)
      if (abortController.signal.aborted) {
        setStreamError(t('agents.custom.chat.stop'))
      } else {
        const errorMessage = formatChatFailureMessage(error, language)
        setStreamError(errorMessage)
        setFailedTurn({
          message,
          attachments,
          ...(replyTo ? { replyToMessageId: replyTo } : {}),
          errorMessage,
        })
        toast.error(errorMessage)
      }
    } finally {
      streamAbortRef.current = null
      sendInFlightRef.current = false
      thread.settleOptimistic(clientMessageId)
      setIsStreaming(false)
    }
  }

  const handleSend = async () => {
    if (sendInFlightRef.current) {
      return
    }
    if (chatBlocked) {
      toast.error(blockedReason)
      return
    }
    if (!agent || !activeSession) {
      toast.error(t('agents.custom.chat.errors.createSession'))
      return
    }

    const attachments: TaskChatAttachment[] = images.map((image) => ({
      id: image.id,
      url: image.url,
      filename: image.filename,
      ...(image.contentType ? { contentType: image.contentType } : {}),
    }))
    const value = input.trim() || (attachments.length > 0
      ? t(attachments.length > 1 ? 'agents.custom.chat.imagePrompt.multiple' : 'agents.custom.chat.imagePrompt.single')
      : '')
    if ((!value && attachments.length === 0) || isBusy) {
      return
    }

    const replyTo = replyToMessageId.trim() || undefined
    setInput('')
    setImages([])
    setReplyToMessageId('')
    await submitChatTurn({
      message: value,
      attachments,
      ...(replyTo ? { replyToMessageId: replyTo } : {}),
    })
  }

  const handleCopyMessage = async (messageId: string, content: string) => {
    const copied = await copyTextToClipboard(content)
    if (!copied) {
      return
    }
    setCopiedMessageId(messageId)
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedMessageId((current) => (current === messageId ? '' : current))
      copiedTimerRef.current = null
    }, 1500)
  }

  const handleRegenerateMessage = (assistantMessageId: string) => {
    if (isBusy || chatBlocked) {
      return
    }
    const prompt = findPrecedingUserPromptForAssistantMessage(thread.messages, assistantMessageId)
    if (!prompt) {
      toast.error(language === 'zh' ? '找不到上一条用户消息' : 'No preceding user message found')
      return
    }
    void submitChatTurn({
      message: prompt.content,
      attachments: prompt.attachments ?? [],
      ...(prompt.replyToMessageId ? { replyToMessageId: prompt.replyToMessageId } : {}),
    })
  }

  const transcriptTurns = useMemo(() => {
    const confirmedBubbles = chatMessagesToChatBubbleMessages(thread.messages)
    const withLiveStream = liveStreamText
      ? [...confirmedBubbles, {
          id: 'live-stream',
          role: 'assistant' as const,
          content: liveStreamText,
          createdAt: new Date().toISOString(),
          timelineOrder: confirmedBubbles.length + 1,
          streaming: true,
          ...(liveStreamReasoning.length > 0 ? { reasoning: liveStreamReasoning } : {}),
          ...(liveStreamToolCalls.length > 0 ? { toolCalls: liveStreamToolCalls } : {}),
        }]
      : confirmedBubbles
    const interactionEntries = liveInteraction
      ? [{
          id: `interaction-${liveInteraction.id}`,
          kind: 'interaction' as const,
          createdAt: new Date().toISOString(),
          timelineOrder: confirmedBubbles.length + 0.5,
          interaction: liveInteraction,
        }]
      : []
    const turns = buildMainChatTranscriptTurns(
      appendPendingChatBubbleMessages(withLiveStream, thread.optimisticMessages, isStreaming),
      interactionEntries,
    )

    // R8.1：消息交互 chrome（操作条/表情/回复）——与主聊天/群聊共用 message-chrome，保证一致。
    const chromeById = new Map<string, MessageChromeInput>()
    for (const message of thread.messages) {
      chromeById.set(message.id, {
        id: message.id,
        content: message.content,
        reactions: reactionsOverrides[message.id] ?? message.reactions,
        replyToMessageId: message.replyToMessageId,
        senderId: message.authorId,
      })
    }
    const currentUserIdForChrome = user?.id ?? ''
    const assistantLabelForChrome = t('agents.custom.chat.headerTitle')
    const buildChrome = (message: MessageChromeInput & { isOwn?: boolean }) => sharedBuildMessageChrome({
      message,
      messageById: chromeById,
      currentUserId: currentUserIdForChrome,
      getSenderLabel: (target) => (target.id === turnUserRef.current ? t('chat.main.you') : assistantLabelForChrome),
      toggleReaction,
      setReplyToMessageId,
      isOwn: message.isOwn ?? false,
    })
    const turnUserRef: { current: string | undefined } = { current: undefined }
    const confirmedMessageById = new Map(thread.messages.map((message) => [message.id, message]))
    const copyLabel = language === 'zh' ? '复制' : 'Copy'
    const copiedLabel = language === 'zh' ? '已复制' : 'Copied'
    const regenerateLabel = language === 'zh' ? '重新生成' : 'Regenerate'
    const renderAssistantActions = (messageId: string, content: string, baseActions: ReactNode) => {
      const isCopied = copiedMessageId === messageId
      return (
        <div className="flex items-center gap-0.5">
          {baseActions}
          <button
            type="button"
            onClick={() => void handleCopyMessage(messageId, content)}
            title={isCopied ? copiedLabel : copyLabel}
            aria-label={isCopied ? copiedLabel : copyLabel}
            className="flex h-6 items-center gap-1 rounded-md px-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            {isCopied ? <Check size={13} /> : <Copy size={13} />}
            {isCopied ? <span className="text-[11px]">{copiedLabel}</span> : null}
          </button>
          <button
            type="button"
            onClick={() => handleRegenerateMessage(messageId)}
            disabled={isBusy || chatBlocked}
            title={regenerateLabel}
            aria-label={regenerateLabel}
            className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-40"
          >
            <RefreshCw size={13} />
          </button>
        </div>
      )
    }

    return turns.map((turn) => {
      turnUserRef.current = turn.user?.id
      const chromeUser = turn.user ? buildChrome({
        id: turn.user.id,
        content: turn.user.text,
        reactions: chromeById.get(turn.user.id)?.reactions,
        replyToMessageId: chromeById.get(turn.user.id)?.replyToMessageId,
        isOwn: true,
      }) : null
      return {
        ...turn,
        user: turn.user ? { ...turn.user, authorId: user?.id, ...(chromeUser ?? {}) } : turn.user,
        entries: turn.entries.map((entry) => {
          if (entry.kind !== 'assistant') {
            return entry
          }
          const chrome = buildChrome({
            id: entry.message.id,
            content: entry.message.text,
            reactions: chromeById.get(entry.message.id)?.reactions,
            replyToMessageId: chromeById.get(entry.message.id)?.replyToMessageId,
          })
          const assistantContent = confirmedMessageById.get(entry.message.id)?.content ?? entry.message.text ?? ''
          const hasAssistantContent = assistantContent.trim().length > 0
          const actions = hasAssistantContent && chrome.actions
            ? renderAssistantActions(entry.message.id, assistantContent, chrome.actions)
            : chrome.actions
          return {
            ...entry,
            message: {
              ...entry.message,
              ...(actions ? { actions } : {}),
              afterContent: chrome.afterContent,
            },
          }
        }),
      }
    })
  }, [activeSession?.id, agent?.id, appendPendingChatBubbleMessages, blockedReason, chatBlocked, copiedMessageId, isStreaming, language, liveInteraction, liveStreamReasoning, liveStreamText, liveStreamToolCalls, reactionsOverrides, thread.messages, thread.optimisticMessages, toggleReaction, user?.id])

  const respondToInteraction = async (interactionId: string, decision: 'approve' | 'reject') => {
    const sessionId = activeSession?.id
    if (!sessionId) {
      return
    }

    const response = await api.respondMainChatInteraction(sessionId, interactionId, decision)
    if (response.interaction) {
      setLiveInteraction(response.interaction)
    }
  }

  useEffect(() => {
    if (!sessions.length) {
      setSelectedSessionId('')
      return
    }

    if (!sessions.some((session) => session.id === selectedSessionId)) {
      setSelectedSessionId(defaultSession?.id ?? sessions[0].id)
    }
  }, [defaultSession, selectedSessionId, sessions])

  useEffect(() => {
    if (!agent || sessions.length > 0) {
      return
    }
    void handleCreateSession()
  }, [agent, sessions.length])

  const loadSessionHistory = (sessionId: string, options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setHistoryLoadingSessionId(sessionId)
    }
    return thread.loadHistory(async () => {
      const { session, hasMoreBefore } = await api.getMainChatSession(sessionId, { limit: 50 })
      // 消息交给 useThread 持有；AppState 只更新会话元数据（P2.4 收口）。
      const { messages: _omittedMessages, ...sessionMeta } = session
      setState((current) => {
        const sessionExists = current.mainChatSessions.some((item) => item.id === session.id)
        if (!sessionExists) {
          return current
        }

        const mainChatSessions = current.mainChatSessions.map((item) => (
          item.id === session.id ? sessionMeta : item
        ))
        return {
          ...current,
          mainChatSessions,
        }
      })
      return { messages: _omittedMessages ?? [], hasMoreBefore: hasMoreBefore ?? false }
    })
      .catch((error) => {
        if (!options?.silent) {
          toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.loadHistory'))
        }
      })
      .finally(() => {
        if (!options?.silent) {
          setHistoryLoadingSessionId('')
        }
      })
  }

  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  const loadOlderMessages = async () => {
    if (loadingOlderMessages || isBusy || !activeSession?.id || !thread.hasMoreBefore) {
      return
    }
    const sessionId = activeSession.id
    const oldestSeq = thread.messages[0]?.seq
    if (typeof oldestSeq !== 'number') {
      return
    }

    setLoadingOlderMessages(true)
    try {
      await thread.loadMoreBefore(async () => {
        const { session, hasMoreBefore } = await api.getMainChatSession(sessionId, {
          limit: 50,
          beforeMessageId: String(oldestSeq),
        })
        return { messages: session.messages ?? [], hasMoreBefore: hasMoreBefore ?? false }
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.loadHistory'))
    } finally {
      setLoadingOlderMessages(false)
    }
  }

  useEffect(() => {
    if (!activeSession) {
      setHistoryLoadingSessionId('')
      return
    }

    // useThread 在会话切换时重置了消息状态，每次切换都必须重新冷加载；
    // 不再依赖 loadedHistorySessionIdRef 守卫（那会让切回的会话漏加载）。
    void loadSessionHistory(activeSession.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id])

  const isStreamingRef = useRef(isStreaming)
  isStreamingRef.current = isStreaming

  // 其它标签页发起的消息通过 WS 事件感知——本标签只当"有更新"信号，
  // 内容一律回退到 HTTP 游标读取，正在本标签流式发送时跳过避免打断乐观 UI。
  // 非本地流式时把 delta 增量渲染成本地 streaming 气泡（刷新后断线续流）。
  useRealtimeMainChat(activeSession?.id, {
    onEvent: (event) => {
      if (event.type === 'interaction' && event.payload.interaction) {
        setLiveInteraction(event.payload.interaction as ChatTimelineInteraction)
        return
      }

      if (event.type === 'message_saved') {
        setIsRemoteStreaming(false)
        if (isStreamingRef.current) {
          return
        }
        const sessionId = activeSession?.id
        if (sessionId) {
          setLiveStreamText('')
          setLiveStreamReasoning([])
          setLiveStreamToolCalls([])
          setLiveInteraction(null)
          void loadSessionHistory(sessionId, { silent: true })
        }
        return
      }

      if (isStreamingRef.current) {
        return
      }

      if (event.type === 'status') {
        setIsRemoteStreaming(true)
        return
      }

      if (event.type === 'delta') {
        setIsRemoteStreaming(true)
        setLiveStreamText((current) => current + String(event.payload.content ?? ''))
        return
      }

      if (event.type === 'reasoning') {
        setIsRemoteStreaming(true)
        const content = String(event.payload.content ?? '').trim()
        if (content) {
          setLiveStreamReasoning((current) => [...current, content])
        }
        return
      }

      if (event.type === 'tool' && event.payload.toolCall) {
        setIsRemoteStreaming(true)
        const toolCall = event.payload.toolCall as ToolCall
        setLiveStreamToolCalls((current) => {
          const existingIndex = current.findIndex((item) => item.id === toolCall.id)
          if (existingIndex === -1) {
            return [...current, toolCall]
          }
          return current.map((item, index) => (index === existingIndex ? toolCall : item))
        })
      }
    },
    // 重连后服务端重放缓冲区已过期（resumed: false）：断线期间的增量事件已经丢失，
    // 主动做一次 HTTP 冷加载兜底，避免 UI 静默漏掉这段时间的更新。
    onNeedsRefresh: () => {
      setIsRemoteStreaming(false)
      if (isStreamingRef.current) {
        return
      }
      const sessionId = activeSession?.id
      if (sessionId) {
        setLiveStreamText('')
        void loadSessionHistory(sessionId, { silent: true })
      }
    },
  })

  useEffect(() => {
    let cancelled = false

    const loadExecutors = async () => {
      setExecutorLoading(true)
      try {
        const response = await api.listExecutors()
        if (!cancelled) {
          setExecutors(response.executors.map((executor) => ({
            executorId: executor.executorId,
            name: executor.name,
            status: executor.status,
          })))
        }
      } catch (error) {
        if (!cancelled) {
          toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.loadExecutors'))
        }
      } finally {
        if (!cancelled) {
          setExecutorLoading(false)
        }
      }
    }

    void loadExecutors()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!filesDrawerOpen) {
      return
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFilesDrawerOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [filesDrawerOpen])

  // 仅在「尾部新增」（新消息/流式结束）时自动滚到底；prepend（加载更早历史）不滚动，
  // 否则用户翻历史时会被拉回底部。
  const messagesTailRef = useRef({ length: 0, lastId: undefined as string | undefined })
  useEffect(() => {
    const previous = messagesTailRef.current
    const tail = { length: thread.messages.length, lastId: thread.messages.at(-1)?.id }
    messagesTailRef.current = tail
    const isPrepend = tail.length > previous.length && tail.lastId === previous.lastId
    if (isPrepend) {
      return
    }
    autoScrollToBottom()
  }, [autoScrollToBottom, liveStreamText, thread.messages, isStreaming])

  const handleTranscriptScroll = (event: UIEvent<HTMLDivElement>) => {
    updateStickiness()
    if (event.currentTarget.scrollTop <= 60) {
      void loadOlderMessages()
    }
  }

  useEffect(() => {
    if (!activeSession?.id) {
      return
    }

    resumeAutoScroll()
    autoScrollToBottom('instant')
  }, [activeSession?.id, autoScrollToBottom, resumeAutoScroll])

  const handleCreateSession = async () => {
    if (!agent || isBusy || createSessionInFlightRef.current) {
      return
    }

    createSessionInFlightRef.current = true
    try {
      const response = await api.ensureCustomAgentDefaultChatSession(agent.id, {
        workspaceId: currentWorkspaceId.trim() || undefined,
      })
      applyStateSelection(response.state, setState, setSelectedProjectId, setSelectedTaskId)
      const nextSession = response.state.mainChatSessions.find((session) => session.customAgentId === agent.id)
      setSelectedSessionId(nextSession?.id ?? '')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.createSession'))
    } finally {
      createSessionInFlightRef.current = false
    }
  }


  const handleExecutorChange = async (executorId: string) => {
    if (!agent || !activeSession) {
      return
    }

    setExecutorSaving(true)
    try {
      const response = await api.updateCustomAgentChatSessionExecutor(agent.id, activeSession.id, executorId || undefined)
      applyStateSelection(response.state, setState, setSelectedProjectId, setSelectedTaskId)
      setExecutorMenuOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.switchExecutor'))
    } finally {
      setExecutorSaving(false)
    }
  }

  const handleImageUpload = async (files: File[]) => {
    if (files.length === 0 || isBusy || isUploading) {
      return
    }

    setIsUploading(true)
    try {
      for (const file of files) {
        if (!file.type.startsWith('image/')) {
          continue
        }

        const reader = new FileReader()
        const imageBase64 = await new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = reject
          reader.readAsDataURL(file)
        })
        const uploaded = await api.uploadMainChatImage(imageBase64, file.name)
        setImages((current) => [
          ...current,
          {
            id: uploaded.id,
            url: uploaded.url,
            filename: file.name,
            contentType: uploaded.contentType || file.type,
          },
        ])
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('agents.custom.chat.errors.uploadImage'))
    } finally {
      setIsUploading(false)
    }
  }

  const handleRemoveImage = (imageId: string) => {
    setImages((current) => current.filter((image) => image.id !== imageId))
  }

  const handleStopStreaming = () => {
    const sessionId = activeSession?.id
    if (!sessionId) {
      return
    }
    setStreamError('')
    setIsRemoteStreaming(false)
    setLiveStreamText('')
    setLiveStreamReasoning([])
    setLiveStreamToolCalls([])
    setLiveInteraction(null)
    streamAbortRef.current?.abort('user_stop')
    setState((current) => ({
      ...current,
      mainChatSessions: current.mainChatSessions.map((session) => (
        session.id === sessionId
          ? { ...session, agentRunningStatus: 'idle', currentStep: '' }
          : session
      )),
    }))
    void api.stopMainChatSession(sessionId).then((response) => {
      applyStateSelection(response.state, setState, setSelectedProjectId, setSelectedTaskId)
    }).catch(() => undefined)
  }

  if (!agent) {
    return <EmptyChatState text={t('agents.custom.chat.empty.selectAgent')} />
  }

  if (sessions.length === 0) {
    return (
      <EmptyChatState
        text={t('agents.custom.chat.empty.noSessions')}
      />
    )
  }

  return (
    <div className="relative grid h-full min-h-0 overflow-hidden bg-[#09090b] text-zinc-100 lg:min-h-[30rem] lg:grid-cols-1">

        <section className="relative flex min-h-0 flex-col">
          <div ref={scrollRef} onScroll={handleTranscriptScroll} className="flex-1 overflow-y-auto px-4 py-5 sm:px-6" style={{ paddingBottom: composerAreaHeight + 16 }}>
            {thread.hasMoreBefore ? (
              <div className="mb-3 flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadOlderMessages()}
                  disabled={loadingOlderMessages}
                  className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950 px-3 py-1 text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-60"
                >
                  {loadingOlderMessages ? <Loader2 className="size-3.5 animate-spin" /> : <ChevronUp className="size-3.5" />}
                  {language === 'zh' ? '加载更早消息' : 'Load earlier messages'}
                </button>
              </div>
            ) : null}
            {historyLoadingSessionId === activeSession?.id ? (
              <div className="flex h-full min-h-48 items-center justify-center text-sm text-zinc-500">
                <Loader2 className="mr-2 size-4 animate-spin" />
                {language === 'zh' ? '正在加载完整聊天记录…' : 'Loading full chat history…'}
              </div>
            ) : transcriptTurns.length === 0 ? (
              <div className="flex min-h-full items-center justify-center">
                <div className="max-w-sm text-center">
                  <span className="mx-auto flex size-10 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-500">
                    <MessageSquareText className="size-5" />
                  </span>
                  <p className="mt-3 text-sm font-medium text-zinc-200">{emptyChatTitle}</p>
                  <p className="mt-1 text-xs leading-5 text-zinc-500">{emptyChatDescription}</p>
                </div>
              </div>
            ) : (
              <ChatTranscript
                turns={transcriptTurns}
                isBusy={isBusy}
                assistantLabel={assistantLabel}
                assistantAvatarUrl={assistantAvatarUrl}
                assistantAvatarFallback={getAgentInitials(assistantLabel)}
                userLabel={userLabel}
                userAvatarUrl={userAvatarUrl}
                userAvatarFallback={getAgentInitials(userLabel)}
                onRespondToInteraction={respondToInteraction}
              />
            )}
          </div>

          <ChatComposerOverlay className="max-w-none px-3 pb-6 sm:pb-3" onHeightChange={setComposerAreaHeight}>
            {failedTurn ? (
              <div className="pointer-events-auto mb-2 flex items-start gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-rose-200 shadow-[0_8px_24px_rgba(0,0,0,0.35)]">
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-rose-300/80">
                    {language === 'zh' ? '发送失败' : 'Send failed'}
                  </p>
                  <p className="mt-0.5 text-sm leading-5 text-rose-100">{failedTurn.errorMessage}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void submitChatTurn({
                    message: failedTurn.message,
                    attachments: failedTurn.attachments,
                    ...(failedTurn.replyToMessageId ? { replyToMessageId: failedTurn.replyToMessageId } : {}),
                  })}
                  disabled={chatBlocked || isBusy}
                  className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-rose-400/30 bg-rose-500/15 px-2 text-xs font-medium text-rose-100 transition-colors hover:bg-rose-500/25 disabled:pointer-events-none disabled:opacity-50"
                >
                  <RefreshCw className="size-3.5" />
                  {language === 'zh' ? '重试' : 'Retry'}
                </button>
                <button
                  type="button"
                  onClick={() => setFailedTurn(null)}
                  title={language === 'zh' ? '关闭' : 'Dismiss'}
                  aria-label={language === 'zh' ? '关闭' : 'Dismiss'}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-rose-300/70 transition-colors hover:bg-rose-500/20 hover:text-rose-100"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ) : null}
            <ChatComposer
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingKeyboardEvent(event)) {
                  return
                }

                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void handleSend()
                }
              }}
              placeholder={chatBlocked ? blockedReason : activeSession?.executorId ? t('agents.custom.chat.inputPlaceholder') : (language === 'zh' ? '输入消息（未绑定节点时尝试官方云节点）...' : 'Type a message (tries Hosted Cloud when no executor is bound)...')}
              disabled={chatBlocked || isBusy}
              rows={3}
              minHeight={72}
              className="min-h-[72px]"
              shellClassName="pointer-events-auto rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-2 shadow-[0_8px_32px_rgba(0,0,0,0.45)] transition-colors focus-within:border-zinc-700"
              onSelectMention={(nextValue) => setInput(nextValue)}
              onMentionQueryChange={setMentionQuery}
              mentionOptions={mentionOptions}
              mentionTitle={t('agents.custom.chat.mentionTitle', { defaultValue: '引用与技能' })}
              mentionHintText={t('agents.custom.chat.mentionHint', { defaultValue: '输入 @ 选择要引用的文档或要启用的技能' })}
              mentionEmptyText={t('agents.custom.chat.mentionEmpty', { defaultValue: '没有匹配的文档或技能。' })}
              topContent={(
                <>
                  {replyToMessageId ? (
                    <div className="mb-2 flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2.5 py-1.5 text-xs text-zinc-400">
                      <CornerDownLeft className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        正在回复：{replyTargetLabel}
                      </span>
                      <button
                        type="button"
                        onClick={() => setReplyToMessageId('')}
                        className="rounded p-0.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
                        aria-label="取消回复"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : null}
                  {streamError && !failedTurn ? (
                    <div className="mb-3 rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">
                      <p>{streamError}</p>
                      {streamErrorNeedsExecutor ? (
                        <p className="mt-1.5 flex flex-wrap gap-3 text-xs">
                          <Link to={'/computers' as never} className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
                            {language === 'zh' ? '连接到电脑' : 'Connect a computer'}
                          </Link>
                          <Link to={'/execution' as never} className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
                            {language === 'zh' ? '查看执行节点 / 官方云节点' : 'Open Execution / Hosted Cloud'}
                          </Link>
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {showExecutorGuidance ? (
                    <div className="mb-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-200">
                      {language === 'zh'
                        ? '当前未连接本地执行节点。可直接发送尝试官方云节点，或先连接电脑/执行节点：'
                        : 'No local executor is connected. You can try sending via Hosted Cloud, or connect a computer/executor first:'}
                      {' '}
                      <Link to={'/computers' as never} className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
                        {language === 'zh' ? '连接电脑' : 'Connect computer'}
                      </Link>
                      {' · '}
                      <Link to={'/execution' as never} className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
                        {language === 'zh' ? '执行节点' : 'Execution'}
                      </Link>
                    </div>
                  ) : null}
                  {images.length > 0 ? (
                    <div className="mb-3 flex flex-wrap gap-2">
                      {images.map((image) => (
                        <div key={image.id} className="group relative">
                          <img
                            src={resolveMediaUrl(image.url)}
                            alt={image.filename}
                            className="h-14 w-14 rounded-xl border border-zinc-800/60 object-cover shadow-lg"
                          />
                          <button
                            type="button"
                            onClick={() => handleRemoveImage(image.id)}
                            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-800/90 text-zinc-100 opacity-0 shadow-lg transition-opacity group-hover:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
              overlay={(
                <>
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        disabled={chatBlocked || isBusy}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-all hover:bg-zinc-800/80 hover:text-zinc-300 disabled:pointer-events-none disabled:opacity-40"
                        aria-label="插入 emoji"
                        title="插入 emoji"
                      >
                        <Smile size={16} />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64 p-2" align="end">
                      <EmojiPicker
                        onSelect={(emoji) => {
                          setInput((current) => {
                            const trimmed = current.trimEnd()
                            return trimmed ? `${trimmed} ${emoji} ` : `${emoji} `
                          })
                        }}
                      />
                    </PopoverContent>
                  </Popover>
                  <label className={cn(
                  'flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-zinc-500 transition-all hover:bg-zinc-800/80 hover:text-zinc-300',
                  (chatBlocked || isBusy || isUploading) && 'pointer-events-none opacity-40',
                )}>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      const files = event.target.files ? Array.from(event.target.files) : []
                      if (files.length > 0) {
                        void handleImageUpload(files)
                      }
                      event.target.value = ''
                    }}
                    disabled={chatBlocked || isBusy || isUploading}
                  />
                  {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                </label>
                </>
              )}
              footer={(
                <div className="mt-2.5 border border-zinc-800 bg-zinc-950 p-2">
                  <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <SkillMentionPicker
                        disabled={chatBlocked || isBusy || isUploading}
                        loading={mentionSkillsLoading}
                        skills={mentionSkills}
                        value={input}
                        onSelectSkill={(skill) => setInput((current) => insertSkillMentionToken(current, skill))}
                      />

                      <button
                        type="button"
                        onClick={() => setFilesDrawerOpen(true)}
                        title={language === 'zh' ? '工作区文件' : 'Workspace files'}
                        aria-label={language === 'zh' ? '工作区文件' : 'Workspace files'}
                        className="flex h-8 items-center gap-1.5 rounded-md px-2 text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-zinc-200"
                      >
                        <FolderOpen className="size-4" />
                        {workdirFileCount > 0 ? (
                          <span className="text-[11px] tabular-nums text-zinc-400">{workdirFileCount}</span>
                        ) : null}
                      </button>

                      <ExecutorSelect
                        open={executorMenuOpen}
                        onOpenChange={setExecutorMenuOpen}
                        disabled={executorDisabled}
                        value={activeSession?.executorId || ''}
                        options={[
                          {
                            value: '',
                            label: t('agents.custom.chat.noExecutorBinding'),
                            description: t('agents.custom.chat.noExecutorHint'),
                            statusTone: 'neutral',
                          },
                          ...executors.map((executor) => ({
                            value: executor.executorId,
                            label: executor.name,
                            description: executor.status,
                            badgeLabel: executor.status,
                            statusTone: isExecutorEffectivelyOnline(executor) ? 'online' : 'offline',
                          })),
                        ]}
                        placeholder={t('agents.custom.chat.selectExecutor')}
                        emptyText={t('agents.custom.chat.noMatchingExecutors', { defaultValue: '没有匹配的执行节点' })}
                        searchPlaceholder={t('agents.custom.chat.searchExecutor', { defaultValue: '搜索执行节点' })}
                        compact
                        side="top"
                        sideOffset={10}
                        triggerClassName="min-w-[180px]"
                        contentClassName="w-80"
                        selectedLabelOverride={selectedExecutor ? selectedExecutor.name : t('agents.custom.chat.selectExecutor')}
                        title={t('agents.custom.chat.selectExecutor')}
                        meta={executorSaving ? t('agents.custom.chat.switching') : t('agents.custom.chat.agentSession')}
                        onChange={(value) => void handleExecutorChange(value)}
                      />

                      <Popover open={modelMenuOpen} onOpenChange={setModelMenuOpen}>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            disabled={chatBlocked || isBusy || modelUpdating || !activeSession}
                            title={language === 'zh' ? '切换模型' : 'Switch model'}
                            aria-label={language === 'zh' ? '切换模型' : 'Switch model'}
                            className="flex h-8 min-w-0 max-w-[220px] items-center gap-1.5 rounded-md px-2 text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-40"
                          >
                            {modelUpdating || modelLoading
                              ? <Loader2 className="size-3.5 shrink-0 animate-spin" />
                              : <Sparkles className="size-3.5 shrink-0" />}
                            <span className="truncate text-xs">{activeModelDisplay.label}</span>
                          </button>
                        </PopoverTrigger>
                        <PopoverContent className="w-72 p-1.5" align="start" side="top">
                          <div className="max-h-80 overflow-y-auto">
                            <button
                              type="button"
                              disabled={modelUpdating}
                              onClick={() => void handleModelChange('')}
                              className={cn(
                                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-zinc-800 disabled:opacity-50',
                                !activeModelDisplay.isSessionOverride ? 'bg-zinc-800/70 text-zinc-100' : 'text-zinc-300',
                              )}
                            >
                              <span className="min-w-0 flex-1 truncate">
                                {language === 'zh' ? '跟随 Bot 默认' : 'Follow Bot default'}
                              </span>
                              {!activeModelDisplay.isSessionOverride ? <Check className="size-3.5 shrink-0 text-emerald-400" /> : null}
                            </button>
                            {modelLoading ? (
                              <div className="flex items-center gap-2 px-2 py-3 text-xs text-zinc-500">
                                <Loader2 className="size-3.5 animate-spin" />
                                {language === 'zh' ? '正在加载模型…' : 'Loading models…'}
                              </div>
                            ) : modelOptions.length === 0 ? (
                              <div className="px-2 py-3 text-xs text-zinc-500">
                                {language === 'zh' ? '暂无可用模型' : 'No models available'}
                              </div>
                            ) : groupExecutionModelOptions(modelOptions).map((group) => (
                              <div key={group.providerId} className="mt-1 border-t border-zinc-800/70 pt-1 first:border-t-0">
                                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-zinc-600">
                                  {group.providerId}
                                </div>
                                {group.models.map((option) => {
                                  const selected = activeModelDisplay.isSessionOverride
                                    && (option.id === activeModelDisplay.activeModelId || option.modelId === activeModelDisplay.activeModelId)
                                  return (
                                    <button
                                      key={option.id}
                                      type="button"
                                      disabled={modelUpdating}
                                      onClick={() => void handleModelChange(option.id)}
                                      className={cn(
                                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-zinc-800 disabled:opacity-50',
                                        selected ? 'bg-zinc-800/70 text-zinc-100' : 'text-zinc-300',
                                      )}
                                    >
                                      <span className="min-w-0 flex-1 truncate">
                                        {option.label || option.modelId || option.id}
                                      </span>
                                      {selected ? <Check className="size-3.5 shrink-0 text-emerald-400" /> : null}
                                    </button>
                                  )
                                })}
                              </div>
                            ))}
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <span className="hidden rounded-md border border-zinc-800/40 bg-zinc-900/30 px-1.5 py-0.5 text-[10px] text-zinc-600 sm:inline-flex">
                        {t('agents.custom.chat.sendHint')}
                      </span>
                    {isBusy ? (
                      <Button type="button" variant="outline" onClick={handleStopStreaming} className="h-8 border-zinc-700 bg-zinc-950 text-zinc-200 hover:bg-zinc-900">
                        <Square className="mr-1 h-3.5 w-3.5" />
                        {t('agents.custom.chat.stop')}
                      </Button>
                    ) : (
                      <Button type="button" onClick={() => void handleSend()} disabled={chatBlocked || (!input.trim() && images.length === 0)} className="h-8 bg-zinc-100 text-zinc-950 hover:bg-zinc-200">
                        <Send className="mr-1 h-3.5 w-3.5" />
                        {t('agents.custom.chat.send')}
                      </Button>
                    )}
                    </div>
                  </div>
                </div>
              )}
            />
          </ChatComposerOverlay>
        </section>

        {filesDrawerOpen ? (
          <div className="absolute inset-0 z-30 flex justify-end">
            <button
              type="button"
              aria-label={language === 'zh' ? '关闭工作区文件' : 'Close workspace files'}
              onClick={() => setFilesDrawerOpen(false)}
              className="absolute inset-0 bg-black/50"
            />
            <div className="relative flex w-full max-w-xs flex-col border-l border-zinc-800 shadow-[0_0_40px_rgba(0,0,0,0.5)]">
              <AgentChatWorkspaceFiles
                summary={workdirSummary}
                files={workdirFiles}
                loading={workdirLoading}
                refreshing={workdirRefreshing}
                onRefresh={onRefreshWorkdir}
                onDownload={onDownloadWorkdirFile}
              />
            </div>
          </div>
        ) : null}
      </div>
  )
}

function AgentChatWorkspaceFiles({
  summary,
  files,
  loading,
  refreshing,
  onRefresh,
  onDownload,
}: {
  summary: AgentWorkdirSummary | null
  files: AgentWorkdirFileEntry[]
  loading: boolean
  refreshing: boolean
  onRefresh: () => Promise<void>
  onDownload: (relativePath: string) => Promise<void>
}) {
  const { language } = useTranslation()
  const downloadableFiles = files.filter((file) => file.type === 'file')
  const displayedFiles = downloadableFiles.slice(0, 12)
  const fileCount = summary?.totalFiles ?? downloadableFiles.length
  const title = language === 'zh' ? '工作区文件' : 'Workspace files'
  const emptyText = language === 'zh' ? '当前没有可下载文件' : 'No downloadable files yet'

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#070708]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <FolderOpen className="size-4 shrink-0 text-zinc-500" />
          <span className="truncate text-sm font-medium text-zinc-300">{title}</span>
          <span className="text-xs text-zinc-600">{fileCount}</span>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          title={language === 'zh' ? '刷新文件' : 'Refresh files'}
          disabled={refreshing}
          onClick={() => void onRefresh()}
          className="size-7 shrink-0 rounded-md text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-zinc-500">
            <Loader2 className="size-3.5 animate-spin" />
            {language === 'zh' ? '正在读取文件...' : 'Loading files...'}
          </div>
        ) : displayedFiles.length === 0 ? (
          <div className="px-2 py-4 text-xs leading-5 text-zinc-500">{emptyText}</div>
        ) : (
          <div className="space-y-1">
            {displayedFiles.map((file) => (
              <div key={file.path} className="group flex min-w-0 items-center gap-2 rounded-md px-2 py-2 hover:bg-zinc-900/60">
                <FileText className="size-3.5 shrink-0 text-zinc-600" />
                <span className="min-w-0 flex-1 truncate text-xs text-zinc-300" title={file.path}>{file.path}</span>
                <button
                  type="button"
                  title={language === 'zh' ? `下载 ${file.path}` : `Download ${file.path}`}
                  onClick={() => void onDownload(file.path)}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-zinc-600 opacity-0 transition-colors group-hover:opacity-100 hover:bg-zinc-800 hover:text-zinc-200 focus:opacity-100"
                >
                  <Download className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {downloadableFiles.length > displayedFiles.length ? (
        <div className="shrink-0 border-t border-zinc-800 px-3 py-2 text-[11px] text-zinc-600">
          {language === 'zh' ? `显示前 ${displayedFiles.length} 个文件` : `Showing first ${displayedFiles.length} files`}
        </div>
      ) : null}
    </div>
  )
}

function EmptyChatState({
  text,
  action,
}: {
  text: string
  action?: ReactNode
}) {
  return (
    <div className="border border-dashed border-zinc-800 bg-[#09090b] px-6 py-12 text-center">
      <p className="text-sm text-zinc-500">{text}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  )
}
