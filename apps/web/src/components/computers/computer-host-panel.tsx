// [INPUT]: Desktop-shell computer host IPC wrappers, local worker host status/capabilities, owner auth APIs, and app confirm dialog.
// [OUTPUT]: Native-only "This Computer" panel for enrollment, approval code display/rotation/local approval, permission onboarding, enable/emergency stop, and unpair.
// [POS]: Electron desktop surface inside `/computers`; safe degradation when the local worker host API is unavailable.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import type { WorkerHostStatusResponse } from '@shared/types'
import { Button } from '../ui/button'
import { useAppDialog } from '../ui/app-dialog-provider'
import { useTranslation } from '../../lib/i18n/react'
import { api } from '../../lib/api'
import { cn } from '../../lib/utils'
import {
  emergencyStopComputerHostNative,
  enableComputerHostNative,
  enrollComputerHostNative,
  getComputerHostEmergencyShortcutNative,
  getComputerHostNativeApprovalCode,
  getComputerHostNativeStatus,
  openComputerHostPermissionSettingsNative,
  promptComputerHostPermissionNative,
  refreshComputerHostPermissionsNative,
  rotateComputerHostNativeApprovalCode,
  unpairComputerHostNative,
  type NativeComputerHostApprovalCode,
  type NativeComputerHostEmergencyShortcut,
  type NativeComputerHostPermissionTarget,
} from '../../lib/native-client'
import { readErrorMessage } from './computer-desktop-protocol'
import { buildHostPermissionOnboarding } from './computer-host-permission-guide'
import { getComputerApprovalLabelKey } from './computers-page-model'

export interface ComputerHostLocalPanelProps {
  onComputerChanged?: () => void
  className?: string
}

const formatDateTime = (value: string | undefined, language: string): string => {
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

const formatPermissionState = (
  permission: string | undefined,
  t: (key: string) => string,
): string => {
  if (permission === 'granted') return t('computers.host.permissions.granted')
  if (permission === 'denied') return t('computers.host.permissions.denied')
  if (permission === 'not_applicable') return t('computers.host.permissions.notApplicable')
  return t('computers.host.permissions.unknown')
}

const StatusRow = ({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) => (
  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-4 py-3 first:border-t-0">
    <span className="text-sm text-muted-foreground">{label}</span>
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-sm text-foreground">{children}</div>
  </div>
)

export function ComputerHostLocalPanel({ onComputerChanged, className }: ComputerHostLocalPanelProps) {
  const { t, language } = useTranslation()
  const { confirm } = useAppDialog()
  const [status, setStatus] = useState<WorkerHostStatusResponse | null>(null)
  const [approval, setApproval] = useState<NativeComputerHostApprovalCode | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [emergencyShortcut, setEmergencyShortcut] = useState<NativeComputerHostEmergencyShortcut | null>(null)

  const refreshHost = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setLoading(true)
    }
    const result = await getComputerHostNativeStatus()
    if (!result.ok) {
      setStatus(null)
      setApproval(null)
      setError(result.unavailable ? t('computers.host.unavailable') : (result.error || t('computers.host.unavailable')))
      setLoading(false)
      return
    }
    const nextStatus = result.data ?? null
    setStatus(nextStatus)
    setError(null)
    if (nextStatus?.approvalStatus === 'pending_approval') {
      const approvalResult = await getComputerHostNativeApprovalCode()
      if (approvalResult.ok && approvalResult.data) {
        setApproval(approvalResult.data)
      } else {
        setApproval({
          approvalCode: nextStatus.approvalCode,
          approvalCodeExpiresAt: nextStatus.approvalCodeExpiresAt,
          approvalStatus: nextStatus.approvalStatus,
          computerId: nextStatus.computerId,
          name: nextStatus.name,
        })
      }
    } else {
      setApproval(null)
    }
    setLoading(false)
  }, [t])

  useEffect(() => {
    let cancelled = false
    void getComputerHostEmergencyShortcutNative().then((result) => {
      if (!cancelled && result.ok && result.data?.label) {
        setEmergencyShortcut(result.data)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    void refreshHost()
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshHost({ silent: true })
      }
    }, 15_000)
    const handleFocus = () => {
      void refreshHost({ silent: true })
    }
    window.addEventListener('focus', handleFocus)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', handleFocus)
    }
  }, [refreshHost])

  const runAction = async (action: string, task: () => Promise<void>) => {
    setBusyAction(action)
    setError(null)
    try {
      await task()
    } catch (actionError) {
      setError(readErrorMessage(actionError))
    } finally {
      setBusyAction(null)
    }
  }

  const handleEnroll = () => runAction('enroll', async () => {
    const enrollment = await api.createComputerEnrollment({})
    const enrolled = await enrollComputerHostNative({ enrollmentCode: enrollment.code })
    if (!enrolled.ok) {
      throw new Error(enrolled.error || t('computers.host.errors.enrollFailed'))
    }
    toast.success(t('computers.host.notices.enrolled'))
    await refreshHost()
    onComputerChanged?.()
  })

  const handleEnable = () => runAction('enable', async () => {
    const result = await enableComputerHostNative()
    if (!result.ok) {
      throw new Error(result.error || t('computers.host.errors.enableFailed'))
    }
    toast.success(t('computers.host.notices.enabled'))
    await refreshHost()
  })

  const handleRotateApprovalCode = () => runAction('rotate', async () => {
    const result = await rotateComputerHostNativeApprovalCode()
    if (!result.ok) {
      throw new Error(result.error || t('computers.host.errors.rotateFailed'))
    }
    toast.success(t('computers.host.notices.rotated'))
    await refreshHost()
  })

  const handleApproveLocally = () => runAction('approve', async () => {
    const computerId = status?.computerId || approval?.computerId
    const approvalCode = approval?.approvalCode?.trim() || ''
    if (!computerId || !approvalCode) {
      throw new Error(t('computers.host.errors.approvalCodeMissing'))
    }
    await api.approveComputer(computerId, { approvalCode, allowRemoteDesktop: true })
    toast.success(t('computers.host.notices.approved'))
    await refreshHost()
    onComputerChanged?.()
  })

  const handleEmergencyStop = () => runAction('emergency-stop', async () => {
    const result = await emergencyStopComputerHostNative()
    if (!result.ok) {
      throw new Error(result.error || t('computers.host.errors.emergencyStopFailed'))
    }
    toast.success(t('computers.host.notices.emergencyStopped'))
    await refreshHost()
  })

  const handleRefreshPermissions = () => runAction('refresh-permissions', async () => {
    const result = await refreshComputerHostPermissionsNative()
    if (!result.ok) {
      throw new Error(result.error || t('computers.host.errors.refreshPermissionsFailed'))
    }
    toast.success(t('computers.host.notices.permissionsRefreshed'))
    await refreshHost({ silent: true })
  })

  const handlePromptPermission = (target: NativeComputerHostPermissionTarget) => runAction(`prompt-${target}`, async () => {
    const result = await promptComputerHostPermissionNative(target)
    if (!result.ok) {
      throw new Error(result.error || t('computers.host.errors.promptPermissionFailed'))
    }
    await refreshHost({ silent: true })
  })

  const handleUnpair = async () => {
    const confirmed = await confirm({
      title: t('computers.host.unpairConfirmTitle'),
      description: t('computers.host.unpairConfirmDescription'),
      confirmText: t('computers.host.actions.unpair'),
      cancelText: t('computers.dialogs.cancel'),
      tone: 'danger',
    })
    if (!confirmed) return
    await runAction('unpair', async () => {
      const result = await unpairComputerHostNative()
      if (!result.ok) {
        throw new Error(result.error || t('computers.host.errors.unpairFailed'))
      }
      toast.success(t('computers.host.notices.unpaired'))
      await refreshHost()
      onComputerChanged?.()
    })
  }

  const handleOpenPermissionSettings = (target: NativeComputerHostPermissionTarget) => {
    void openComputerHostPermissionSettingsNative(target).then((result) => {
      if (!result.ok) {
        setError(result.error || t('computers.host.errors.openSettingsFailed'))
      }
    })
  }

  const screenPermission = status?.permissions?.screenRecording ?? status?.capabilities?.screen.permission
  const inputPermission = status?.permissions?.accessibility ?? status?.capabilities?.input.permission
  const permissionOnboarding = buildHostPermissionOnboarding({
    screenRecording: screenPermission,
    accessibility: inputPermission,
    driver: status?.driver,
    osFamily: status?.capabilities?.os.family,
  })
  const pendingApproval = Boolean(status?.computerId && status.approvalStatus === 'pending_approval')
  const hasComputer = Boolean(status?.computerId)

  return (
    <section className={cn('overflow-hidden rounded-xl border border-border bg-card text-card-foreground', className)}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t('computers.host.title')}</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('computers.host.description')}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void refreshHost()}
          disabled={loading || busyAction !== null}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          {t('computers.host.actions.refresh')}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="border-t border-border bg-muted/30 px-4 py-2 text-xs leading-5 text-rose-600 dark:text-rose-400">
          {error}
        </p>
      ) : null}

      {loading && !status ? (
        <p className="border-t border-border px-4 py-4 text-sm text-muted-foreground">{t('computers.host.loading')}</p>
      ) : !status ? (
        <div className="border-t border-border px-4 py-4 text-sm text-muted-foreground">
          {t('computers.host.unavailableDescription')}
        </div>
      ) : (
        <>
          <StatusRow label={t('computers.host.rows.localWorker')}>
            <span className={cn('inline-flex items-center gap-1.5', status.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')}>
              <span className={cn('h-1.5 w-1.5 rounded-full', status.connected ? 'bg-emerald-500' : 'bg-muted-foreground/50')} />
              {status.connected ? t('computers.host.workerConnected') : t('computers.host.workerDisconnected')}
            </span>
          </StatusRow>

          {!hasComputer ? (
            <div className="border-t border-border px-4 py-4">
              <p className="text-sm font-medium">{t('computers.host.unregisteredTitle')}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('computers.host.unregisteredDescription')}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleEnroll()}
                  disabled={busyAction !== null}
                >
                  {busyAction === 'enroll' ? t('computers.host.actions.enrolling') : t('computers.host.actions.register')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <StatusRow label={t('computers.host.rows.device')}>
                <span className="truncate font-medium">{status.name || t('computers.host.unnamedComputer')}</span>
                <span className="text-xs text-muted-foreground">
                  {t(getComputerApprovalLabelKey(status.approvalStatus ?? 'pending_approval'))}
                </span>
              </StatusRow>

              {pendingApproval ? (
                <div className="border-t border-border px-4 py-4">
                  <p className="text-sm font-medium">{t('computers.host.approvalCodeTitle')}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <code className="rounded-md border border-border-strong bg-muted px-3 py-1.5 font-mono text-lg font-semibold tracking-[0.18em]">
                      {approval?.approvalCode || t('computers.host.approvalCodeUnavailable')}
                    </code>
                    {approval?.approvalCodeExpiresAt ? (
                      <span className="text-xs text-muted-foreground">
                        {t('computers.host.approvalCodeExpires', {
                          time: formatDateTime(approval.approvalCodeExpiresAt, language),
                        })}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">{t('computers.host.approvalCodeRisk')}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('computers.host.approvalCodeOtherDevice')}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleApproveLocally()}
                      disabled={busyAction !== null || !approval?.approvalCode}
                    >
                      {busyAction === 'approve' ? t('computers.host.actions.approving') : t('computers.host.actions.approveThisComputer')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleRotateApprovalCode()}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'rotate' ? t('computers.host.actions.rotating') : t('computers.host.actions.rotateApprovalCode')}
                    </Button>
                  </div>
                </div>
              ) : null}

              <StatusRow label={t('computers.host.rows.hostSharing')}>
                {status.hostEnabled ? t('computers.host.sharingEnabled') : t('computers.host.sharingDisabled')}
                {status.reportingActive ? (
                  <span className="text-xs text-emerald-600 dark:text-emerald-400">{t('computers.host.reportingActive')}</span>
                ) : null}
              </StatusRow>

              {!status.featureFlagEnabled ? (
                <p className="border-t border-border px-4 py-2 text-xs leading-5 text-amber-600 dark:text-amber-400">
                  {t('computers.host.featureFlagPending')}
                </p>
              ) : null}

              {status.emergencyStoppedAt ? (
                <div className="border-t border-border bg-amber-500/5 px-4 py-3 text-xs leading-5 text-amber-700 dark:text-amber-300">
                  <p>
                    {t('computers.host.emergencyStoppedAt', {
                      time: formatDateTime(status.emergencyStoppedAt, language),
                    })}
                  </p>
                  <p className="mt-1">{t('computers.host.emergencyStoppedRecovery')}</p>
                  <div className="mt-2">
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => void handleEnable()}
                      disabled={busyAction !== null}
                    >
                      {busyAction === 'enable' ? t('computers.host.actions.enabling') : t('computers.host.actions.resumeSharing')}
                    </Button>
                  </div>
                </div>
              ) : null}

              {permissionOnboarding.applicable ? (
                <div className="border-t border-border px-4 py-4" data-host-permission-guide="true">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{t('computers.host.permissionGuide.title')}</p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('computers.host.permissionGuide.description')}</p>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void handleRefreshPermissions()}
                      disabled={busyAction !== null}
                    >
                      <RefreshCw className={cn('h-3 w-3', busyAction === 'refresh-permissions' && 'animate-spin')} />
                      {t('computers.host.permissionGuide.refresh')}
                    </Button>
                  </div>
                  <ol className="mt-3 space-y-2">
                    {permissionOnboarding.steps.map((step, index) => {
                      const labelKey = step.permission === 'screenRecording'
                        ? 'computers.host.rows.screenRecording'
                        : 'computers.host.rows.accessibility'
                      const promptBusy = busyAction === `prompt-${step.permission}`
                      return (
                        <li
                          key={step.permission}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                        >
                          <div className="flex min-w-0 items-start gap-2">
                            <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-[11px] font-semibold text-muted-foreground">
                              {step.completed ? '✓' : index + 1}
                            </span>
                            <div className="min-w-0">
                              <p className="text-xs font-medium">{t(labelKey)}</p>
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                {step.completed
                                  ? t('computers.host.permissionGuide.stepDone')
                                  : t(step.permission === 'screenRecording'
                                    ? 'computers.host.permissionGuide.screenStep'
                                    : 'computers.host.permissionGuide.accessibilityStep')}
                              </p>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={cn(
                              'inline-flex items-center gap-1 text-[11px]',
                              step.completed ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400',
                            )}>
                              {step.completed
                                ? <ShieldCheck className="h-3.5 w-3.5" />
                                : <ShieldAlert className="h-3.5 w-3.5" />}
                              {formatPermissionState(step.state, t)}
                            </span>
                            {!step.completed ? (
                              <>
                                <Button
                                  type="button"
                                  size="xs"
                                  onClick={() => void handlePromptPermission(step.permission)}
                                  disabled={busyAction !== null}
                                >
                                  {promptBusy ? t('computers.host.permissionGuide.requesting') : t('computers.host.permissionGuide.request')}
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => handleOpenPermissionSettings(step.permission)}
                                  disabled={busyAction !== null}
                                >
                                  {t('computers.host.actions.openSystemSettings')}
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </li>
                      )
                    })}
                  </ol>
                  {permissionOnboarding.showsRestartHint ? (
                    <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                      {t('computers.host.permissionGuide.restartHint')}
                    </p>
                  ) : null}
                  {permissionOnboarding.showsReauthorizationNotice ? (
                    <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                      {t('computers.host.permissionGuide.reauthorizationNotice')}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <StatusRow label={t('computers.host.rows.screenRecording')}>
                <span className="inline-flex items-center gap-1.5 text-xs">
                  {screenPermission === 'granted'
                    ? <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    : <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                  {formatPermissionState(screenPermission, t)}
                </span>
                {screenPermission !== 'granted' && screenPermission !== 'not_applicable' ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => handleOpenPermissionSettings('screenRecording')}
                  >
                    {t('computers.host.actions.openSystemSettings')}
                  </Button>
                ) : null}
              </StatusRow>

              <StatusRow label={t('computers.host.rows.accessibility')}>
                <span className="inline-flex items-center gap-1.5 text-xs">
                  {inputPermission === 'granted'
                    ? <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    : <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />}
                  {formatPermissionState(inputPermission, t)}
                </span>
                {inputPermission !== 'granted' && inputPermission !== 'not_applicable' ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => handleOpenPermissionSettings('accessibility')}
                  >
                    {t('computers.host.actions.openSystemSettings')}
                  </Button>
                ) : null}
              </StatusRow>

              {status.capabilities?.input.secureDesktopUnsupported ? (
                <p className="border-t border-border px-4 py-2 text-xs leading-5 text-muted-foreground">
                  {t('computers.host.secureDesktopNotice')}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
                {!status.hostEnabled ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleEnable()}
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'enable' ? t('computers.host.actions.enabling') : t('computers.host.actions.enableSharing')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleEmergencyStop()}
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'emergency-stop' ? t('computers.host.actions.stopping') : t('computers.host.actions.emergencyStop')}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleUnpair()}
                  disabled={busyAction !== null}
                  className="border-rose-500/30 text-rose-600 hover:bg-rose-500/10 hover:text-rose-600 dark:text-rose-400"
                >
                  {busyAction === 'unpair' ? t('computers.host.actions.unpairing') : t('computers.host.actions.unpair')}
                </Button>
              </div>
              <p className="border-t border-border px-4 py-2 text-[11px] leading-5 text-muted-foreground">
                {emergencyShortcut
                  ? t('computers.host.emergencyShortcut', { shortcut: emergencyShortcut.label })
                  : t('computers.host.emergencyShortcutUnavailable')}
              </p>
            </>
          )}
        </>
      )}
    </section>
  )
}
