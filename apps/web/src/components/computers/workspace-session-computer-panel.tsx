// [INPUT]: Bound BOT id/name, workspace session id/busy state, /api/bots/:botId/computer summary, owner events WS (overlay+lease), and pending approvals.
// [OUTPUT]: Compact restrained dark workspace-chat Computer strip with online/approval/bound-BOT state, local Agent/lease/overlay status, approval actions, takeover, and remote console link.
// [POS]: Workspace session chat surface for P2 Computer binding visibility; reuses existing computer APIs/events hooks without local execution logic.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/AGENTS.md.

import { useCallback, useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Bot, ExternalLink, LoaderCircle, Monitor } from 'lucide-react'
import type {
  BotComputerBindingSummary,
  ComputerApprovalRequestRecord,
  ComputerApprovalStatus,
  LeaseStateDto,
} from '@shared/types'
import { api } from '../../lib/api'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { readErrorMessage } from './computer-desktop-protocol'
import { getComputerApprovalLabelKey } from './computers-page-model'
import { useComputerEvents, type ComputerOverlayState } from './use-computer-events'

export type WorkspaceSessionComputerAgentStatus =
  | 'controlling'
  | 'waiting_approval'
  | 'human_controlled'
  | 'running'
  | 'idle'

export interface WorkspaceSessionComputerPanelModel {
  computerId: string
  computerName: string
  platform: string
  online: boolean
  approvalStatus: ComputerApprovalStatus
  approvalLabelKey: string
  allowAgentControl: boolean
  boundBotLabel: string
  agentStatus: WorkspaceSessionComputerAgentStatus
  agentStatusHolder?: string
  leaseHolderKind?: 'human' | 'bot'
  leaseHolderName?: string
  canTakeover: boolean
  relevantApproval: ComputerApprovalRequestRecord | null
  overlayState: ComputerOverlayState['state']
  overlayTyping: boolean
  connected: boolean
}

const INITIAL_OVERLAY: ComputerOverlayState = {
  cursor: null,
  ripples: [],
  typing: null,
  state: 'idle',
  activeActor: null,
}

export const deriveWorkspaceSessionComputerPanelModel = (params: {
  botId?: string
  botName?: string
  workspaceSessionId?: string
  sessionBusy?: boolean
  summary: BotComputerBindingSummary | null
  lease: LeaseStateDto | null
  overlay?: ComputerOverlayState
  pendingApprovals?: ComputerApprovalRequestRecord[]
  connected?: boolean
}): WorkspaceSessionComputerPanelModel | null => {
  const computer = params.summary?.bound && params.summary.computer ? params.summary.computer : null
  if (!computer) {
    return null
  }
  const overlay = params.overlay ?? INITIAL_OVERLAY
  const pendingApprovals = params.pendingApprovals ?? []
  const workspaceSessionId = params.workspaceSessionId?.trim() || ''
  const botId = params.botId?.trim() || params.summary?.binding?.botId?.trim() || ''
  const boundBotLabel = params.botName?.trim() || params.summary?.binding?.botId?.trim() || botId
  const relevantApproval = (() => {
    if (workspaceSessionId) {
      const exact = pendingApprovals.find((approval) => approval.workspaceSessionId === workspaceSessionId)
      if (exact) return exact
      return pendingApprovals.find((approval) => !approval.workspaceSessionId && (!botId || approval.botId === botId)) ?? null
    }
    return pendingApprovals.find((approval) => !botId || approval.botId === botId) ?? pendingApprovals[0] ?? null
  })()
  const holder = params.lease?.status === 'controlled' ? params.lease.holder : undefined
  const leaseHolderKind = holder?.kind === 'human' ? 'human' : holder?.kind === 'agent' ? 'bot' : undefined
  const leaseHolderName = holder?.name || holder?.id
  const overlayWaiting = overlay.state === 'waiting_approval' || Boolean(relevantApproval)
  const overlayBotActor = overlay.activeActor?.actorType === 'bot' ? overlay.activeActor : undefined
  let agentStatus: WorkspaceSessionComputerAgentStatus = 'idle'
  let agentStatusHolder: string | undefined
  if (overlayWaiting) {
    agentStatus = 'waiting_approval'
    agentStatusHolder = overlayBotActor?.name || overlayBotActor?.id || leaseHolderName || boundBotLabel || undefined
  } else if (leaseHolderKind === 'bot' || (overlay.state === 'acting' && overlayBotActor)) {
    agentStatus = 'controlling'
    agentStatusHolder = overlayBotActor?.name || overlayBotActor?.id || leaseHolderName || boundBotLabel || undefined
  } else if (leaseHolderKind === 'human') {
    agentStatus = 'human_controlled'
    agentStatusHolder = leaseHolderName
  } else if (params.sessionBusy) {
    agentStatus = 'running'
  }
  return {
    computerId: computer.id,
    computerName: computer.name,
    platform: computer.platform,
    online: computer.online,
    approvalStatus: computer.approvalStatus,
    approvalLabelKey: getComputerApprovalLabelKey(computer.approvalStatus),
    allowAgentControl: computer.allowAgentControl === true,
    boundBotLabel,
    agentStatus,
    ...(agentStatusHolder ? { agentStatusHolder } : {}),
    ...(leaseHolderKind ? { leaseHolderKind } : {}),
    ...(leaseHolderName ? { leaseHolderName } : {}),
    canTakeover: leaseHolderKind === 'bot' && (computer.approvalStatus === 'approved' || computer.approvalStatus === 'pending_approval') && computer.online,
    relevantApproval,
    overlayState: overlay.state,
    overlayTyping: Boolean(overlay.typing),
    connected: params.connected === true,
  }
}

export interface WorkspaceSessionComputerPanelProps {
  botId?: string
  botName?: string
  workspaceSessionId?: string
  sessionBusy?: boolean
  className?: string
}

export function WorkspaceSessionComputerPanel({
  botId,
  botName,
  workspaceSessionId,
  sessionBusy = false,
  className,
}: WorkspaceSessionComputerPanelProps) {
  const { t } = useTranslation()
  const normalizedBotId = botId?.trim() || ''
  const [summary, setSummary] = useState<BotComputerBindingSummary | null>(null)
  const [pendingApprovals, setPendingApprovals] = useState<ComputerApprovalRequestRecord[]>([])
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const refreshSummary = useCallback(async () => {
    if (!normalizedBotId) {
      setSummary(null)
      return
    }
    try {
      setSummary(await api.getBotComputer(normalizedBotId))
    } catch {
      // Keep the panel hidden when binding lookup fails; the Computers page owns error UI.
    }
  }, [normalizedBotId])

  useEffect(() => {
    void refreshSummary()
    if (!normalizedBotId) {
      return undefined
    }
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshSummary()
      }
    }, 15_000)
    const handleFocus = () => {
      void refreshSummary()
    }
    window.addEventListener('focus', handleFocus)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', handleFocus)
    }
  }, [normalizedBotId, refreshSummary])

  const computerId = summary?.bound && summary.computer ? summary.computer.id : ''
  const eventsEnabled = Boolean(computerId && (summary?.computer?.approvalStatus === 'approved' || summary?.computer?.approvalStatus === 'pending_approval'))

  const refreshApprovals = useCallback(async () => {
    if (!computerId || !eventsEnabled) {
      setPendingApprovals([])
      return
    }
    try {
      const response = await api.listComputerApprovals(computerId)
      setPendingApprovals(response.approvals ?? [])
    } catch {
      // Approval panel stays paused; summary still surfaces the computer status.
    }
  }, [computerId, eventsEnabled])

  const computerEvents = useComputerEvents({
    computerId,
    enabled: eventsEnabled,
    onApprovalSignal: () => {
      void refreshApprovals()
    },
  })

  useEffect(() => {
    if (!eventsEnabled) {
      setPendingApprovals([])
      return undefined
    }
    void refreshApprovals()
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshApprovals()
      }
    }, 4_000)
    return () => clearInterval(interval)
  }, [computerEvents.approvalSignal, eventsEnabled, refreshApprovals])

  const model = deriveWorkspaceSessionComputerPanelModel({
    botId: normalizedBotId,
    botName,
    workspaceSessionId,
    sessionBusy,
    summary,
    lease: computerEvents.lease,
    overlay: computerEvents.overlay,
    pendingApprovals,
    connected: computerEvents.connected,
  })

  if (!model) {
    return null
  }

  const handleTakeover = async () => {
    if (!model.computerId || actionBusy) return
    setActionBusy('takeover')
    setActionError(null)
    try {
      await api.takeoverComputerControl(model.computerId)
    } catch (takeoverError) {
      setActionError(readErrorMessage(takeoverError))
    } finally {
      setActionBusy(null)
    }
  }

  const respondApproval = async (approvalId: string, decision: 'approve' | 'reject') => {
    if (!model.computerId) return
    setApprovalBusyId(approvalId)
    setActionError(null)
    try {
      await api.respondComputerApproval(model.computerId, approvalId, decision)
      await refreshApprovals()
    } catch (approvalError) {
      setActionError(readErrorMessage(approvalError))
    } finally {
      setApprovalBusyId(null)
    }
  }

  const agentStatusLabel = (() => {
    switch (model.agentStatus) {
      case 'waiting_approval':
        return t('computers.workspacePanel.agentStatus.waitingApproval', {
          holder: model.agentStatusHolder || model.boundBotLabel || t('computers.console.overlay.botFallback'),
        })
      case 'controlling':
        return t('computers.workspacePanel.agentStatus.controlling', {
          holder: model.agentStatusHolder || model.boundBotLabel || t('computers.console.overlay.botFallback'),
        })
      case 'human_controlled':
        return t('computers.workspacePanel.agentStatus.humanControlled')
      case 'running':
        return t('computers.workspacePanel.agentStatus.running')
      default:
        return t('computers.workspacePanel.agentStatus.idle')
    }
  })()

  const overlayDetail = model.overlayTyping
    ? t('computers.workspacePanel.overlay.typing')
    : model.overlayState === 'waiting_approval'
      ? t('computers.workspacePanel.overlay.waitingApproval')
      : model.overlayState === 'acting'
        ? t('computers.workspacePanel.overlay.acting')
        : ''

  return (
    <section
      className={cn(
        'mx-3 mt-2 flex flex-col gap-2 rounded-lg border border-zinc-800/80 bg-[#0b0b0d] px-3 py-2 text-xs text-zinc-300 sm:mx-4',
        className,
      )}
      data-workspace-computer-panel="true"
      data-computer-id={model.computerId}
      data-agent-status={model.agentStatus}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-zinc-100">
          <Monitor className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate font-medium">{model.computerName}</span>
          <span className="shrink-0 text-[10px] uppercase tracking-wide text-zinc-500">{model.platform}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className={cn('h-1.5 w-1.5 rounded-full', model.online ? 'bg-emerald-500' : 'bg-zinc-600')} />
          {model.online ? t('computers.status.online') : t('computers.status.offline')}
        </span>
        <span className="text-zinc-500">{t(model.approvalLabelKey)}</span>
        {model.boundBotLabel ? (
          <span className="rounded-full border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-200">
            {t('computers.workspacePanel.boundBot', { bot: model.boundBotLabel })}
          </span>
        ) : null}
        {!model.allowAgentControl ? (
          <span className="text-amber-400/90">{t('computers.workspacePanel.agentControlOff')}</span>
        ) : null}
        <span className="ml-auto inline-flex items-center gap-1.5">
          <Link
            to={'/computers/$computerId' as never}
            params={{ computerId: model.computerId } as never}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 text-[11px] text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <ExternalLink className="h-3 w-3" />
            {t('computers.workspacePanel.openConsole')}
          </Link>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-zinc-800/70 pt-2">
        <span
          className={cn(
            'inline-flex items-center gap-1.5',
            model.agentStatus === 'waiting_approval'
              ? 'text-amber-300'
              : model.agentStatus === 'controlling' || model.agentStatus === 'human_controlled'
                ? 'text-sky-200'
                : model.agentStatus === 'running'
                  ? 'text-emerald-200'
                  : 'text-zinc-500',
          )}
        >
          <Bot className="h-3.5 w-3.5 shrink-0" />
          {agentStatusLabel}
        </span>
        {overlayDetail ? <span className="text-amber-300/90">{overlayDetail}</span> : null}
        {model.connected ? (
          <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500">
            <span className="h-1 w-1 rounded-full bg-emerald-500/80" />
            {t('computers.workspacePanel.live')}
          </span>
        ) : null}
        {model.canTakeover ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto h-6 border-amber-500/30 bg-amber-500/10 px-2 text-[11px] text-amber-100 hover:bg-amber-500/15 hover:text-amber-50"
            onClick={() => void handleTakeover()}
            disabled={actionBusy !== null}
          >
            {actionBusy === 'takeover' ? (
              <LoaderCircle className="mr-1 h-3 w-3 animate-spin" />
            ) : null}
            {actionBusy === 'takeover'
              ? t('computers.workspacePanel.takingOver')
              : t('computers.workspacePanel.takeover')}
          </Button>
        ) : null}
      </div>

      {model.relevantApproval ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/25 bg-amber-500/8 px-2.5 py-2 text-amber-100/90">
          <span className="min-w-0 flex-1 truncate" title={model.relevantApproval.title}>
            {model.relevantApproval.title}
          </span>
          <Button
            type="button"
            size="sm"
            className="h-6 px-2 text-[11px]"
            disabled={approvalBusyId !== null}
            onClick={() => void respondApproval(model.relevantApproval!.approvalId, 'approve')}
          >
            {t('computers.workspacePanel.approve')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-6 border-amber-500/30 px-2 text-[11px] text-amber-100 hover:bg-amber-500/10"
            disabled={approvalBusyId !== null}
            onClick={() => void respondApproval(model.relevantApproval!.approvalId, 'reject')}
          >
            {t('computers.workspacePanel.reject')}
          </Button>
        </div>
      ) : null}

      {actionError ? (
        <p role="alert" className="text-[11px] text-rose-400">{actionError}</p>
      ) : null}
    </section>
  )
}
