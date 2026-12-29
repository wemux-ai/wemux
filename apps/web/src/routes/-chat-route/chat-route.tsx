/**
 * [INPUT]: Main-chat controller state, workspace group-chat state, persisted target preference, and right-sidebar preferences.
 * [OUTPUT]: Agent Chat page (with resizable/collapsible Orca-style right sidebar on Agent chat); supports ?agentId=&sessionId= deep links from sidebar Bot list.
 * [POS]: Direct Agent and workspace group conversations; task assignment remains Agent-only.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from '@tanstack/react-router'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { setMobileBottomNavHidden, setMobileSiteHeaderHidden } from '../../lib/mobile-bottom-nav'
import { setChatTotalUnread } from '../../lib/chat-unread-store'
import { useSidebar } from '../../components/ui/sidebar'
import { cn } from '../../lib/utils'
import { useTranslation } from '../../lib/i18n/react'
import { setAgentLaunchHandler, setDmLaunchHandler } from '../../lib/dm-launch'
import { ChatConfigDialog } from './chat-config-dialog'
import { ChatMainPanel } from './chat-main-panel'
import { ChatSessionSidebar } from './chat-session-sidebar'
import { ChatTargetSidebar } from './chat-target-sidebar'
import { DmChatPanel } from './dm-chat-panel'
import { SessionForwardDialog } from './session-forward-dialog'
import { SessionShareDialog } from './session-share-dialog'
import { useChatRouteController } from './use-chat-route-controller'
import { useDmChatState } from './use-dm-chat-state'
import { useWorkspaceGroupChatState, WorkspaceGroupMainPanel } from './workspace-group-chat-panel'
import { resolveAvailableChatAgentId } from './chat-route-helpers'
import { ChatRightSidebar } from './chat-right-sidebar/chat-right-sidebar'
import {
  readChatRightSidebarPreferences,
  writeChatRightSidebarPreferences,
  type ChatRightSidebarPreferences,
  type ChatRightSidebarTab,
} from './chat-right-sidebar/preferences'
import { consumeSelectedAgentId, setSelectedAgentId } from '../../lib/agent-sidebar-store'
import {
  readWorkspaceGroupChatPreferences,
  setPersistedWorkspaceGroupChatTarget,
  writeWorkspaceGroupChatPreferences,
} from './workspace-group-chat-preferences'

const MOBILE_CHAT_DETAIL_HISTORY_KEY = '__wemuxChatMobileDetail'

const isMobileChatDetailState = (state: unknown) => {
  if (!state || typeof state !== 'object') {
    return false
  }

  return (state as Record<string, unknown>)[MOBILE_CHAT_DETAIL_HISTORY_KEY] === true
}

export function ChatRoutePage() {
  const { language } = useTranslation()
  const { isMobile } = useSidebar()
  const controller = useChatRouteController({ language })
  const groupState = useWorkspaceGroupChatState(language)
  const dmState = useDmChatState({ language })
  const persistedGroupChatPreferences = readWorkspaceGroupChatPreferences()
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list')
  // An explicit ?agentId=/?sessionId= link is authoritative for the first Bot sync pass.
  // Multiplying the generic agent sync on that same commit raced legacy ?sessionId= selection
  // and could bounce the user back to the default session.
  const explicitRouteTargetPendingRef = useRef(false)
  const [selectedTarget, setSelectedTarget] = useState<{ kind: 'agent' | 'group' | 'dm'; id: string }>({
    kind: persistedGroupChatPreferences.selectedTarget?.kind || 'agent',
    id: persistedGroupChatPreferences.selectedTarget?.id || controller.selectedChatAgent?.id || '',
  })
  const [rightSidebarPreferences, setRightSidebarPreferences] = useState<ChatRightSidebarPreferences>(
    () => readChatRightSidebarPreferences(),
  )
  const updateRightSidebarPreferences = useCallback((
    update: (current: ChatRightSidebarPreferences) => ChatRightSidebarPreferences,
  ) => {
    setRightSidebarPreferences((current) => {
      const next = update(current)
      writeChatRightSidebarPreferences(next)
      return next
    })
  }, [])
  const handleToggleRightSidebar = useCallback(() => {
    updateRightSidebarPreferences((current) => ({ ...current, open: !current.open }))
  }, [updateRightSidebarPreferences])
  const handleOpenRightSidebar = useCallback(() => {
    updateRightSidebarPreferences((current) => ({ ...current, open: true }))
  }, [updateRightSidebarPreferences])
  const handleCloseRightSidebar = useCallback(() => {
    updateRightSidebarPreferences((current) => ({ ...current, open: false }))
  }, [updateRightSidebarPreferences])
  const handleRightSidebarTabChange = useCallback((tab: ChatRightSidebarTab) => {
    updateRightSidebarPreferences((current) => ({ ...current, activeTab: tab }))
  }, [updateRightSidebarPreferences])

  // 聊天未读总量（DM + 主对话 + 群聊会话）发布给全局侧边栏 /chat 红点；
  // 聚焦查看会话即清零（各未读 hook 的 markRead 承担），离开页面保留最后值。
  const totalChatUnread = useMemo(() => (
    Object.values(dmState.unreadByConversationId).reduce((sum, count) => sum + count, 0)
    + Object.values(controller.mainChatUnread).reduce((sum, count) => sum + count, 0)
    + Object.values(groupState.unreadCountByGroupId).reduce((sum, count) => sum + count, 0)
  ), [controller.mainChatUnread, dmState.unreadByConversationId, groupState.unreadCountByGroupId])
  useEffect(() => {
    setChatTotalUnread(totalChatUnread)
  }, [totalChatUnread])

  // 从提醒/推送/侧边栏进入：?groupChat= 群聊、?dmPeer= 私聊、?agentId= Bot 长期对话、?sessionId= 指定会话（一次性，随后清理 URL）。
  const location = useLocation()
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const groupId = params.get('groupChat')
    const dmPeerId = params.get('dmPeer')
    const agentId = params.get('agentId')?.trim() || ''
    const sessionId = params.get('sessionId')?.trim() || ''
    if (!groupId && !dmPeerId && !agentId && !sessionId) {
      return
    }

    if (groupId) {
      groupState.setSelectedGroupId(groupId)
      setSelectedTarget({ kind: 'group', id: groupId })
    } else if (dmPeerId) {
      dmState.selectPeer(dmPeerId)
      setSelectedTarget({ kind: 'dm', id: dmPeerId })
      if (isMobile) {
        openMobileDetail()
      }
    } else {
      const targetSession = sessionId
        ? controller.mainChatSessions.find((session) => session.id === sessionId)
        : undefined
      const targetAgentId = agentId || targetSession?.customAgentId?.trim() || ''
      if (targetAgentId) {
        explicitRouteTargetPendingRef.current = true
        setSelectedAgentId(targetAgentId)
        setSelectedTarget({ kind: 'agent', id: targetAgentId })
      }
      if (targetSession) {
        void controller.handleSelectSession(targetSession.id)
        if (isMobile) {
          openMobileDetail()
        }
      } else if (agentId) {
        void controller.handleSelectChatAgent(agentId)
        if (isMobile) {
          openMobileDetail()
        }
      }
    }

    window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [controller, dmState, groupState, isMobile, location.search])

  // 侧边栏 openBotChat 会写入 selectedAgentId；URL 无 group/dm/agent/session 时，用它切到对应 Bot。
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('groupChat') || params.get('dmPeer') || params.get('agentId') || params.get('sessionId')) return
    const storedAgentId = consumeSelectedAgentId().trim()
    if (!storedAgentId) return
    if (selectedTarget.kind === 'agent' && selectedTarget.id === storedAgentId) return
    if (controller.busy || controller.isStreaming) return
    setSelectedTarget({ kind: 'agent', id: storedAgentId })
    void controller.handleSelectChatAgent(storedAgentId)
    // 仅在首屏引导一次，避免覆盖用户之后在页内切换的目标。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isGroupTarget = selectedTarget.kind === 'group'
  const isDmTarget = selectedTarget.kind === 'dm'
  const isAgentChatTarget = !isGroupTarget && !isDmTarget
  const rightSidebarOpen = isAgentChatTarget && rightSidebarPreferences.open
  const selectedChatAgentId = controller.selectedChatAgent?.id || ''
  const resolvedAgentTargetId = resolveAvailableChatAgentId(
    selectedTarget.kind === 'agent' ? selectedTarget.id : '',
    controller.chatAgents.map((agent) => agent.id),
    selectedChatAgentId,
  )

  const handleStartDm = async (userId: string) => {
    const conversationId = await dmState.startDm(userId, groupState.selectedWorkspaceId)
    if (conversationId) {
      // DM 选中态 id 为 peerUserId（左栏按私聊对象聚合）。
      setSelectedTarget({ kind: 'dm', id: userId })
      // 从群设置发起私聊后关闭弹窗并（移动端）切到对话详情。
      groupState.setSettingsOpen(false)
      if (isMobile) {
        openMobileDetail()
      }
    }
    return conversationId
  }

  // 悬浮用户卡片「聊天」按钮 → 本页 DM 消费方（卸载时注销）。
  useEffect(() => {
    setDmLaunchHandler((targetUserId) => {
      void handleStartDm(targetUserId)
    })
    return () => setDmLaunchHandler(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dmState, groupState, isMobile])

  // Agent 卡片「聊天」→ 切换到该 Agent 的主对话（卸载时注销）。
  useEffect(() => {
    setAgentLaunchHandler((agentId) => {
      setSelectedTarget({ kind: 'agent', id: agentId })
      void controller.handleSelectChatAgent(agentId)
      if (isMobile) {
        openMobileDetail()
      }
    })
    return () => setAgentLaunchHandler(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, isMobile])

  const handleSelectTarget = (target: { kind: 'agent' | 'group' | 'dm'; id: string }) => {
    if (target.kind === 'agent') {
      if (controller.busy || controller.isStreaming) return
      setSelectedTarget(target)
      void controller.handleSelectChatAgent(target.id)
      if (isMobile) {
        openMobileDetail()
      }
      return
    }

    if (target.kind === 'dm') {
      setSelectedTarget(target)
      dmState.selectPeer(target.id)
      if (isMobile) {
        openMobileDetail()
      }
      return
    }

    setSelectedTarget(target)
    groupState.setSelectedGroupId(target.id)
  }

  const openMobileDetail = useCallback(() => {
    setMobileView('detail')
  }, [])

  const handleBackToList = useCallback(() => {
    if (isMobileChatDetailState(window.history.state)) {
      window.history.back()
      return
    }

    setMobileView('list')
  }, [])

  useEffect(() => {
    if (selectedTarget.kind !== 'group' || !groupState.selectedGroupId) return
    if (selectedTarget.id === groupState.selectedGroupId) return
    setSelectedTarget({ kind: 'group', id: groupState.selectedGroupId })
  }, [groupState.selectedGroupId, selectedTarget])

  // 刷新页面后恢复 DM 选中态（agent/group 各有对应 effect，DM 补上）。
  // 选中态 id 为 peerUserId；selectPeer 幂等（已在默认会话则跳过，否则切到置顶/最近），
  // 依赖 dmConversations 保证私聊列表异步加载完成后重试一次。
  useEffect(() => {
    if (selectedTarget.kind !== 'dm' || !selectedTarget.id) return
    dmState.selectPeer(selectedTarget.id)
  }, [dmState, dmState.dmConversations, selectedTarget.kind, selectedTarget.id])

  useEffect(() => {
    if (selectedTarget.kind !== 'agent' || !resolvedAgentTargetId) return
    if (explicitRouteTargetPendingRef.current) {
      explicitRouteTargetPendingRef.current = false
      return
    }

    if (selectedTarget.id !== resolvedAgentTargetId) {
      setSelectedTarget({ kind: 'agent', id: resolvedAgentTargetId })
      return
    }

    if (resolvedAgentTargetId === selectedChatAgentId) return
    void controller.handleSelectChatAgent(resolvedAgentTargetId)
  }, [controller.handleSelectChatAgent, resolvedAgentTargetId, selectedChatAgentId, selectedTarget.id, selectedTarget.kind])

  useEffect(() => {
    const nextPreferences = setPersistedWorkspaceGroupChatTarget(
      readWorkspaceGroupChatPreferences(),
      selectedTarget,
    )
    writeWorkspaceGroupChatPreferences(nextPreferences)
  }, [selectedTarget])

  useEffect(() => {
    if (!isMobile) {
      setMobileView('detail')
      return
    }

    const handlePopState = (event: PopStateEvent) => {
      setMobileView(isMobileChatDetailState(event.state) ? 'detail' : 'list')
    }

    setMobileView(isMobileChatDetailState(window.history.state) ? 'detail' : 'list')
    window.addEventListener('popstate', handlePopState)

    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [isMobile])

  useEffect(() => {
    if (!isMobile || mobileView !== 'detail' || isMobileChatDetailState(window.history.state)) {
      return
    }

    const currentState = window.history.state
    const nextState = currentState && typeof currentState === 'object'
      ? { ...currentState, [MOBILE_CHAT_DETAIL_HISTORY_KEY]: true }
      : { [MOBILE_CHAT_DETAIL_HISTORY_KEY]: true }

    window.history.pushState(nextState, '', window.location.href)
  }, [isMobile, mobileView])

  useEffect(() => {
    const hidden = isMobile && mobileView === 'detail'
    setMobileBottomNavHidden(hidden)
    setMobileSiteHeaderHidden(hidden)

    return () => {
      setMobileBottomNavHidden(false)
      setMobileSiteHeaderHidden(false)
    }
  }, [isMobile, mobileView])

  const desktopSessionSidebar = (
    <ChatSessionSidebar
      controller={controller}
      groupState={groupState}
      dmState={dmState}
      selectedTarget={selectedTarget}
      language={language}
      isMobile={false}
    />
  )
  const mobileSessionSidebar = (
    <ChatSessionSidebar
      controller={controller}
      groupState={groupState}
      dmState={dmState}
      selectedTarget={selectedTarget}
      language={language}
      isMobile
      onSelectSession={openMobileDetail}
    />
  )
  const mainPanel = isGroupTarget
    ? (
        <WorkspaceGroupMainPanel
          groupState={groupState}
          language={language}
          isMobile={isMobile}
          onBackToList={isMobile ? handleBackToList : undefined}
          onStartDm={handleStartDm}
        />
      )
    : isDmTarget
      ? (
          <DmChatPanel
            dmState={dmState}
            language={language}
            isMobile={isMobile}
            onBackToList={isMobile ? handleBackToList : undefined}
          />
        )
      : (
          <ChatMainPanel
            controller={controller}
            isMobile={isMobile}
            language={language}
            onBackToList={isMobile ? handleBackToList : undefined}
            rightSidebarOpen={rightSidebarOpen}
            onToggleRightSidebar={handleToggleRightSidebar}
            onOpenRightSidebar={handleOpenRightSidebar}
          />
        )

  return (
    <div className="flex h-full min-h-full flex-col bg-[#050505] text-zinc-100">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {isMobile ? (
          mobileView === 'list' ? (
            <div className={cn(
              'grid h-full min-h-0 flex-1 overflow-hidden',
              !isGroupTarget ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)]',
            )}
            >
              <ChatTargetSidebar
                controller={controller}
                groupState={groupState}
                dmState={dmState}
                language={language}
                selectedTarget={selectedTarget}
                onSelectTarget={handleSelectTarget}
              />
              {!isGroupTarget ? null : mobileSessionSidebar}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-hidden">
              {mainPanel}
            </div>
          )
        ) : (
          <Group
            id="main-chat-columns"
            orientation="horizontal"
            className={cn('min-h-0 flex-1')}
            onLayoutChanged={(layout) => {
              const widthPercent = layout.mainChatRightSidebar
              if (typeof widthPercent === 'number' && widthPercent > 0) {
                updateRightSidebarPreferences((current) => (
                  Math.abs(current.widthPercent - widthPercent) < 0.2
                    ? current
                    : { ...current, widthPercent: Math.round(widthPercent * 10) / 10 }
                ))
              }
            }}
          >
            <Panel id="mainChatTargets" defaultSize="20%" minSize="220px" maxSize="320px">
              <ChatTargetSidebar
                controller={controller}
                groupState={groupState}
                dmState={dmState}
                language={language}
                selectedTarget={selectedTarget}
                onSelectTarget={handleSelectTarget}
              />
            </Panel>
            <Separator className="group relative flex w-1 items-center justify-center px-0 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0">
              <div className="h-full w-px bg-zinc-900 transition-colors group-hover:bg-zinc-700 group-focus:bg-zinc-700 group-focus-visible:bg-zinc-700" />
            </Separator>
            {isGroupTarget ? (
              <Panel id="mainChatSessions" defaultSize="20%" minSize="220px" maxSize="340px">
                {desktopSessionSidebar}
              </Panel>
            ) : null}
            {isGroupTarget ? (
              <Separator className="group relative flex w-1 items-center justify-center px-0 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0">
                <div className="h-full w-px bg-zinc-900 transition-colors group-hover:bg-zinc-700 group-focus:bg-zinc-700 group-focus-visible:bg-zinc-700" />
              </Separator>
            ) : null}
            <Panel
              id="mainChatDetail"
              defaultSize={rightSidebarOpen ? (isGroupTarget ? '48%' : '54%') : (isGroupTarget ? '60%' : '80%')}
              minSize="440px"
            >
              {mainPanel}
            </Panel>
            {rightSidebarOpen ? (
              <>
                <Separator className="group relative flex w-1 items-center justify-center px-0 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0">
                  <div className="h-full w-px bg-zinc-900 transition-colors group-hover:bg-zinc-700 group-focus:bg-zinc-700 group-focus-visible:bg-zinc-700" />
                </Separator>
                <Panel
                  id="mainChatRightSidebar"
                  defaultSize={`${rightSidebarPreferences.widthPercent}%`}
                  minSize="300px"
                  maxSize="560px"
                >
                  <ChatRightSidebar
                    controller={controller}
                    language={language}
                    activeTab={rightSidebarPreferences.activeTab}
                    onActiveTabChange={handleRightSidebarTabChange}
                    onClose={handleCloseRightSidebar}
                  />
                </Panel>
              </>
            ) : null}
          </Group>
        )}
      </div>

      {isMobile && rightSidebarOpen ? (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
          <button
            type="button"
            aria-label="Close right sidebar"
            className="absolute inset-0 bg-black/60"
            onClick={handleCloseRightSidebar}
          />
          <div className="relative z-10 flex h-full w-[min(92vw,380px)] border-l border-zinc-900 bg-[#09090b] shadow-2xl">
            <ChatRightSidebar
              controller={controller}
              language={language}
              activeTab={rightSidebarPreferences.activeTab}
              onActiveTabChange={handleRightSidebarTabChange}
              onClose={handleCloseRightSidebar}
            />
          </div>
        </div>
      ) : null}

      {!isGroupTarget && !isDmTarget ? <ChatConfigDialog controller={controller} language={language} /> : null}
      <SessionForwardDialog language={language} shareActions={controller.shareActions} />
      <SessionShareDialog language={language} shareActions={controller.shareActions} />
    </div>
  )
}
