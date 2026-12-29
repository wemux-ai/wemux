// [INPUT]: Owner Computer DTO, same-account BOT list, existing bindings CRUD APIs, and permission patch API.
// [OUTPUT]: Computer <-> BOT binding panel with add/remove, permission toggles, isolation root hint, and shared-OS warning.
// [POS]: Computer detail binding surface (P2); usable from /computers console and BOT settings entrypoints.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useMemo, useState } from 'react'
import { LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { BotComputerPermissions, ComputerBotBindingDto, ComputerDto } from '@shared/types'
import { Button } from '../ui/button'
import { useTranslation } from '../../lib/i18n/react'
import { api } from '../../lib/api'
import { readErrorMessage } from './computer-desktop-protocol'

export interface ComputerBotBindingsPanelProps {
  computer: ComputerDto
  className?: string
  onBindingsChanged?: () => void
}

const DEFAULT_NEW_PERMISSIONS: BotComputerPermissions = {
  enabled: true,
  screenshot: true,
  windowInfo: true,
  input: true,
  launchApps: 'ask',
  sensitiveActions: 'ask',
}

export function ComputerBotBindingsPanel({
  computer,
  className,
  onBindingsChanged,
}: ComputerBotBindingsPanelProps) {
  const { t } = useTranslation()
  const [bindings, setBindings] = useState<ComputerBotBindingDto[]>([])
  const [agents, setAgents] = useState<Array<{ id: string; name: string; avatarUrl?: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedAgentId, setSelectedAgentId] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [bindingResponse, agentResponse] = await Promise.all([
        api.listComputerBindings(computer.id),
        api.listAgents(),
      ])
      setBindings(bindingResponse.bindings ?? [])
      setAgents((agentResponse.agents ?? []).map((agent) => ({
        id: agent.id,
        name: agent.name,
      })))
      setError(null)
    } catch (loadError) {
      setError(readErrorMessage(loadError))
    } finally {
      setLoading(false)
    }
  }, [computer.id])

  useEffect(() => {
    void load()
  }, [load])

  const boundAgentIds = useMemo(() => new Set(bindings.map((binding) => binding.agentId)), [bindings])
  const availableAgents = useMemo(() => agents.filter((agent) => !boundAgentIds.has(agent.id)), [agents, boundAgentIds])
  const allowAgentControl = computer.accessPolicy.allowAgentControl === true

  useEffect(() => {
    if (selectedAgentId && availableAgents.some((agent) => agent.id === selectedAgentId)) {
      return
    }
    setSelectedAgentId(availableAgents[0]?.id ?? '')
  }, [availableAgents, selectedAgentId])

  const createBinding = async () => {
    if (!selectedAgentId) return
    setBusyKey('create')
    try {
      await api.createComputerBinding(computer.id, {
        agentId: selectedAgentId,
        permissions: DEFAULT_NEW_PERMISSIONS,
      })
      toast.success(t('computers.bindings.notices.bound'))
      await load()
      onBindingsChanged?.()
    } catch (createError) {
      toast.error(readErrorMessage(createError))
    } finally {
      setBusyKey(null)
    }
  }

  const updatePermissions = async (binding: ComputerBotBindingDto, patch: Partial<BotComputerPermissions>) => {
    if (!binding.bindingId) return
    const key = `update:${binding.bindingId}`
    setBusyKey(key)
    try {
      await api.updateComputerBinding(computer.id, binding.bindingId, { permissions: patch })
      await load()
      onBindingsChanged?.()
    } catch (updateError) {
      toast.error(readErrorMessage(updateError))
    } finally {
      setBusyKey(null)
    }
  }

  const revokeBinding = async (binding: ComputerBotBindingDto) => {
    if (!binding.bindingId) return
    setBusyKey(`delete:${binding.bindingId}`)
    try {
      await api.deleteComputerBinding(computer.id, binding.bindingId)
      toast.success(t('computers.bindings.notices.revoked'))
      await load()
      onBindingsChanged?.()
    } catch (revokeError) {
      toast.error(readErrorMessage(revokeError))
    } finally {
      setBusyKey(null)
    }
  }

  const permissions = (binding: ComputerBotBindingDto): BotComputerPermissions => ({
    ...DEFAULT_NEW_PERMISSIONS,
    ...(binding.permissions ?? {}),
  })

  return (
    <section
      className={className}
      data-computer-bindings-panel="true"
    >
      <div className="mb-3">
        <h2 className="text-sm font-semibold">{t('computers.bindings.title')}</h2>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t('computers.bindings.description')}</p>
      </div>

      {!allowAgentControl ? (
        <p className="mb-3 rounded-md border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
          {t('computers.bindings.allowAgentControlOff')}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mb-3 text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          {t('computers.bindings.loading')}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedAgentId}
              onChange={(event) => setSelectedAgentId(event.target.value)}
              disabled={!allowAgentControl || availableAgents.length === 0 || busyKey !== null}
              className="h-8 min-w-[180px] rounded-md border border-border bg-background px-2 text-xs text-foreground disabled:opacity-50"
              aria-label={t('computers.bindings.selectAgent')}
            >
              {availableAgents.length === 0 ? (
                <option value="">{t('computers.bindings.noAvailableBots')}</option>
              ) : availableAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>{agent.name}</option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              disabled={!allowAgentControl || !selectedAgentId || busyKey !== null}
              onClick={() => void createBinding()}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('computers.bindings.bindBot')}
            </Button>
          </div>

          {bindings.length === 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              {t('computers.bindings.empty')}
            </p>
          ) : (
            <div className="space-y-2">
              {bindings.map((binding) => {
                const perms = permissions(binding)
                const busy = busyKey === `update:${binding.bindingId}` || busyKey === `delete:${binding.bindingId}`
                return (
                  <div key={binding.bindingId ?? binding.agentId} className="rounded-lg border border-border bg-background/60 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{binding.agentName || binding.agentId}</span>
                          <span className="rounded border border-border px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                            {binding.status ?? 'active'}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={`~/.wemux/computers/${computer.id}/bots/${binding.agentId}/`}>
                          {`~/.wemux/computers/${computer.id}/bots/${binding.agentId}/`}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void revokeBinding(binding)}
                        className="text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('computers.bindings.unbind')}
                      </Button>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={perms.enabled}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { enabled: event.target.checked })}
                        />
                        <span>{t('computers.bindings.permissions.enabled')}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={perms.screenshot}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { screenshot: event.target.checked })}
                        />
                        <span>{t('computers.bindings.permissions.screenshot')}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={perms.windowInfo}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { windowInfo: event.target.checked })}
                        />
                        <span>{t('computers.bindings.permissions.windowInfo')}</span>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={perms.input}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { input: event.target.checked })}
                        />
                        <span>{t('computers.bindings.permissions.input')}</span>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-muted-foreground">{t('computers.bindings.permissions.launchApps')}</span>
                        <select
                          value={perms.launchApps}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { launchApps: event.target.value as BotComputerPermissions['launchApps'] })}
                          className="h-7 rounded border border-border bg-background px-1.5 text-xs"
                        >
                          <option value="deny">{t('computers.bindings.launchApps.deny')}</option>
                          <option value="ask">{t('computers.bindings.launchApps.ask')}</option>
                          <option value="allow">{t('computers.bindings.launchApps.allow')}</option>
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-muted-foreground">{t('computers.bindings.permissions.sensitiveActions')}</span>
                        <select
                          value={perms.sensitiveActions}
                          disabled={busy}
                          onChange={(event) => void updatePermissions(binding, { sensitiveActions: event.target.value as BotComputerPermissions['sensitiveActions'] })}
                          className="h-7 rounded border border-border bg-background px-1.5 text-xs"
                        >
                          <option value="ask">{t('computers.bindings.sensitiveActions.ask')}</option>
                          <option value="deny">{t('computers.bindings.sensitiveActions.deny')}</option>
                        </select>
                      </label>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <p className="text-[11px] leading-5 text-muted-foreground">{t('computers.bindings.isolationNote')}</p>
        </div>
      )}
    </section>
  )
}
