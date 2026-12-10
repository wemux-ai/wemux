/**
 * [INPUT]: Custom Agent draft data and control callbacks shared by its detail panels.
 * [OUTPUT]: Grok-like Bot identity helpers (name/avatar/tags) and reduced user-facing settings tabs.
 * [POS]: Keeps Agent settings navigation consistent across the Agent control-center surface.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import type { ReactNode } from 'react'
import { AGENT_TYPES, VISIBLE_AGENT_TYPES, getRuntimeDescriptor } from '@shared/agent-type'
import type { SkillRecord } from '@shared/skill'
import type { AppState, CollaborationWorkspace, RuntimeId } from '@shared/types'
import { Activity, BrainCircuit, Cable, Cpu, FolderOpen, Inbox, Layers3, MessageSquareText, Radio, Sparkles, Waypoints } from 'lucide-react'
import type { CustomAgentAuditEntry, CustomAgentAuditSummary } from './custom-agent-activity-panel'
import { RuntimeLabel } from '../runtime/runtime-icons'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { Textarea } from '../ui/textarea'
import {
  type CustomAgentDraft,
  type CustomAgentDraftValidation,
} from '../../lib/custom-agent'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'
import type {
  AgentHeartbeatRecord,
  AgentRecord,
  AgentTaskRecord,
  AgentWorkdirFileEntry,
  AgentWorkdirReadResult,
  AgentWorkdirSummary,
} from '../../lib/api'

export type SettingsTab = 'overview' | 'model' | 'advanced' | 'runtime' | 'skills' | 'mcp' | 'channels' | 'workspace' | 'workdir' | 'files' | 'mind' | 'heartbeat' | 'chat' | 'inbox' | 'activity'

export type CustomAgentDetailPanelProps = {
  creating: boolean
  selectedAgent: AgentRecord | null
  selectedAgentId: string
  /** Owner-wide resolved Main Bot id (saved isPrimary, else oldest enabled custom Bot). */
  primaryAgentId?: string
  telegramWebhookUrl: string
  feishuEventCallbackUrl: string
  wecomCallbackUrl: string
  whatsappCallbackUrl: string
  telegramWebhookInfo: {
    url: string
    hasCustomCertificate: boolean
    pendingUpdateCount: number
    lastErrorDate?: number
    lastErrorMessage: string
    maxConnections?: number
    allowedUpdates: string[]
  } | null
  workdirSummary: AgentWorkdirSummary | null
  workdirFiles: AgentWorkdirFileEntry[]
  workdirLoading: boolean
  workdirRefreshing: boolean
  draft: CustomAgentDraft
  validation: CustomAgentDraftValidation
  activeTab: SettingsTab
  availableSkills: SkillRecord[]
  suggestedSkills: SkillRecord[]
  suggestedMcpServers: AppState['config']['mcpServers']
  avatarStorage: { configured: boolean; driver: string; bucket: string; maxFileSizeMb: number; acceptedTypes: string[] }
  avatarBusy: boolean
  manualSkillName: string
  manualMcpName: string
  manualMcpTarget: string
  collaborationWorkspaces: CollaborationWorkspace[]
  state: AppState
  tasks: AgentTaskRecord[]
  heartbeats: AgentHeartbeatRecord[]
  auditEntries: CustomAgentAuditEntry[]
  auditSummary: CustomAgentAuditSummary
  skillQuery: string
  mcpQuery: string
  onTabChange: (tab: SettingsTab) => void
  onSave: () => Promise<void>
  onDraftChange: (updater: (current: CustomAgentDraft) => CustomAgentDraft) => void
  onSkillQueryChange: (value: string) => void
  onUploadAvatar: (file: File) => Promise<void>
  onManualSkillNameChange: (value: string) => void
  onAddManualSkill: () => void
  onAddSkillFromCatalog: (skill: SkillRecord) => void
  onUpdateSkill: (skillId: string, updater: (current: CustomAgentDraft['skills'][number]) => CustomAgentDraft['skills'][number]) => void
  onRemoveSkill: (skillId: string) => void
  onMcpQueryChange: (value: string) => void
  onManualMcpNameChange: (value: string) => void
  onManualMcpTargetChange: (value: string) => void
  onAddManualMcp: () => void
  onAddMcpFromGlobal: (server: AppState['config']['mcpServers'][number]) => void
  onUpdateMcp: (serverId: string, updater: (current: CustomAgentDraft['mcpServers'][number]) => CustomAgentDraft['mcpServers'][number]) => void
  onRemoveMcp: (serverId: string) => void
  onToggleProjectId: (projectId: string) => void
  onToggleWorkspaceId: (workspaceId: string) => void
  onDeleteTelegramWebhook: () => void
  onDisconnectFeishu: () => Promise<boolean>
  onDisconnectWechat: () => Promise<boolean>
  onEnsureWorkdir: () => Promise<void>
  onRefreshWorkdir: () => Promise<void>
  onCleanupWorkdir: () => Promise<void>
  onReadWorkdirFile: (relativePath: string) => Promise<AgentWorkdirReadResult>
  onDownloadWorkdirFile: (relativePath: string) => Promise<void>
  onDeleteWorkdirFile: (relativePath: string) => Promise<void>
}

export function buildCustomAgentTabs(t: (key: string) => string): Array<{ id: SettingsTab; label: string; icon: typeof Layers3 }> {
  // User-facing tabs only; model/runtime/skills/MCP/channels remain in types and backend data.
  return [
    { id: 'overview', label: t('agents.custom.tabs.overview'), icon: Layers3 },
    { id: 'mind', label: t('agents.custom.tabs.overview'), icon: Sparkles },
    { id: 'chat', label: t('agents.custom.tabs.chat'), icon: MessageSquareText },
    { id: 'inbox', label: 'Inbox', icon: Inbox },
    { id: 'activity', label: t('agents.custom.tabs.activity'), icon: Activity },
  ]
}

export function buildCustomAgentRuntimeOptions(
  t: (key: string) => string,
  extraRuntimeIds: RuntimeId[] = [],
): Array<{ value: RuntimeId; label: ReactNode }> {
  const runtimeOptions: Array<{ value: RuntimeId; label: ReactNode }> = VISIBLE_AGENT_TYPES.map((runtimeId) => ({
    value: runtimeId,
    label: <RuntimeLabel runtime={runtimeId} size={14} />,
  }))

  const supportedRuntimeIds = new Set<RuntimeId>(AGENT_TYPES)
  const unavailableRuntimeOptions: Array<{ value: RuntimeId; label: ReactNode }> = Array.from(new Set(extraRuntimeIds))
    .filter((runtimeId) => !supportedRuntimeIds.has(runtimeId))
    .map((runtimeId) => ({
      value: runtimeId,
      label: (
        <span className="inline-flex items-center gap-1.5">
          <RuntimeLabel runtime={runtimeId} size={14} />
          <span>{t('agents.custom.runtimeOptions.unavailableSuffix')}</span>
        </span>
      ),
    }))

  return [...runtimeOptions, ...unavailableRuntimeOptions]
}

export function buildCustomAgentSkillScopeLabels(t: (key: string) => string): Record<'agent' | 'project' | 'workspace', string> {
  return {
    agent: t('agents.custom.skillScope.agent'),
    project: t('agents.custom.skillScope.project'),
    workspace: t('agents.custom.skillScope.workspace'),
  }
}

export function buildCustomAgentSkillApprovalLabels(t: (key: string) => string): Record<'auto' | 'approval', string> {
  return {
    auto: t('agents.custom.skillApproval.auto'),
    approval: t('agents.custom.skillApproval.approval'),
  }
}

export function buildCustomAgentMcpTransportLabels(): Record<'http' | 'sse' | 'stdio' | 'custom', string> {
  return {
    http: 'http',
    sse: 'sse',
    stdio: 'stdio',
    custom: 'custom',
  }
}

export function buildCustomAgentMcpCapabilityLabels(): Record<'resources' | 'resources+tools', string> {
  return {
    resources: 'resources',
    'resources+tools': 'resources + tools',
  }
}

export const getAgentInitials = (name: string) => {
  const normalized = name.trim()
  return (normalized || 'Agent').slice(0, 2).toUpperCase()
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="space-y-2">
      <span className="text-sm font-medium text-zinc-200">{label}</span>
      {children}
    </label>
  )
}

export function ToggleField({
  title,
  description,
  checked,
  onCheckedChange,
}: {
  title: string
  description: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-zinc-100">{title}</p>
          <Badge
            variant="outline"
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px]',
              checked
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-zinc-700 bg-zinc-900 text-zinc-400',
            )}
          >
            {checked ? t('agents.custom.detail.status.enabled') : t('agents.custom.detail.status.disabled')}
          </Badge>
        </div>
        <p className="mt-1 text-xs leading-5 text-zinc-500">{description}</p>
      </div>
      <div className="flex shrink-0 items-center">
        <Switch
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-label={title}
          className={cn(
            'border border-zinc-700 bg-zinc-900 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.02)]',
            checked
              ? 'data-[state=checked]:border-emerald-400/40 data-[state=checked]:bg-emerald-500'
              : 'data-[state=unchecked]:bg-zinc-800',
          )}
        />
      </div>
    </div>
  )
}

export function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-3">
      <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">{label}</p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-200">{value}</p>
    </div>
  )
}

export function SectionHeader({
  description,
  icon,
  title,
}: {
  icon: ReactNode
  title: string
  description: string
}) {
  return (
    <div>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
        {icon}
        {title}
      </h3>
      {description ? <p className="mt-1 text-xs leading-5 text-zinc-500">{description}</p> : null}
    </div>
  )
}

export function NoticeBlock({
  title,
  tone,
  items,
}: {
  title: string
  tone: 'warning' | 'error'
  items: string[]
}) {
  return (
    <div
      className={cn(
        'rounded-xl border px-4 py-3',
        tone === 'error'
          ? 'border-rose-500/20 bg-rose-500/10 text-rose-100'
          : 'border-amber-500/20 bg-amber-500/10 text-amber-100',
      )}
    >
      <p className="text-sm font-medium">{title}</p>
      <div className="mt-2 space-y-1 text-xs leading-5">
        {items.map((item) => (
          <p key={item}>- {item}</p>
        ))}
      </div>
    </div>
  )
}

export function EmptyCard({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-5 text-sm text-zinc-500">
      {text}
    </div>
  )
}

export function CreateWizardPanel({
  draft,
  onCreate,
  onDraftChange,
}: {
  draft: CustomAgentDraft
  onCreate: () => Promise<void>
  onDraftChange: (updater: (current: CustomAgentDraft) => CustomAgentDraft) => void
}) {
  const { language, t } = useTranslation()
  // Access modes stay enabled by default; create UI no longer exposes them.
  const canCreate = Boolean(draft.name.trim())

  return (
    <div className="rounded-xl border border-zinc-800 bg-[#09090b] p-4">
      <SectionHeader
        icon={<Sparkles className="h-4 w-4" />}
        title={t('agents.custom.wizard.title')}
        description={language === 'zh'
          ? '只需要名字、头像和标签。职责与规则在聊天里告诉它，它会自己记住。'
          : 'Only name, avatar, and tags. Tell it what to do in chat — it remembers.'}
      />

      <div className="mt-4 space-y-3">
        <Field label={`${language === 'zh' ? 'Bot 名称' : 'Bot name'} *`}>
          <Input
            value={draft.name}
            onChange={(event) => onDraftChange((current) => ({ ...current, name: event.target.value }))}
            placeholder={language === 'zh' ? '例如：发布检查员' : 'Example: Release reviewer'}
          />
        </Field>
        <Field label={language === 'zh' ? '头像 URL（可选）' : 'Avatar URL (optional)'}>
          <Input
            value={draft.avatarUrl}
            onChange={(event) => onDraftChange((current) => ({ ...current, avatarUrl: event.target.value }))}
            placeholder={language === 'zh' ? '粘贴头像链接，或创建后再选内置头像' : 'Paste an avatar URL, or pick a built-in one after create'}
          />
        </Field>
        <Field label={language === 'zh' ? '标签（可选，逗号分隔）' : 'Tags (optional, comma separated)'}>
          <Input
            value={draft.tagsText.replace(/\n/g, ', ')}
            onChange={(event) => onDraftChange((current) => ({
              ...current,
              tagsText: event.target.value
                .split(/[,\n]/)
                .map((item) => item.trim())
                .filter(Boolean)
                .join('\n'),
            }))}
            placeholder={language === 'zh' ? '例如：研发, 助理' : 'Example: eng, assistant'}
          />
        </Field>
      </div>

      <div className="mt-5 flex items-center justify-between gap-3 border-t border-zinc-800 pt-4">
        <p className="text-xs text-zinc-500">
          {canCreate
            ? (language === 'zh' ? '创建后直接开始聊天；模型与渠道等配置仍在背后生效，不再作为设置项。' : 'Chat right after creation. Models and channels stay behind the scenes.')
            : (language === 'zh' ? '填好名称即可创建。' : 'Enter a name to create.')}
        </p>
        <Button type="button" disabled={!canCreate} onClick={() => void onCreate()} className="bg-zinc-100 text-zinc-950 hover:bg-zinc-200">
          {language === 'zh' ? '创建并开始对话' : 'Create and start chatting'}
        </Button>
      </div>
    </div>
  )
}
