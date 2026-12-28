/**
 * [INPUT]: 项目创建草稿、工作区可见性与 GitHub/Git 凭证选项，以及表单回调。
 * [OUTPUT]: 纯展示的项目创建/克隆弹窗内容（头部/表单/底部），不渲染执行节点或目录选择。
 * [POS]: 项目创建弹窗纯视图层，便于 SSR 回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { Dispatch, SetStateAction } from 'react'
import { ExternalLink, GitFork, Github, Link, Loader2, Plus } from 'lucide-react'
import type { CollaborationWorkspace, GitCredentialSummary, GitHubAppInstallationSummary, GitHubAppRepositorySummary } from '../../lib/api'
import { ProjectColorField } from '../project-color-field'
import { Button } from '../ui/button'
import { DialogBody, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/native-select'
import { SearchableSelect, type SearchableSelectOption } from '../ui/searchable-select'

export type CreateProjectMode = 'create' | 'clone'
export type CreateProjectCloneSource = 'github-app' | 'manual'

export type CreateProjectDraft = {
  name: string
  color: string
  gitUrl: string
  cloneSource: CreateProjectCloneSource
  gitBindingMode: 'credential' | 'github-app' | 'none'
  gitCredentialId: string
  githubInstallationId: string
  githubRepositoryId: string
  githubRepositoryName: string
  visibility: 'private' | 'workspace'
  workspaceId: string
}

export type CreateProjectModalContentProps = {
  mode: CreateProjectMode
  flow: 'default' | 'onboarding'
  draft: CreateProjectDraft
  setMode: Dispatch<SetStateAction<CreateProjectMode>>
  setDraft: Dispatch<SetStateAction<CreateProjectDraft>>
  workspaces: CollaborationWorkspace[]
  hasWorkspaceChoices: boolean
  currentWorkspace: CollaborationWorkspace | null
  githubAppInstallations: GitHubAppInstallationSummary[]
  githubAppConfigured: boolean
  githubRepositories: GitHubAppRepositorySummary[]
  githubRepositoriesLoading: boolean
  githubRepositoriesScope: 'all' | 'installation'
  githubRepositoryOptions: SearchableSelectOption[]
  selectedGitHubRepository: GitHubAppRepositorySummary | null
  filteredCredentials: GitCredentialSummary[]
  credentialRepoHost: string
  onNameChange: (name: string) => void
  onGitUrlChange: (gitUrl: string) => void
  onGitBindingModeChange: (mode: CreateProjectDraft['gitBindingMode']) => void
  onCloneSourceChange: (source: CreateProjectCloneSource) => void
  onGitHubRepositoryChange: (repositoryId: string) => void
  onGoToSettingsGit: () => void
  busy: boolean
  isCloning: boolean
  onSubmit: () => void | Promise<void>
  onCancel: () => void
}

export function CreateProjectModalContent({
  mode,
  flow,
  draft,
  setMode,
  setDraft,
  workspaces,
  hasWorkspaceChoices,
  currentWorkspace,
  githubAppInstallations,
  githubAppConfigured,
  githubRepositories,
  githubRepositoriesLoading,
  githubRepositoriesScope,
  githubRepositoryOptions,
  selectedGitHubRepository,
  filteredCredentials,
  credentialRepoHost,
  onNameChange,
  onGitUrlChange,
  onGitBindingModeChange,
  onCloneSourceChange,
  onGitHubRepositoryChange,
  onGoToSettingsGit,
  busy,
  isCloning,
  onSubmit,
  onCancel,
}: CreateProjectModalContentProps) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {mode === 'clone' ? <GitFork size={18} /> : <Plus size={18} />}
          {mode === 'clone' ? (flow === 'onboarding' ? '克隆第一个项目' : 'Git Clone') : (flow === 'onboarding' ? '创建第一个空项目' : '新建空项目')}
        </DialogTitle>
      </DialogHeader>

      <DialogBody className="space-y-4">
      <div className="flex gap-2 rounded-xl bg-zinc-950 p-1">
        <Button
          variant="ghost"
          size="sm"
          className={`flex-1 rounded-lg ${mode === 'create' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500'}`}
          onClick={() => setMode('create')}
        >
          空项目
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={`flex-1 rounded-lg ${mode === 'clone' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500'}`}
          onClick={() => {
            setMode('clone')
            setDraft((current) => current.cloneSource === 'github-app'
              ? current
              : {
                  ...current,
                  cloneSource: 'github-app',
                  gitBindingMode: 'github-app',
                  githubInstallationId: current.githubInstallationId || (githubAppInstallations.length === 1 ? String(githubAppInstallations[0].installationId) : ''),
                })
          }}
        >
          Git Clone
        </Button>
      </div>

      <div className="grid gap-4 py-3">
        {mode === 'clone' && (
          <div className="grid gap-4">
            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-500">仓库来源</label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: 'github-app' as const, label: 'GitHub 授权仓库', icon: Github },
                  { value: 'manual' as const, label: '手动输入 URL', icon: Link },
                ].map((option) => {
                  const Icon = option.icon
                  const active = draft.cloneSource === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onCloneSourceChange(option.value)}
                      className={`flex h-16 items-center gap-3 rounded-lg border px-3 text-left text-sm font-medium transition-colors ${
                        active
                          ? 'border-emerald-500/60 bg-emerald-500/10 text-zinc-50'
                          : 'border-zinc-800 bg-zinc-950/90 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100'
                      }`}
                    >
                      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${active ? 'bg-emerald-400 text-zinc-950' : 'bg-zinc-900 text-zinc-500'}`}>
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 truncate">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {draft.cloneSource === 'github-app' ? (
              <div className="grid gap-4">
                {githubAppInstallations.length > 0 || githubRepositoriesScope === 'all' ? (
                  <>
                    {githubRepositoriesScope === 'all' ? (
                      <div className="space-y-2">
                        <label className="flex items-center gap-2 text-xs font-medium text-zinc-500">
                          {githubRepositoriesLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Github className="h-3.5 w-3.5" />}
                          有权限的仓库（含协作 / 组织仓库）
                        </label>
                        <SearchableSelect
                          value={draft.githubRepositoryId}
                          options={githubRepositoryOptions}
                          placeholder={githubRepositoriesLoading ? '正在读取授权仓库' : githubRepositories.length > 0 ? '选择仓库' : '没有可用仓库'}
                          searchPlaceholder="搜索仓库"
                          emptyText={githubRepositoriesLoading ? '正在读取授权仓库' : '没有匹配的仓库'}
                          disabled={githubRepositoriesLoading || githubRepositories.length < 1}
                          onChange={onGitHubRepositoryChange}
                        />
                        {selectedGitHubRepository ? (
                          <p className="truncate text-xs text-zinc-500">{selectedGitHubRepository.cloneUrl}</p>
                        ) : null}
                        <p className="text-xs text-zinc-600">
                          已授权 GitHub 账号：可读取你被邀请协作、所在组织的仓库（对方账号/组织也需要安装本 App 并授权该仓库）。
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="space-y-2">
                          <label className="text-xs font-medium text-zinc-500">GitHub 账号 / 组织</label>
                      <SearchableSelect
                        value={draft.githubInstallationId}
                        options={githubAppInstallations.map((installation) => ({
                          value: String(installation.installationId),
                          label: installation.accountLogin,
                          description: `${installation.providerHost} · ${installation.repositorySelection}`,
                          keywords: [installation.accountLogin, installation.providerHost, String(installation.installationId)],
                        }))}
                        placeholder="选择 GitHub 授权"
                        searchPlaceholder="搜索 GitHub 授权"
                        emptyText="没有匹配的 GitHub 授权"
                        onChange={(value) => setDraft((current) => ({
                          ...current,
                          githubInstallationId: value,
                          githubRepositoryId: '',
                          githubRepositoryName: '',
                          gitUrl: '',
                        }))}
                      />
                    </div>

                    {draft.githubInstallationId ? (
                      <div className="space-y-2">
                        <label className="flex items-center gap-2 text-xs font-medium text-zinc-500">
                          {githubRepositoriesLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Github className="h-3.5 w-3.5" />}
                          授权仓库
                        </label>
                        <SearchableSelect
                          value={draft.githubRepositoryId}
                          options={githubRepositoryOptions}
                          placeholder={githubRepositoriesLoading ? '正在读取授权仓库' : githubRepositories.length > 0 ? '选择仓库' : '没有可用仓库'}
                          searchPlaceholder="搜索仓库"
                          emptyText={githubRepositoriesLoading ? '正在读取授权仓库' : '没有匹配的仓库'}
                          disabled={githubRepositoriesLoading || githubRepositories.length < 1}
                          onChange={onGitHubRepositoryChange}
                        />
                        {selectedGitHubRepository ? (
                          <p className="truncate text-xs text-zinc-500">{selectedGitHubRepository.cloneUrl}</p>
                        ) : null}
                      </div>
                    ) : null}
                    <p className="text-xs text-zinc-600">
                      目前只能看到当前账号自己的仓库。想读取被邀请协作的仓库？
                      <button type="button" className="ml-1 text-zinc-300 underline hover:text-zinc-100" onClick={() => onGoToSettingsGit()}>
                        去设置页授权 GitHub 账号
                      </button>
                    </p>
                  </>
                )}
                  </>
                ) : (
                  <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-4">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-950">
                        <Github className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-zinc-100">连接 GitHub 后直接选择仓库</p>
                        <p className="mt-1 text-xs text-zinc-500">
                          授权完成后，Wemux 会在这里列出可访问仓库，不需要再去 GitHub 复制 clone URL。
                        </p>
                        {!githubAppConfigured ? (
                          <p className="mt-2 text-xs text-amber-300">GitHub App 尚未配置，请先配置 server 环境变量。</p>
                        ) : null}
                        <div className="mt-3">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => onGoToSettingsGit()}
                            disabled={!githubAppConfigured}
                          >
                            <ExternalLink className="mr-2 h-4 w-4" />
                            去设置页绑定 GitHub
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid gap-4">
                <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-500">Git 仓库 URL</label>
              <Input
                placeholder="https://github.com/user/repo.git"
                value={draft.gitUrl}
                onChange={(e) => onGitUrlChange(e.target.value)}
                className="border-zinc-800 bg-zinc-950"
              />
            </div>

                <div className="space-y-2">
                  <label className="text-xs font-medium text-zinc-500">访问方式（可选）</label>
                  <NativeSelect
                    value={draft.gitBindingMode}
                    onChange={(event) => onGitBindingModeChange(event.target.value as CreateProjectDraft['gitBindingMode'])}
                    options={[
                      { value: 'none', label: '不显式绑定' },
                      { value: 'credential', label: 'PAT / SSH 身份' },
                      { value: 'github-app', label: 'GitHub App Installation' },
                    ]}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <div className="space-y-2">
          <label className="text-xs font-medium text-zinc-500">项目名称</label>
          <Input
            placeholder="例如: my-awesome-project"
            value={draft.name}
            onChange={(e) => onNameChange(e.target.value)}
            className="border-zinc-800 bg-zinc-950"
          />
        </div>

        {hasWorkspaceChoices ? (
          <>
            {!currentWorkspace ? (
              <div className="space-y-2">
                <label className="text-xs font-medium text-zinc-500">所属组织</label>
                <SearchableSelect
                  value={draft.workspaceId}
                  options={workspaces.map((workspace) => ({
                    value: workspace.id,
                    label: workspace.name,
                    description: workspace.description || '共享项目、模型、Skills 和 MCP',
                  }))}
                  placeholder="选择组织"
                  searchPlaceholder="搜索组织"
                  emptyText="没有匹配的组织"
                  onChange={(workspaceId) => setDraft((current) => ({
                    ...current,
                    workspaceId,
                    visibility: workspaceId ? current.visibility : 'private',
                  }))}
                />
              </div>
            ) : null}

            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-500">可见性</label>
              <SearchableSelect
                value={draft.visibility}
                options={[
                  { value: 'private', label: '仅自己可见' },
                  { value: 'workspace', label: '共享到当前组织' },
                ]}
                placeholder="选择可见性"
                searchPlaceholder="搜索可见性"
                emptyText="没有匹配项"
                onChange={(visibility) => setDraft((current) => ({
                  ...current,
                  visibility: visibility === 'workspace' && !current.workspaceId ? 'private' : (visibility as 'private' | 'workspace'),
                }))}
              />
              {draft.visibility === 'workspace' && !draft.workspaceId ? (
                <p className="text-xs text-amber-400">要共享到组织，先选择一个组织。</p>
              ) : null}
            </div>
          </>
        ) : null}

        {mode === 'clone' && draft.cloneSource === 'manual' && draft.gitBindingMode === 'credential' && (
          <div className="space-y-2">
            <label className="text-xs font-medium text-zinc-500">PAT / SSH 身份</label>
            <SearchableSelect
              value={draft.gitCredentialId}
              options={[
                { value: '', label: '暂不绑定' },
                ...filteredCredentials.map((credential) => ({
                  value: credential.id,
                  label: `${credential.label} · ${credential.name}`,
                  description: `${credential.provider.toUpperCase()} · ${credential.host} · ${credential.authMode.toUpperCase()}${credential.isDefault ? ' · 默认' : ''}`,
                  keywords: [credential.email, credential.host],
                })),
              ]}
              placeholder={filteredCredentials.length > 0 ? '选择 Git 身份' : credentialRepoHost ? '当前 Host 暂无匹配身份' : '先去设置页添加 Git 身份'}
              searchPlaceholder="搜索 Git 身份"
              emptyText="没有匹配的 Git 身份"
              onChange={(value) => setDraft((current) => ({ ...current, gitCredentialId: value }))}
            />
          </div>
        )}

        {mode === 'clone' && draft.cloneSource === 'manual' && draft.gitBindingMode === 'github-app' && (
          <div className="space-y-2">
            <label className="text-xs font-medium text-zinc-500">GitHub App Installation</label>
            <SearchableSelect
              value={draft.githubInstallationId}
              options={githubAppInstallations.map((installation) => ({
                value: String(installation.installationId),
                label: `${installation.accountLogin} · #${installation.installationId}`,
                description: `${installation.providerHost} · ${installation.repositorySelection}`,
                keywords: [installation.accountLogin, installation.providerHost],
              }))}
              placeholder={githubAppInstallations.length > 0 ? '选择 GitHub App installation' : '先去设置页连接 GitHub'}
              searchPlaceholder="搜索 GitHub App installation"
              emptyText="没有匹配的 installation"
              onChange={(value) => setDraft((current) => ({
                ...current,
                githubInstallationId: value,
                githubRepositoryId: '',
                githubRepositoryName: '',
              }))}
            />
          </div>
        )}

        <ProjectColorField
          color={draft.color}
          projectName={draft.name}
          onChange={(color) => setDraft((current) => ({ ...current, color }))}
        />
      </div>
      </DialogBody>

      <DialogFooter>
        <Button variant="ghost" onClick={onCancel} className="text-zinc-400 hover:text-zinc-100">
          取消
        </Button>
        <Button
          onClick={onSubmit}
          disabled={
            busy
            || !draft.name.trim()
            || (mode === 'clone' && !draft.gitUrl.trim())
            || isCloning
          }
          className="bg-zinc-100 text-zinc-950 hover:bg-zinc-200"
        >
          {isCloning ? '提交中...' : mode === 'clone' ? (flow === 'onboarding' ? '开始克隆' : '执行 Clone') : (flow === 'onboarding' ? '创建空项目' : '创建项目')}
        </Button>
      </DialogFooter>
    </>
  )
}
