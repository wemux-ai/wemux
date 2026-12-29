// [INPUT]: Desktop Electron bridge, authenticated control-plane executor/agent APIs, and local worker status payloads.
// [OUTPUT]: Desktop local node auto-online helper, pairing decision helpers, primary Bot executor binding, and cache refresh.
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
  port?: number | null
  environment?: string | null
  reason?: string | null
  error?: string | null
  executorId?: string | null
}

export type DesktopLocalNodePairingDecision =
  | { action: 'unavailable'; reason: string }
  | { action: 'online'; executorId: string }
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
  if (executorId && (params.visibleExecutors ?? []).some((executor) => executor.executorId === executorId)) {
    return { action: 'online', executorId }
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
): Promise<boolean> => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const executors = await loadExecutors().catch(() => [])
    if (executors.some((executor) => executor.executorId === executorId && executor.status === 'online')) {
      return true
    }
    if (attempt < attempts - 1 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  return false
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
  skipped?: boolean
  error?: string
}

export const ensureDesktopLocalNodeOnline = async (): Promise<EnsureDesktopLocalNodeResult> => {
  if (!isDesktopNativeClient()) {
    return { ok: false, skipped: true }
  }
  const ensured = await invokeNativeShell<DesktopLocalWorkerStatus>('ensure_local_worker')
  if (!ensured) {
    return { ok: false, error: 'local worker unavailable' }
  }
  const visibleExecutors = (await api.listExecutors().catch(() => ({ executors: [] }))).executors
  const decision = resolveDesktopLocalNodePairingDecision({ status: ensured, visibleExecutors })
  if (decision.action === 'unavailable') {
    return { ok: false, error: decision.reason }
  }

  let executorId = decision.action === 'online' ? decision.executorId : ''
  if (decision.action === 'pair') {
    const pairing = await api.createExecutorPairingCode({ visibility: 'private' })
    const paired = await invokeNativeShell<{ ok?: boolean; executorId?: string; error?: string }>('pair_local_worker', {
      pairingCode: pairing.pairingCode.pairingCode,
    })
    if (!paired?.ok || !paired.executorId?.trim()) {
      return { ok: false, error: paired?.error || 'pair local worker failed' }
    }
    executorId = paired.executorId.trim()
  }

  await waitForOnlineExecutor(executorId, async () => (await api.listExecutors()).executors)
  const boundBotId = await bindPrimaryBotToExecutor(executorId).catch(() => '')
  refreshLocalNodeCaches()
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DESKTOP_LOCAL_NODE_ONLINE_EVENT, {
      detail: { executorId, boundBotId: boundBotId || undefined },
    }))
  }
  return { ok: true, executorId, boundBotId: boundBotId || undefined }
}
