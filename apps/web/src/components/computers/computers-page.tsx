// [INPUT]: Owner Computer list/binding APIs, auth user, trusted desktop host state, approval/revoke actions, and local host panel.
// [OUTPUT]: Embeddable "My Computers" management section (node management) with local host panel, pending approval dialog, console entry, bot bindings dialog, and policy toggles.
// [POS]: Node-management surface unified from the legacy `/computers` list page; no server/worker execution logic.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Bot, Download, LoaderCircle, Monitor, RefreshCw, ShieldAlert, Wifi, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import type { ComputerDto } from '@shared/types'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { useAppDialog } from '../ui/app-dialog-provider'
import { useAuth } from '../../lib/auth-context'
import { useTranslation } from '../../lib/i18n/react'
import { api } from '../../lib/api'
import { readDesktopComputerHostStatus } from '../../lib/desktop-computer-host'
import { isDesktopNativeClient } from '../../lib/native-client'
import { cn } from '../../lib/utils'
import { readErrorMessage, readErrorStatus } from './computer-desktop-protocol'
import { ComputerHostLocalPanel } from './computer-host-panel'
import { ComputerBotBindingsPanel } from './computer-bot-bindings-panel'
import {
  canSubmitApprovalCode,
  formatComputerPlatform,
  formatComputerPlatformDetail,
  getComputerApprovalLabelKey,
  getComputerApprovalTone,
  getComputerAvailabilitySummary,
  getComputerRowActions,
  hasPermissionWarning,
  normalizeApprovalCodeInput,
  partitionComputers,
} from './computers-page-model'

const formatTimestamp = (value: string | undefined, language: string): string => {
  if (!value) return '—'
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return value
  try {
    return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(timestamp))
  } catch {
    return value
  }
}

const approvalToneClass = (tone: 'success' | 'warning' | 'neutral') => {
  if (tone === 'success') return 'border-emerald-500/25 text-emerald-700 dark:text-emerald-400'
  if (tone === 'warning') return 'border-amber-500/25 text-amber-700 dark:text-amber-400'
  return 'border-border text-muted-foreground'
}

export function ComputersPage({
  embedded = false,
  onComputersChanged,
}: {
  embedded?: boolean
  onComputersChanged?: () => void
} = {}) {
  const { t, language } = useTranslation()
  const { user } = useAuth()
  const { confirm } = useAppDialog()
  const [computers, setComputers] = useState<ComputerDto[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadErrorStatus, setLoadErrorStatus] = useState<number | null>(null)
  const [busyComputerId, setBusyComputerId] = useState<string | null>(null)
  const [isDesktopShell, setIsDesktopShell] = useState(false)
  const [localComputerId, setLocalComputerId] = useState<string | null>(null)
  const [approvalTarget, setApprovalTarget] = useState<ComputerDto | null>(null)
  const [approvalCode, setApprovalCode] = useState('')
  const [approvalError, setApprovalError] = useState<string | null>(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [bindingsTarget, setBindingsTarget] = useState<ComputerDto | null>(null)

  useEffect(() => {
    setIsDesktopShell(isDesktopNativeClient())
  }, [])

  const refreshLocalComputerId = useCallback(async () => {
    if (!isDesktopShell) {
      setLocalComputerId(null)
      return
    }
    const status = await readDesktopComputerHostStatus()
    setLocalComputerId(status?.computerId?.trim() || null)
  }, [isDesktopShell])

  useEffect(() => {
    void refreshLocalComputerId()
  }, [refreshLocalComputerId])

  const upsertComputer = useCallback((updated: ComputerDto) => {
    setComputers((prev) => {
      const exists = prev.some((item) => item.id === updated.id)
      return exists
        ? prev.map((item) => (item.id === updated.id ? updated : item))
        : [updated, ...prev]
    })
    onComputersChanged?.()
    void refreshLocalComputerId()
  }, [onComputersChanged, refreshLocalComputerId])

  const loadComputers = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true)
    } else {
      setRefreshing(true)
    }
    try {
      const response = await api.listComputers()
      setComputers(response.computers ?? [])
      setLoadError(null)
      setLoadErrorStatus(null)
    } catch (error) {
      setLoadError(readErrorMessage(error))
      setLoadErrorStatus(readErrorStatus(error) ?? null)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void loadComputers()
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadComputers({ silent: true })
      }
    }, 15_000)
    const handleFocus = () => {
      void loadComputers({ silent: true })
      void refreshLocalComputerId()
    }
    window.addEventListener('focus', handleFocus)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', handleFocus)
    }
  }, [loadComputers, refreshLocalComputerId])

  const partitioned = useMemo(() => partitionComputers(computers), [computers])

  const openApprovalDialog = (computer: ComputerDto) => {
    setApprovalTarget(computer)
    setApprovalCode('')
    setApprovalError(null)
  }

  const closeApprovalDialog = (open: boolean) => {
    if (!open && approvalBusy) {
      return
    }
    if (!open) {
      setApprovalTarget(null)
      setApprovalCode('')
      setApprovalError(null)
    }
  }

  const submitApproval = async () => {
    if (!approvalTarget) return
    const normalized = normalizeApprovalCodeInput(approvalCode)
    if (!canSubmitApprovalCode(normalized)) {
      setApprovalError(t('computers.dialogs.approvalCodeRequired'))
      return
    }
    setApprovalBusy(true)
    setApprovalError(null)
    try {
      const updated = await api.approveComputer(approvalTarget.id, {
        approvalCode: normalized,
        allowRemoteDesktop: true,
      })
      upsertComputer(updated)
      toast.success(t('computers.notices.approved', { name: updated.name }))
      setApprovalTarget(null)
      setApprovalCode('')
    } catch (error) {
      setApprovalError(readErrorMessage(error))
    } finally {
      setApprovalBusy(false)
    }
  }

  const handleReject = async (computer: ComputerDto) => {
    const confirmed = await confirm({
      title: t('computers.dialogs.rejectTitle', { name: computer.name }),
      description: t('computers.dialogs.rejectDescription'),
      confirmText: t('computers.actions.reject'),
      cancelText: t('computers.dialogs.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    setBusyComputerId(computer.id)
    try {
      const updated = await api.rejectComputer(computer.id, {})
      upsertComputer(updated)
      toast.success(t('computers.notices.rejected', { name: computer.name }))
    } catch (error) {
      toast.error(readErrorMessage(error))
      await loadComputers({ silent: true })
    } finally {
      setBusyComputerId(null)
    }
  }

  const handleRevoke = async (computer: ComputerDto) => {
    const confirmed = await confirm({
      title: t('computers.dialogs.revokeTitle', { name: computer.name }),
      description: t('computers.dialogs.revokeDescription'),
      confirmText: t('computers.actions.revoke'),
      cancelText: t('computers.dialogs.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    setBusyComputerId(computer.id)
    try {
      const updated = await api.revokeComputer(computer.id, {})
      upsertComputer(updated)
      toast.success(t('computers.notices.revoked', { name: computer.name }))
    } catch (error) {
      toast.error(readErrorMessage(error))
      await loadComputers({ silent: true })
    } finally {
      setBusyComputerId(null)
    }
  }

  const handleToggleRemoteDesktop = async (computer: ComputerDto, nextValue: boolean) => {
    setBusyComputerId(computer.id)
    try {
      const updated = await api.updateComputer(computer.id, {
        accessPolicy: { allowRemoteDesktop: nextValue },
      })
      upsertComputer(updated)
      toast.success(nextValue
        ? t('computers.notices.policyEnabled', { name: computer.name })
        : t('computers.notices.policyDisabled', { name: computer.name }))
    } catch (error) {
      toast.error(readErrorMessage(error))
      await loadComputers({ silent: true })
    } finally {
      setBusyComputerId(null)
    }
  }

  const handleToggleAgentControl = async (computer: ComputerDto, nextValue: boolean) => {
    if (nextValue) {
      const confirmed = await confirm({
        title: t('computers.dialogs.agentControlTitle'),
        description: t('computers.dialogs.agentControlDescription', { name: computer.name }),
        confirmText: t('computers.actions.enableAgentControl'),
        cancelText: t('computers.dialogs.cancel'),
        tone: 'danger',
      })
      if (!confirmed) return
    }
    setBusyComputerId(computer.id)
    try {
      const updated = await api.updateComputer(computer.id, {
        accessPolicy: { allowAgentControl: nextValue },
      })
      upsertComputer(updated)
      toast.success(nextValue
        ? t('computers.notices.agentControlEnabled', { name: computer.name })
        : t('computers.notices.agentControlDisabled', { name: computer.name }))
    } catch (error) {
      toast.error(readErrorMessage(error))
      await loadComputers({ silent: true })
    } finally {
      setBusyComputerId(null)
    }
  }

  const renderComputerRow = (computer: ComputerDto, variant: 'pending' | 'active' | 'inactive') => {
    const actions = getComputerRowActions(computer, user?.id)
    const availability = getComputerAvailabilitySummary(computer)
    const busy = busyComputerId === computer.id
    const approvalTone = getComputerApprovalTone(computer.approvalStatus)
    const isCurrentComputer = Boolean(localComputerId && computer.id === localComputerId)
    return (
      <div
        key={computer.id}
        className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
        data-testid={`computer-row-${computer.id}`}
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 text-muted-foreground">
            <Monitor className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-sm font-semibold">{computer.name}</p>
              {isCurrentComputer ? (
                <span
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300"
                  data-testid={`computer-current-marker-${computer.id}`}
                >
                  {language === 'zh' ? '当前电脑' : 'This Computer'}
                </span>
              ) : null}
              <span className={cn(
                'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                approvalToneClass(approvalTone),
              )}>
                {t(getComputerApprovalLabelKey(computer.approvalStatus))}
              </span>
              {computer.approvalStatus === 'approved' ? (
                <span className={cn(
                  'inline-flex items-center gap-1 text-[11px]',
                  computer.online ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground',
                )}>
                  {computer.online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                  {computer.online ? t('computers.status.online') : t('computers.status.offline')}
                </span>
              ) : null}
            </div>
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {formatComputerPlatformDetail(computer)}
            </p>
            {computer.approvalStatus === 'approved' && availability === 'remoteDesktopDisabled' ? (
              <p className="mt-1 text-xs text-muted-foreground">{t('computers.row.remoteDesktopDisabled')}</p>
            ) : null}
            {computer.approvalStatus === 'approved' && hasPermissionWarning(computer) ? (
              <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-amber-700 dark:text-amber-400">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t('computers.row.permissionWarning')}
              </p>
            ) : null}
            {variant === 'inactive' ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {computer.revokedAt
                  ? t('computers.row.revokedAt', { time: formatTimestamp(computer.revokedAt, language) })
                  : computer.rejectedAt
                    ? t('computers.row.rejectedAt', { time: formatTimestamp(computer.rejectedAt, language) })
                    : null}
                {computer.revokedReason ? ` · ${computer.revokedReason}` : ''}
              </p>
            ) : null}
            {variant === 'active' && !computer.online && computer.lastSeenAt ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('computers.row.lastSeen', { time: formatTimestamp(computer.lastSeenAt, language) })}
              </p>
            ) : null}
            {variant === 'active' && computer.boundBots.length > 0 ? (
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {t('computers.row.boundBots', {
                  bots: computer.boundBots.map((bot) => bot.agentName || bot.agentId).join('、'),
                })}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          {actions.canShowPendingApproval ? (
            <>
              <Button
                type="button"
                size="sm"
                onClick={() => openApprovalDialog(computer)}
                disabled={busy}
                data-testid={`computer-approve-${computer.id}`}
              >
                {t('computers.actions.approve')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleReject(computer)}
                disabled={busy}
                className="text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
              >
                {busy ? t('computers.actions.working') : t('computers.actions.reject')}
              </Button>
            </>
          ) : null}

          {actions.canToggleRemoteDesktop ? (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="whitespace-nowrap">{t('computers.row.allowRemoteDesktop')}</span>
              <Switch
                checked={computer.accessPolicy.allowRemoteDesktop}
                disabled={!actions.isOwner || busy}
                onCheckedChange={(next) => void handleToggleRemoteDesktop(computer, next)}
                aria-label={t('computers.row.allowRemoteDesktop')}
              />
            </label>
          ) : null}

          {computer.approvalStatus === 'approved' && actions.isOwner ? (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="whitespace-nowrap">{t('computers.row.allowAgentControl')}</span>
              <Switch
                checked={computer.accessPolicy.allowAgentControl === true}
                disabled={!actions.isOwner || busy}
                onCheckedChange={(next) => void handleToggleAgentControl(computer, next)}
                aria-label={t('computers.row.allowAgentControl')}
              />
            </label>
          ) : null}

          {computer.approvalStatus === 'approved' && actions.isOwner ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setBindingsTarget(computer)}
              data-testid={`computer-bindings-${computer.id}`}
            >
              <Bot className="h-3.5 w-3.5" />
              {t('computers.console.actions.bindings')}
            </Button>
          ) : null}

          {computer.online && computer.executorId ? (
            <Button asChild size="sm" variant="outline">
              <Link
                to={'/execution' as never}
                search={{ terminalExecutorId: computer.executorId } as never}
                data-testid={`computer-open-terminal-${computer.id}`}
              >
                {t('computers.actions.openTerminal')}
              </Link>
            </Button>
          ) : null}

          {computer.approvalStatus === 'approved' ? (
            actions.canOpenConsole ? (
              <Button asChild size="sm" variant="outline">
                <Link
                  to={'/computers/$computerId' as never}
                  params={{ computerId: computer.id } as never}
                  data-testid={`computer-open-console-${computer.id}`}
                >
                  {t('computers.actions.openConsole')}
                </Link>
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" disabled>
                {t('computers.actions.openConsole')}
              </Button>
            )
          ) : null}

          {actions.canRevoke ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void handleRevoke(computer)}
              disabled={busy}
              className="text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400"
            >
              {busy ? t('computers.actions.working') : t('computers.actions.revoke')}
            </Button>
          ) : null}

          {!actions.isOwner ? (
            <span className="text-xs text-muted-foreground">{t('computers.row.ownerOnly')}</span>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div
      className={embedded ? 'text-foreground' : 'min-h-full bg-background text-foreground'}
      data-testid="computers-management-section"
    >
      <div className={embedded ? 'space-y-4' : 'mx-auto w-full max-w-[1080px] px-4 py-6 sm:px-8 sm:py-9'}>
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className={embedded ? 'text-lg font-semibold tracking-tight' : 'text-[28px] font-semibold leading-tight tracking-[-0.025em]'}>
              {t('computers.page.title')}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">{t('computers.page.description')}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void loadComputers({ silent: true })
              void refreshLocalComputerId()
            }}
            disabled={loading || refreshing}
            data-testid="computers-refresh"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            {t('computers.actions.refresh')}
          </Button>
        </header>

        <ComputerHostLocalPanel
          className="mb-4"
          onComputerChanged={() => {
            void loadComputers({ silent: true })
            void refreshLocalComputerId()
            onComputersChanged?.()
          }}
        />

        {loadError ? (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs leading-5 text-rose-700 dark:text-rose-300"
          >
            {loadErrorStatus === 403 || loadErrorStatus === 404
              ? t('computers.page.ownerOnly')
              : loadError}
          </p>
        ) : null}

        {loading && computers.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-10 text-sm text-muted-foreground">
            <LoaderCircle className="h-4 w-4 animate-spin" />
            {t('computers.page.loading')}
          </div>
        ) : computers.length === 0 ? (
          <section className="rounded-xl border border-border bg-card px-6 py-14 text-center text-card-foreground">
            <Monitor className="mx-auto h-7 w-7 text-muted-foreground" />
            <h2 className="mt-3 text-base font-semibold">{t('computers.page.emptyTitle')}</h2>
            <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted-foreground">
              {isDesktopShell ? t('computers.page.emptyDescriptionDesktop') : t('computers.page.emptyDescription')}
            </p>
            {!isDesktopShell ? (
              <Button asChild size="sm" variant="outline" className="mt-4">
                <Link to={'/download' as never}>
                  <Download className="h-3.5 w-3.5" />
                  {t('computers.page.downloadDesktop')}
                </Link>
              </Button>
            ) : null}
          </section>
        ) : (
          <div className="space-y-6">
            {partitioned.pending.length > 0 ? (
              <section className="overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
                <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                  <div>
                    <h2 className="text-sm font-semibold">{t('computers.sections.pendingTitle')}</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">{t('computers.sections.pendingDescription')}</p>
                  </div>
                </div>
                <div className="divide-y divide-border">
                  {partitioned.pending.map((computer) => renderComputerRow(computer, 'pending'))}
                </div>
              </section>
            ) : null}

            {partitioned.active.length > 0 || partitioned.inactive.length > 0 ? (
              <section className="overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
                {partitioned.active.length > 0 ? (
                  <>
                    <div className="border-b border-border px-4 py-3">
                      <h2 className="text-sm font-semibold">{t('computers.sections.activeTitle')}</h2>
                    </div>
                    <div className="divide-y divide-border">
                      {partitioned.active.map((computer) => renderComputerRow(computer, 'active'))}
                    </div>
                  </>
                ) : null}
                {partitioned.inactive.length > 0 ? (
                  <>
                    <div className="border-b border-t border-border px-4 py-3">
                      <h2 className="text-sm font-semibold text-muted-foreground">{t('computers.sections.inactiveTitle')}</h2>
                    </div>
                    <div className="divide-y divide-border">
                      {partitioned.inactive.map((computer) => renderComputerRow(computer, 'inactive'))}
                    </div>
                  </>
                ) : null}
              </section>
            ) : null}
          </div>
        )}
      </div>

      <Dialog open={Boolean(approvalTarget)} onOpenChange={closeApprovalDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('computers.dialogs.approvalTitle')}</DialogTitle>
            <DialogDescription>
              {approvalTarget
                ? t('computers.dialogs.approvalDescription', {
                    name: approvalTarget.name,
                    platform: formatComputerPlatform(approvalTarget),
                  })
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="computer-approval-code" className="text-sm font-medium">
                {t('computers.dialogs.approvalCodeLabel')}
              </label>
              <Input
                id="computer-approval-code"
                value={approvalCode}
                onChange={(event) => {
                  setApprovalCode(normalizeApprovalCodeInput(event.target.value))
                  if (approvalError) setApprovalError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void submitApproval()
                  }
                }}
                autoFocus
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder={t('computers.dialogs.approvalCodePlaceholder')}
                className="font-mono uppercase tracking-[0.18em]"
                data-testid="computer-approval-code-input"
              />
              <p className="text-xs leading-5 text-muted-foreground">{t('computers.dialogs.approvalCodeHelp')}</p>
              {approvalError ? (
                <p role="alert" className="text-xs leading-5 text-rose-600 dark:text-rose-400">{approvalError}</p>
              ) : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => closeApprovalDialog(false)}
              disabled={approvalBusy}
              className="h-8 border-border bg-background px-3 text-xs"
            >
              {t('computers.dialogs.cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => void submitApproval()}
              disabled={!canSubmitApprovalCode(approvalCode, approvalBusy)}
              className="h-8 px-3 text-xs"
              data-testid="computer-approval-submit"
            >
              {approvalBusy ? t('computers.actions.approving') : t('computers.actions.approve')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(bindingsTarget)} onOpenChange={(open) => {
        if (!open) setBindingsTarget(null)
      }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {bindingsTarget
                ? `${t('computers.console.actions.bindings')} · ${bindingsTarget.name}`
                : t('computers.console.actions.bindings')}
            </DialogTitle>
            <DialogDescription>
              {t('computers.bindings.description')}
            </DialogDescription>
          </DialogHeader>
          {bindingsTarget ? (
            <ComputerBotBindingsPanel
              computer={bindingsTarget}
              onBindingsChanged={() => {
                void loadComputers({ silent: true })
                onComputersChanged?.()
              }}
            />
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setBindingsTarget(null)}>
              {t('computers.console.actions.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
