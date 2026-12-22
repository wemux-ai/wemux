// [INPUT]: Organization id, runtime-target REST API, desktop host status bridge, and experimental hostComputer flag.
// [OUTPUT]: Organization settings section for "Default computer": cloud pending badge, computer/executor status list,
//          desktop "this computer" register/approve/worker actions, offline warning, empty-state guidance, save confirm.
// [POS]: Organization settings panel section backed by GET/PUT /api/collab/workspaces/:workspaceId/runtime-target.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, CheckCircle2, Download, Laptop, Loader2, Monitor, Radio, RefreshCw, Save } from 'lucide-react'
import { toast } from 'sonner'
import {
  sameRuntimeTarget,
  type RuntimePlacementTarget,
  type RuntimeTargetOption,
  type RuntimeTargetState,
  type WorkspaceRuntimeTargetResponse,
} from '@shared/runtime-placement'
import type { WorkerHostStatusResponse } from '@shared/types'
import { api } from '../../lib/api'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'
import { isDesktopNativeClient } from '../../lib/native-client'
import { useExperimentalSettings } from '../../lib/use-experimental-settings'
import {
  approveThisComputer,
  ensureDesktopLocalWorker,
  readDesktopComputerHostStatus,
  registerThisComputer,
  startDesktopHostSharing,
} from '../../lib/desktop-computer-host'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { useAppDialog } from '../ui/app-dialog-provider'

const stateBadgeClassName: Record<RuntimeTargetState, string> = {
  available: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
  offline: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
  pending_approval: 'border-sky-500/25 bg-sky-500/10 text-sky-300',
  revoked: 'border-rose-500/25 bg-rose-500/10 text-rose-300',
  not_set_up: 'border-zinc-700 bg-zinc-900 text-zinc-400',
  unsupported: 'border-zinc-700 bg-zinc-900 text-zinc-400',
}

const stateLabelKey: Record<RuntimeTargetState, string> = {
  available: 'runtimeTarget.online',
  offline: 'runtimeTarget.offline',
  pending_approval: 'runtimeTarget.pendingApproval',
  revoked: 'runtimeTarget.revoked',
  not_set_up: 'runtimeTarget.notSetUp',
  unsupported: 'runtimeTarget.unsupported',
}

const targetKey = (target: RuntimePlacementTarget | null): string => (
  target === null ? 'null' : `${target.kind}:${target.kind === 'computer' ? target.computerId : target.kind === 'executor' ? target.executorId : ''}`
)

export function WorkspaceRuntimeTargetSection({ teamId }: { teamId: string }) {
  const { t } = useTranslation()
  const { confirm } = useAppDialog()
  const experimentalSettings = useExperimentalSettings()
  const isDesktop = isDesktopNativeClient()
  const [data, setData] = useState<WorkspaceRuntimeTargetResponse | null>(null)
  const [selected, setSelected] = useState<RuntimePlacementTarget | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [localHost, setLocalHost] = useState<WorkerHostStatusResponse | null>(null)

  const refreshLocalHost = useCallback(async () => {
    if (!isDesktop) {
      setLocalHost(null)
      return
    }
    const status = await readDesktopComputerHostStatus()
    setLocalHost(status)
  }, [isDesktop])

  useEffect(() => {
    void refreshLocalHost()
    if (!isDesktop) return
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshLocalHost()
      }
    }, 15_000)
    const handleFocus = () => { void refreshLocalHost() }
    window.addEventListener('focus', handleFocus)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', handleFocus)
    }
  }, [isDesktop, refreshLocalHost])

  useEffect(() => {
    if (!teamId) return
    let active = true
    setLoading(true)
    setLoadError('')
    api.getWorkspaceRuntimeTarget(teamId, { thisComputerId: localHost?.computerId })
      .then((response) => {
        if (!active) return
        setData(response)
        setSelected(response.target)
        setLoading(false)
      })
      .catch((error) => {
        if (!active) return
        setLoadError(error instanceof Error ? error.message : t('runtimeTarget.loadFailed'))
        setLoading(false)
      })
    return () => { active = false }
  }, [teamId, localHost?.computerId, reloadTick, t])

  const refreshAll = useCallback(async () => {
    await refreshLocalHost()
    setReloadTick((tick) => tick + 1)
  }, [refreshLocalHost])

  const cloudOption = useMemo(
    () => data?.options.find((option) => option.target.kind === 'cloud-headless') ?? null,
    [data?.options],
  )
  const myComputerOptions = useMemo(
    () => (data?.options ?? []).filter((option) => option.group === 'my-computers'),
    [data?.options],
  )
  const sharedExecutorOptions = useMemo(
    () => (data?.options ?? []).filter((option) => option.group === 'shared-executors'),
    [data?.options],
  )
  const localComputerOption = useMemo(() => myComputerOptions.find((option) => (
    option.target.kind === 'computer'
    && (option.isThisComputer || (localHost?.computerId ? option.target.computerId === localHost.computerId : false))
  )) ?? null, [localHost?.computerId, myComputerOptions])
  const selectedOption = useMemo(() => {
    if (!selected || !data) return null
    return data.options.find((option) => sameRuntimeTarget(option.target, selected)) ?? null
  }, [data, selected])
  const selectedOffline = selectedOption?.state === 'offline'
  const dirty = targetKey(selected) !== targetKey(data?.target ?? null)
  const canEdit = Boolean(data?.canEdit)
  const hasSelectableComputer = myComputerOptions.some((option) => option.selectable)
  const targetName = selectedOption?.label
    || (selected?.kind === 'computer' ? selected.computerId : selected?.kind === 'executor' ? selected.executorId : t('runtimeTarget.cloudRun'))

  const handleRegister = async () => {
    setBusyAction('register')
    try {
      const result = await registerThisComputer({ settings: experimentalSettings })
      if (!result.ok) {
        const message = result.error === 'local worker unavailable' || result.error?.includes('local worker')
          ? t('runtimeTarget.hostWorkerUnavailable')
          : result.error || t('runtimeTarget.hostWorkerUnavailable')
        toast.error(message)
      } else if (result.status?.approvalStatus === 'approved') {
        toast.success(t('runtimeTarget.approved'))
      } else {
        toast.success(t('runtimeTarget.enrolledPending'))
      }
      await refreshAll()
    } finally {
      setBusyAction(null)
    }
  }

  const handleApprove = async () => {
    setBusyAction('approve')
    try {
      const result = await approveThisComputer()
      if (!result.ok) {
        toast.error(result.error || t('runtimeTarget.loadFailed'))
      } else {
        toast.success(t('runtimeTarget.approved'))
      }
      await refreshAll()
    } finally {
      setBusyAction(null)
    }
  }

  const handleEnableWorker = async () => {
    setBusyAction('enable-worker')
    try {
      await ensureDesktopLocalWorker()
      await startDesktopHostSharing()
      await refreshAll()
    } finally {
      setBusyAction(null)
    }
  }

  const handleSave = async () => {
    if (!data || !canEdit || busyAction) return
    const description = [
      t('runtimeTarget.saveConfirmDescription'),
      selectedOffline ? t('runtimeTarget.offlineWarning') : '',
    ].filter(Boolean).join('\n')
    const confirmed = await confirm({
      title: t('runtimeTarget.saveConfirmTitle'),
      description,
      confirmText: t('runtimeTarget.save'),
      cancelText: t('common.cancel'),
    })
    if (!confirmed) return
    setBusyAction('save')
    try {
      const response = await api.updateWorkspaceRuntimeTarget(teamId, selected)
      setData(response)
      setSelected(response.target)
      toast.success(response.target
        ? t('runtimeTarget.saved', { name: targetName })
        : t('runtimeTarget.savedUnset'))
    } catch (error) {
      const message = error instanceof Error && error.message.trim()
        ? error.message
        : t('runtimeTarget.saveFailed')
      toast.error(message)
    } finally {
      setBusyAction(null)
    }
  }

  const renderOptionRow = (option: RuntimeTargetOption, extraActions?: ReactNode) => {
    const isCloud = option.target.kind === 'cloud-headless'
    const checked = selected ? sameRuntimeTarget(selected, option.target) : false
    const disabled = !canEdit || !option.selectable
    return (
      <div
        key={`${targetKey(option.target)}-${option.state}`}
        className={cn(
          'flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-2.5',
          !option.selectable && 'bg-zinc-950/40',
        )}
      >
        <label className={cn('flex min-w-0 flex-1 items-start gap-2.5', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
          <input
            type="radio"
            name={`runtime-target-${teamId}`}
            checked={checked}
            disabled={disabled}
            onChange={() => setSelected(option.target)}
            className="mt-0.5 h-3.5 w-3.5 accent-emerald-400 disabled:opacity-40"
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <span className={cn('text-sm font-medium', option.selectable ? 'text-zinc-100' : 'text-zinc-500')}>
                {isCloud ? t('runtimeTarget.cloudRun') : option.label}
              </span>
              {option.isThisComputer && !isCloud ? (
                <Badge className="border-zinc-700 bg-zinc-900 text-[10px] text-zinc-300">{t('runtimeTarget.thisComputer')}</Badge>
              ) : null}
              <Badge className={cn('text-[10px]', stateBadgeClassName[option.state])}>
                {t(stateLabelKey[option.state])}
              </Badge>
              {option.isCurrent ? (
                <Badge className="border-emerald-500/20 bg-emerald-500/10 text-[10px] text-emerald-300">
                  <CheckCircle2 className="mr-1 h-2.5 w-2.5" />
                  {t('runtimeTarget.current', { defaultValue: '当前' })}
                </Badge>
              ) : null}
            </span>
            {isCloud && option.state === 'unsupported' ? (
              <span className="mt-1 block text-[11px] leading-5 text-zinc-500">
                {data?.cloud.message || t('runtimeTarget.cloudUnsupportedHint')}
              </span>
            ) : null}
            {!isCloud && option.reason && option.state === 'not_set_up' ? (
              <span className="mt-1 block text-[11px] leading-5 text-zinc-500">{t('runtimeTarget.hostWorkerUnavailable')}</span>
            ) : null}
          </span>
        </label>
        {extraActions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6">{extraActions}</div> : null}
      </div>
    )
  }

  const localPendingRow = (() => {
    if (!isDesktop || localComputerOption) return null
    const hostComputerId = localHost?.computerId?.trim() || ''
    const pending = Boolean(hostComputerId && localHost?.approvalStatus === 'pending_approval')
    const state: RuntimeTargetState = pending
      ? 'pending_approval'
      : hostComputerId && localHost?.approvalStatus === 'revoked'
        ? 'revoked'
        : 'not_set_up'
    const reason = !experimentalSettings.hostComputer
      ? t('runtimeTarget.hostFlagOff')
      : !localHost
        ? t('runtimeTarget.hostWorkerUnavailable')
        : t('runtimeTarget.hostWorkerUnavailable')
    return (
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 bg-zinc-950/40 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <Radio className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium text-zinc-400">
                {localHost?.name || t('runtimeTarget.thisComputer')}
              </span>
              <Badge className="border-zinc-700 bg-zinc-900 text-[10px] text-zinc-300">{t('runtimeTarget.thisComputer')}</Badge>
              <Badge className={cn('text-[10px]', stateBadgeClassName[state])}>{t(stateLabelKey[state])}</Badge>
            </div>
            <p className="mt-1 text-[11px] leading-5 text-zinc-500">{reason}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6">
          {pending ? (
            <Button
              size="sm"
              onClick={() => void handleApprove()}
              disabled={busyAction !== null}
              className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs text-zinc-950 hover:bg-zinc-200"
            >
              {busyAction === 'approve' ? t('runtimeTarget.approving') : t('runtimeTarget.approveThisComputer')}
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => void handleRegister()}
              disabled={busyAction !== null}
              className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs text-zinc-950 hover:bg-zinc-200"
            >
              {busyAction === 'register' ? t('runtimeTarget.registering') : t('runtimeTarget.registerThisComputer')}
            </Button>
          )}
          {isDesktop ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleEnableWorker()}
              disabled={busyAction !== null}
              className="h-7 rounded-md border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              {busyAction === 'enable-worker' ? t('runtimeTarget.enabling') : t('runtimeTarget.enableThisComputer')}
            </Button>
          ) : null}
        </div>
      </div>
    )
  })()

  const computerRowActions = (option: RuntimeTargetOption) => {
    if (option.target.kind !== 'computer') return null
    const isThis = option.isThisComputer || (localHost?.computerId ? option.target.computerId === localHost.computerId : false)
    const actions: ReactNode[] = []
    if (option.state === 'pending_approval' && isDesktop && isThis) {
      actions.push(
        <Button
          key="approve"
          size="sm"
          onClick={() => void handleApprove()}
          disabled={busyAction !== null}
          className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs text-zinc-950 hover:bg-zinc-200"
        >
          {busyAction === 'approve' ? t('runtimeTarget.approving') : t('runtimeTarget.approveThisComputer')}
        </Button>,
      )
    }
    if ((option.state === 'not_set_up' || option.state === 'offline') && isDesktop && isThis) {
      actions.push(
        <Button
          key="worker"
          size="sm"
          variant="outline"
          onClick={() => void handleEnableWorker()}
          disabled={busyAction !== null}
          className="h-7 rounded-md border-zinc-800 bg-zinc-950 px-2.5 text-xs text-zinc-300 hover:bg-zinc-900"
        >
          {busyAction === 'enable-worker' ? t('runtimeTarget.enabling') : t('runtimeTarget.enableThisComputer')}
        </Button>,
      )
    }
    if (!isThis || option.state === 'revoked') {
      actions.push(
        <Link
          key="computers"
          to={'/computers' as never}
          className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-200"
        >
          {t('runtimeTarget.openComputers')}
        </Link>,
      )
    }
    return actions.length > 0 ? actions : null
  }

  if (!teamId) return null

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950/75">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-900 px-4 py-3">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
            <Monitor className="h-3.5 w-3.5 text-zinc-400" />
            {t('runtimeTarget.title')}
          </h3>
          <p className="mt-0.5 text-[11px] leading-5 text-zinc-500">{t('runtimeTarget.description')}</p>
        </div>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={loading || busyAction !== null}
          className="h-7 w-7 rounded-md border border-zinc-800 bg-zinc-950 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          title={t('computers.host.actions.refresh', { defaultValue: '刷新' })}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>

      {loading && !data ? (
        <div className="flex items-center gap-2 px-4 py-5 text-xs text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('runtimeTarget.loading')}
        </div>
      ) : loadError && !data ? (
        <div className="px-4 py-5 text-xs text-rose-300">{loadError}</div>
      ) : data ? (
        <div className="space-y-3 px-4 py-3">
          {!canEdit ? (
            <p className="rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px] text-zinc-400">
              {t('runtimeTarget.readOnly')}
            </p>
          ) : null}

          <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/60">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-900 px-4 py-2.5">
              <label className={cn('flex min-w-0 flex-1 items-start gap-2.5', canEdit ? 'cursor-pointer' : 'cursor-not-allowed')}>
                <input
                  type="radio"
                  name={`runtime-target-${teamId}`}
                  checked={selected === null}
                  disabled={!canEdit}
                  onChange={() => setSelected(null)}
                  className="mt-0.5 h-3.5 w-3.5 accent-emerald-400 disabled:opacity-40"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-zinc-200">{t('runtimeTarget.unset')}</span>
                  <span className="mt-1 block text-[11px] leading-5 text-zinc-500">{t('runtimeTarget.impactHint')}</span>
                </span>
              </label>
            </div>

            {cloudOption ? renderOptionRow(cloudOption) : null}

            <div className="border-t border-zinc-900 bg-zinc-900/30 px-4 py-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-500">
              {t('runtimeTarget.myComputers')}
            </div>
            {localPendingRow}
            {myComputerOptions.map((option) => renderOptionRow(option, option.group === 'my-computers' ? computerRowActions(option) : null))}

            {!hasSelectableComputer ? (
              <div className="border-t border-zinc-900 px-4 py-4">
                <div className="flex items-start gap-2.5">
                  {isDesktop ? <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" /> : <Download className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-200">{t('runtimeTarget.emptyTitle')}</p>
                    <p className="mt-1 text-[11px] leading-5 text-zinc-500">
                      {isDesktop ? t('runtimeTarget.emptyDesktopHint') : t('runtimeTarget.emptyWebHint')}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {isDesktop ? (
                        <Button
                          size="sm"
                          onClick={() => void handleRegister()}
                          disabled={busyAction !== null}
                          className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs text-zinc-950 hover:bg-zinc-200"
                        >
                          {busyAction === 'register' ? t('runtimeTarget.registering') : t('runtimeTarget.emptyDesktop')}
                        </Button>
                      ) : (
                        <>
                          <Link
                            to={'/download' as never}
                            className="inline-flex h-7 items-center rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200"
                          >
                            <Download className="mr-1.5 h-3 w-3" />
                            {t('runtimeTarget.emptyWeb')}
                          </Link>
                        </>
                      )}
                      {!isDesktop ? (
                        <Link
                          to={'/docs/worker-install' as never}
                          className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-200"
                        >
                          {t('runtimeTarget.connectWorker')}
                        </Link>
                      ) : null}
                      <Link
                        to={'/computers' as never}
                        className="text-[11px] text-zinc-500 underline underline-offset-2 hover:text-zinc-200"
                      >
                        {t('runtimeTarget.openComputers')}
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {sharedExecutorOptions.length > 0 ? (
              <>
                <div className="border-t border-zinc-900 bg-zinc-900/30 px-4 py-1.5 text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-500">
                  {t('runtimeTarget.sharedExecutors')}
                </div>
                {sharedExecutorOptions.map((option) => renderOptionRow(option))}
              </>
            ) : null}
          </div>

          {selectedOffline ? (
            <p className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] leading-5 text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t('runtimeTarget.offlineWarning')}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] leading-5 text-zinc-500">{t('runtimeTarget.impactHint')}</p>
            <div className="flex items-center gap-2">
              {data.updatedAt ? (
                <span className="text-[10px] text-zinc-600">{new Date(data.updatedAt).toLocaleString()}</span>
              ) : null}
              <Button
                size="sm"
                onClick={() => void handleSave()}
                disabled={!canEdit || !dirty || busyAction !== null}
                className="h-7 rounded-md bg-zinc-100 px-2.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50"
              >
                {busyAction === 'save' ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : <Save className="mr-1.5 h-3 w-3" />}
                {busyAction === 'save' ? t('runtimeTarget.saving') : t('runtimeTarget.save')}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
