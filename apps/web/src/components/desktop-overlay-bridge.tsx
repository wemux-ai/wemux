// [INPUT]: AppState main-chat sessions, Bot catalog, language, and the desktop preload overlay bridge.
// [OUTPUT]: Headless bridge that publishes sanitized Bot snapshots to the macOS overlays and executes open-chat/stop-bot commands through existing web entries.
// [POS]: Mounted once inside AppProvider; no UI. Catalog fetch runs only for an authenticated desktop overlay bridge.
// [PROTOCOL]: Keep overlay snapshot fields limited to id/name/status/updatedAt/canStop/locale plus the opaque stopTargetKey consumed by main; never send messages, prompts, titles, paths, tokens, or raw session ids. Stop execution validates deadline, clicked target key, and current state before calling the API, and never retries a consumed command id.

import { useEffect, useRef, useState } from 'react'
import { AGENT_SIDEBAR_REFRESH_EVENT } from '../lib/agent-sidebar-store'
import { api } from '../lib/api'
import { useApp } from '../lib/app-provider'
import {
  buildDesktopOverlaySnapshot,
  resolveDesktopOverlayCommand,
} from '../lib/desktop-overlay-bridge'
import { useTranslation } from '../lib/i18n/react'
import { getDesktopOverlayBridge } from '../lib/native-client'
import { loadAvailableAgentsCatalog, type AvailableAgentsCatalog } from '../lib/use-available-agents'
import { shouldFetchDesktopOverlayAgents } from '../lib/desktop-overlay-agents'

export function DesktopOverlayBridge({ openMainChat }: { openMainChat: (botId: string) => void }) {
  const { state, setState } = useApp()
  const { language } = useTranslation()
  const [catalog, setCatalog] = useState<AvailableAgentsCatalog>({
    agents: [],
    primaryAgentId: undefined,
  })
  const stateRef = useRef(state)
  stateRef.current = state
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  const lastSnapshotRef = useRef('')
  const seenStopCommandIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      if (!shouldFetchDesktopOverlayAgents()) {
        return
      }
      void loadAvailableAgentsCatalog()
        .then((next) => {
          if (!cancelled) setCatalog(next)
        })
        .catch(() => {})
    }
    refresh()
    window.addEventListener(AGENT_SIDEBAR_REFRESH_EVENT, refresh)
    window.addEventListener('wemux:auth-changed', refresh)
    return () => {
      cancelled = true
      window.removeEventListener(AGENT_SIDEBAR_REFRESH_EVENT, refresh)
      window.removeEventListener('wemux:auth-changed', refresh)
    }
  }, [])

  useEffect(() => {
    const bridge = getDesktopOverlayBridge()
    if (!bridge || typeof bridge.publishSnapshot !== 'function') return
    const snapshot = buildDesktopOverlaySnapshot({
      locale: language,
      agents: catalog.agents,
      primaryAgentId: catalog.primaryAgentId,
      mainChatSessions: state.mainChatSessions,
      selectedMainChatSessionId: state.selectedMainChatSessionId,
    })
    const serialized = JSON.stringify(snapshot)
    if (serialized === lastSnapshotRef.current) return
    lastSnapshotRef.current = serialized
    bridge.publishSnapshot(snapshot)
  }, [catalog, language, state.mainChatSessions, state.selectedMainChatSessionId])

  useEffect(() => {
    const bridge = getDesktopOverlayBridge()
    if (!bridge || typeof bridge.onCommand !== 'function') return
    return bridge.onCommand(async (command) => {
      const resolved = resolveDesktopOverlayCommand(command, {
        mainChatSessions: stateRef.current.mainChatSessions,
        primaryAgentId: catalogRef.current.primaryAgentId,
        selectedMainChatSessionId: stateRef.current.selectedMainChatSessionId,
        nowMs: Date.now(),
        seenCommandIds: seenStopCommandIdsRef.current,
      })
      if (!resolved.ok) return { ok: false, error: resolved.error }
      if (resolved.action === 'open-chat') {
        openMainChat(resolved.botId)
        return { ok: true }
      }
      try {
        // Once this request is issued it cannot be revoked by a later expiry,
        // timeout, or duplicate. The resolver rejects those before reaching here.
        const response = await api.stopMainChatSession(resolved.sessionId)
        setState(response.state)
        return { ok: true }
      } catch {
        return { ok: false, error: 'stop_failed' }
      }
    })
  }, [openMainChat, setState])

  return null
}
