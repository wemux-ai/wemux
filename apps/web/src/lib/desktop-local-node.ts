// [INPUT]: Desktop Electron bridge, authenticated control-plane executor/agent APIs, and local worker status payloads.
// [OUTPUT]: Desktop local node auto-online helper (first-run install + repair when ensure reports not_installed/start_failed; pairing code only, origin stays main-bound; never revives a manual stop), pairing decision helpers, primary Bot executor binding, and cache refresh.
// [POS]: Web-side authenticated bootstrap that turns the Mac running the desktop client into an online local executor node.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { readCustomAgentConfig, resolvePrimaryAgentId, writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, ExecutorRecord } from '@shared/types'
import { api } from './api'
import type { AgentUpdatePayload } from './api/types'
import { invalidateAvailableAgentsCache } from './use-available-agents'
import { notifyAgentSidebarRefresh } from './custom-agent/helpers'
import { invokeNativeShell, isDesktopNativeClient } from './native-client'
import { queryClient } from './query-client'
import { workspaceQueryKeys } from './workspace-query-keys'

export const DESKTOP_LOCAL_NODE_ONLINE_EVENT = 'wemux:desktop-local-node-online'

export type DesktopLocalWorkerStatus = {
  running?: boolean
  online?: boolean
  paired?: boolean
  stoppedByUser?: boolean
  port?: number | null
  environment?: string | null
  reason?: string | null
  error?: string | null
  executorId?: string | null
}

export type DesktopLocalNodePairingDecision =
  | { action: 'unavailable'; reason: string }
  | { action: 'online'; executorId: string }
  | { action: 'wait'; executorId: string }
  | { action: 'pair' }

export const resolveDesktopLocalNodePairingDecision = (params: {
  status?: DesktopLocalWorkerStatus | null
  visibleExecutors?: ReadonlyArray<Pick<ExecutorRecord, 'executorId' | 'status'>>
}): DesktopLocalNodePairingDecision => {
  const status = params.status
  if (!status?.running) {
    return {
      action: 'unavailable',
      reason: status?.error || status?.reason || 'local_worker_unavailable',
    }
  }
  const executorId = typeof status.executorId === 'string' ? status.executorId.trim() : ''
  const existing = executorId
    ? (params.visibleExecutors ?? []).find((executor) => executor.executorId === executorId)
    : undefined
  if (existing) {
    return existing.status === 'online'
      ? { action: 'online', executorId }
      : { action: 'wait', executorId }
  }
  return { action: 'pair' }
}

export const shouldBindPrimaryBotDefaultExecutor = (agent: AgentRecord | null | undefined) => {
  if (!agent) {
    return false
  }
  if (agent.type.trim().toLowerCase() === 'main') {
    return false
  }
  return !readCustomAgentConfig(agent.config).defaultExecutorId.trim()
}

export const buildPrimaryBotDefaultExecutorPayload = (
  agent: AgentRecord,
  executorId: string,
): AgentUpdatePayload => {
  const profile = readCustomAgentConfig(agent.config)
  return {
    name: agent.name,
    type: agent.type,
    ...(agent.endpoint ? { endpoint: agent.endpoint } : {}),
    config: writeCustomAgentConfig(agent.config, {
      ...profile,
      defaultExecutorId: executorId,
    }),
  }
}

const waitForOnlineExecutor = async (
  executorId: string,
  loadExecutors: () => Promise<ExecutorRecord[]>,
  attempts = 20,
  delayMs = 500,
): Promise<{ online: boolean; listUnavailable: boolean }> => {
  let observedExecutorList = false
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const executors = await loadExecutors()
      observedExecutorList = true
      if (executors.some((executor) => executor.executorId === executorId && executor.status === 'online')) {
        return { online: true, listUnavailable: false }
      }
    } catch {
      // A failed list read is not evidence the node is offline; keep retrying below.
    }
    if (attempt < attempts - 1 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  return { online: false, listUnavailable: !observedExecutorList }
}

const refreshLocalNodeCaches = () => {
  invalidateAvailableAgentsCache()
  notifyAgentSidebarRefresh()
  void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.executors() })
}

const bindPrimaryBotToExecutor = async (executorId: string): Promise<string> => {
  const catalog = await api.listAgents()
  const primaryAgentId = catalog.primaryAgentId?.trim()
    || resolvePrimaryAgentId(catalog.agents)
  const primaryAgent = catalog.agents.find((agent) => agent.id === primaryAgentId) ?? null
  if (!primaryAgent || !shouldBindPrimaryBotDefaultExecutor(primaryAgent)) {
    return ''
  }
  await api.updateAgent(primaryAgent.id, buildPrimaryBotDefaultExecutorPayload(primaryAgent, executorId))
  refreshLocalNodeCaches()
  return primaryAgent.id
}

export type EnsureDesktopLocalNodeResult = {
  ok: boolean
  executorId?: string
  boundBotId?: string
  online?: boolean
  skipped?: boolean
  retryable?: boolean
  error?: string
  bindError?: string
}

/** Offline reasons that the official first-run installer can repair (never a manual stop). */
const INSTALL_REPAIRABLE_REASONS = new Set(['not_installed', 'start_failed'])
const INSTALL_BLOCKED_REASONS = new Set(['stopped_by_user', 'draining_exit_protection', 'stale_session', 'scope_mismatch'])

export const ensureDesktopLocalNodeOnline = async (options: {
  waitAttempts?: number
  waitDelayMs?: number
  /** Force the installer path even when a (broken) install still exists, e.g. the "reinstall local node" repair action. */
  forceInstall?: boolean
} = {}): Promise<EnsureDesktopLocalNodeResult> => {
  if (!isDesktopNativeClient()) {
    return { ok: false, skipped: true }
  }
  let ensured = await invokeNativeShell<DesktopLocalWorkerStatus>('ensure_local_worker')
  if (!ensured) {
    return { ok: false, error: 'local worker unavailable' }
  }

  let installedExecutorId = ''
  if (!ensured.running) {
    const reasonRepairable = typeof ensured.reason === 'string' && INSTALL_REPAIRABLE_REASONS.has(ensured.reason)
    const blocked = ensured.stoppedByUser === true
      || INSTALL_BLOCKED_REASONS.has(String(ensured.reason || ''))
    const shouldInstall = !blocked && (reasonRepairable || options.forceInstall === true)
    if (!shouldInstall) {
      return { ok: false, error: ensured.error || ensured.reason || 'local worker unavailable' }
    }
    // Not installed, or a registered install that failed to start on its own:
    // install/repair the official worker with a one-time private code. The
    // main process binds the installer origin to its own configured control
    // plane; the renderer never supplies a URL.
    const pairing = await api.createExecutorPairingCode({ visibility: 'private' })
    const installed = await invokeNativeShell<{ ok?: boolean; executorId?: string; error?: string }>('install_local_worker', {
      pairingCode: pairing.pairingCode.pairingCode,
    })
    if (!installed?.ok) {
      return { ok: false, error: installed?.error || 'local worker install failed' }
    }
    installedExecutorId = typeof installed.executorId === 'string' ? installed.executorId.trim() : ''
    refreshLocalNodeCaches()
    ensured = await invokeNativeShell<DesktopLocalWorkerStatus>('ensure_local_worker')
    if (!ensured?.running) {
      return { ok: false, error: ensured?.error || ensured?.reason || 'local worker unavailable after install' }
    }
  }

  const executorList = await api.listExecutors()
    .then((response) => ({ ok: true as const, executors: response.executors }))
    .catch(() => ({ ok: false as const }))
  const knownExecutorId = installedExecutorId
    || (typeof ensured.executorId === 'string' ? ensured.executorId.trim() : '')
  if (!executorList.ok && (knownExecutorId || ensured.paired)) {
    // Keep the existing binding when executor visibility cannot be read.
    // Re-pairing here would mint a new code and replace a healthy paired node.
    return {
      ok: false,
      ...(knownExecutorId ? { executorId: knownExecutorId } : {}),
      online: false,
      retryable: true,
      error: 'executor_list_unavailable',
    }
  }
  const visibleExecutors = executorList.ok ? executorList.executors : []
  const decision = resolveDesktopLocalNodePairingDecision({ status: ensured, visibleExecutors })
  if (decision.action === 'unavailable') {
    return { ok: false, error: decision.reason }
  }

  let executorId = decision.action === 'pair' ? '' : decision.executorId
  let alreadyOnline = decision.action === 'online'
  if (installedExecutorId) {
    executorId = installedExecutorId
    alreadyOnline = false
  } else if (decision.action === 'pair') {
    const pairing = await api.createExecutorPairingCode({ visibility: 'private' })
    const paired = await invokeNativeShell<{ ok?: boolean; executorId?: string; error?: string }>('pair_local_worker', {
      pairingCode: pairing.pairingCode.pairingCode,
    })
    if (!paired?.ok || !paired.executorId?.trim()) {
      return { ok: false, error: paired?.error || 'pair local worker failed' }
    }
    executorId = paired.executorId.trim()
  }

  let online = alreadyOnline
  let listUnavailable = false
  if (!alreadyOnline) {
    const waitResult = await waitForOnlineExecutor(
      executorId,
      async () => (await api.listExecutors()).executors,
      options.waitAttempts,
      options.waitDelayMs,
    )
    online = waitResult.online
    listUnavailable = waitResult.listUnavailable
  }
  if (!online) {
    return {
      ok: false,
      executorId,
      online: false,
      ...(listUnavailable ? { retryable: true } : {}),
      error: listUnavailable ? 'executor_list_unavailable' : 'local_node_offline',
    }
  }

  let boundBotId = ''
  try {
    boundBotId = await bindPrimaryBotToExecutor(executorId)
  } catch (error) {
    return {
      ok: false,
      executorId,
      online: true,
      error: 'primary_bot_bind_failed',
      ...(error instanceof Error ? { bindError: error.message } : {}),
    }
  }
  refreshLocalNodeCaches()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DESKTOP_LOCAL_NODE_ONLINE_EVENT, {
      detail: { executorId, boundBotId: boundBotId || undefined },
    }))
  }
  return { ok: true, executorId, online: true, boundBotId: boundBotId || undefined }
}
