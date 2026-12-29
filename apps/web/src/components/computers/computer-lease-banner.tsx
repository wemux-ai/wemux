// [INPUT]: Lease state, overlay actor/state, pending computer-tool approval, and takeover/approval callbacks.
// [OUTPUT]: Restrained control banner "某 BOT 正在操作" with takeover and approval actions.
// [POS]: Computer console lease/approval banner surface (P2).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { ComputerApprovalRequestRecord, LeaseStateDto } from '@shared/types'
import { useTranslation } from '../../lib/i18n/react'
import { Button } from '../ui/button'
import { cn } from '../../lib/utils'

export interface ComputerLeaseBannerProps {
  lease: LeaseStateDto
  holdingControl: boolean
  overlayState: 'idle' | 'acting' | 'waiting_approval'
  overlayActorName?: string
  pendingApproval?: ComputerApprovalRequestRecord | null
  approvalBusy?: boolean
  onTakeover: () => void
  onRespondApproval?: (decision: 'approve' | 'reject') => void
  canTakeover: boolean
  className?: string
}

export function ComputerLeaseBanner({
  lease,
  holdingControl,
  overlayState,
  overlayActorName,
  pendingApproval,
  approvalBusy,
  onTakeover,
  onRespondApproval,
  canTakeover,
  className,
}: ComputerLeaseBannerProps) {
  const { t } = useTranslation()
  const holder = lease.status === 'controlled' ? lease.holder : undefined
  const botHolder = holder?.kind === 'agent'
  const holderName = holder?.name || holder?.id || overlayActorName
  const showBotOperating = botHolder || overlayState === 'acting' || overlayState === 'waiting_approval'

  if (!showBotOperating && !pendingApproval) {
    return null
  }

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 border-b border-amber-500/20 bg-amber-500/8 px-3 py-2 text-xs text-amber-900 dark:text-amber-100 sm:px-4',
        className,
      )}
      data-computer-lease-banner="true"
    >
      <span className="inline-flex items-center gap-1.5 font-medium">
        <span className="inline-flex h-1.5 w-1.5 rounded-full bg-amber-500" />
        {holdingControl
          ? t('computers.console.lease.youControl')
          : botHolder
            ? t('computers.console.overlay.botOperating', { holder: holderName || t('computers.console.overlay.botFallback') })
            : overlayState === 'waiting_approval'
              ? t('computers.console.overlay.waitingApproval')
              : t('computers.console.overlay.botActive')}
      </span>
      {overlayState === 'waiting_approval' && !holdingControl ? (
        <span className="text-amber-700/80 dark:text-amber-200/75">{t('computers.console.overlay.watching')}</span>
      ) : null}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {pendingApproval && onRespondApproval ? (
          <>
            <span className="max-w-[260px] truncate text-amber-800 dark:text-amber-100/90" title={pendingApproval.title}>
              {pendingApproval.title}
            </span>
            <Button
              type="button"
              size="sm"
              disabled={approvalBusy}
              onClick={() => onRespondApproval('approve')}
            >
              {t('computers.console.overlay.approve')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={approvalBusy}
              onClick={() => onRespondApproval('reject')}
            >
              {t('computers.console.overlay.reject')}
            </Button>
          </>
        ) : null}
        {!holdingControl && botHolder && canTakeover ? (
          <Button type="button" size="sm" variant="outline" onClick={onTakeover}>
            {t('computers.console.actions.takeover')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
