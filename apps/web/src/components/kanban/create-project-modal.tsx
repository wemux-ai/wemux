/**
 * [INPUT]: 创建/克隆项目弹窗触发参数，以及应用状态、GitHub/Git 凭证与提交动作。
 * [OUTPUT]: 新增/克隆项目弹窗容器；仅提交项目元信息，不绑定执行节点或节点目录。
 * [POS]: Kanban 项目创建弹窗容器；表单视图位于 create-project-modal-content.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { api, type CollaborationWorkspace, type GitCredentialSummary, type GitHubAppInstallationSummary, type GitHubAppRepositorySummary } from '../../lib/api'
import { useApp } from '../../lib/app-provider'
import { Dialog, DialogContent } from '../ui/dialog'
import { CreateProjectModalContent, type CreateProjectDraft, type CreateProjectMode } from './create-project-modal-content'
import { buildCloneProjectRequest, buildCreateProjectRequest } from './create-project-request'

interface CreateProjectModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode?: CreateProjectMode
  initialCloneSource?: 'github-app' | 'manual'
  defaultWorkspaceId?: string
  workspaces?: CollaborationWorkspace[]
  flow?: 'default' | 'onboarding'
}

const EMPTY_DRAFT: CreateProjectDraft = {
  name: '',
  color: '',
  gitUrl: '',
  cloneSource: 'manual',
  gitBindingMode: 'none',
  gitCredentialId: '',
  githubInstallationId: '',
  githubRepositoryId: '',
  githubRepositoryName: '',
  visibility: 'private',
  workspaceId: '',
}

const resolveRepoHost = (gitUrl?: string) => {
  const trimmed = gitUrl?.trim() || ''
  if (!trimmed) {
    return ''
  }

  const sshMatch = /^(?:ssh:\/\/)?git@([^/:]+)(?::|\/)/i.exec(trimmed)
  if (sshMatch?.[1]) {
    return sshMatch[1].toLowerCase()
  }

  try {
    return new URL(trimmed).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const normalizeHost = (host: string) => host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')

const extractProjectNameFromGitUrl = (gitUrl: string): string => {
  const trimmed = gitUrl.trim()
  if (!trimmed) return ''

  const repoMatch = /[\/:]([^\/]+?)(?:\.git)?$/i.exec(trimmed)
  return repoMatch?.[1] ?? ''
}

export function CreateProjectModal({
  open,
  onOpenChange,
  mode: initialMode = 'create',
  initialCloneSource = 'github-app',
  defaultWorkspaceId = '',
  workspaces = [],
  flow = 'default',
}: CreateProjectModalProps) {
  const { busy, runMutation } = useApp()
  const navigate = useNavigate()
  const [mode, setMode] = useState<'create' | 'clone'>(initialMode)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [isCloning, setIsCloning] = useState(false)
  const [credentials, setCredentials] = useState<GitCredentialSummary[]>([])
  const [githubAppInstallations, setGitHubAppInstallations] = useState<GitHubAppInstallationSummary[]>([])
  const [githubAppConfigured, setGitHubAppConfigured] = useState(true)
  const [githubRepositories, setGitHubRepositories] = useState<GitHubAppRepositorySummary[]>([])
  const [githubRepositoriesLoading, setGitHubRepositoriesLoading] = useState(false)
  const [githubRepositoriesScope, setGitHubRepositoriesScope] = useState<'all' | 'installation'>('installation')
  const [githubOAuthAuthorized, setGitHubOAuthAuthorized] = useState(false)
  const [autoFilledNameFromUrl, setAutoFilledNameFromUrl] = useState('')

  const credentialRepoHost = useMemo(() => resolveRepoHost(draft.gitUrl), [draft.gitUrl])
  const filteredCredentials = useMemo(() => {
    if (!credentialRepoHost) {
      return credentials
    }

    return credentials.filter((credential) => (
      normalizeHost(credential.host) === normalizeHost(credentialRepoHost)
      || credential.id === draft.gitCredentialId
    ))
  }, [credentialRepoHost, credentials, draft.gitCredentialId])

  const hasWorkspaceChoices = workspaces.length > 0
  const currentWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === (draft.workspaceId || defaultWorkspaceId)) ?? null,
    [defaultWorkspaceId, draft.workspaceId, workspaces],
  )
  const selectedGitHubRepository = useMemo(
    () => githubRepositories.find((repository) => String(repository.id) === draft.githubRepositoryId) ?? null,
    [draft.githubRepositoryId, githubRepositories],
  )
  const githubRepositoryOptions = useMemo(
    () => githubRepositories.map((repository) => ({
      value: String(repository.id),
      label: repository.fullName,
      description: `${repository.defaultBranch ?? 'default branch'} · ${repository.archived ? 'archived' : repository.private ? 'private' : 'public'}`,
      badgeLabel: repository.private ? 'Private' : 'Public',
      keywords: [repository.name, repository.ownerLogin, repository.defaultBranch, repository.cloneUrl],
      disabled: repository.disabled,
    })),
    [githubRepositories],
  )
  useEffect(() => {
    if (!open) {
      return
    }

    void api.listUserGitCredentials().then((response) => setCredentials(response.credentials)).catch(() => setCredentials([]))
    void api.listUserGitHubAppInstallations()
      .then((response) => {
        setGitHubAppConfigured(response.configured)
        setGitHubAppInstallations(response.installations)
        setDraft((current) => {
          if (initialMode !== 'clone' || current.cloneSource !== 'github-app' || current.githubInstallationId || response.installations.length !== 1) {
            return current
          }
          return {
            ...current,
            gitBindingMode: 'github-app',
            githubInstallationId: String(response.installations[0].installationId),
          }
        })
      })
      .catch(() => {
        setGitHubAppConfigured(true)
        setGitHubAppInstallations([])
      })
  }, [open])

  useEffect(() => {
    if (!open) {
      setMode(initialMode)
      setDraft({
        ...EMPTY_DRAFT,
        cloneSource: initialMode === 'clone' ? initialCloneSource : 'manual',
        gitBindingMode: initialMode === 'clone' && initialCloneSource === 'github-app' ? 'github-app' : 'none',
        workspaceId: defaultWorkspaceId.trim(),
        visibility: 'private',
      })
      setGitHubRepositories([])
      setGitHubRepositoriesLoading(false)
      setGitHubRepositoriesScope('installation')
      setGitHubOAuthAuthorized(false)
      setAutoFilledNameFromUrl('')
      return
    }

    setMode(initialMode)
    setDraft((current) => ({
      ...current,
      cloneSource: initialMode === 'clone' && !current.gitUrl.trim() ? initialCloneSource : current.cloneSource,
      gitBindingMode: initialMode === 'clone' && !current.gitUrl.trim()
        ? (initialCloneSource === 'github-app' ? 'github-app' : 'none')
        : current.gitBindingMode,
      workspaceId: current.workspaceId || defaultWorkspaceId.trim(),
      visibility: current.visibility,
    }))
    setAutoFilledNameFromUrl('')
  }, [defaultWorkspaceId, initialCloneSource, initialMode, open])

  useEffect(() => {
    if (!open || mode !== 'clone' || draft.cloneSource !== 'github-app') {
      setGitHubRepositories([])
      setGitHubRepositoriesLoading(false)
      return
    }

    let active = true
    setGitHubRepositoriesLoading(true)
    void api.listUserGitHubAppRepositories()
      .then((response) => {
        if (!active) return
        setGitHubOAuthAuthorized(true)
        setGitHubRepositoriesScope('all')
        setGitHubRepositories(response.repositories)
        setDraft((current) => {
          if (!current.githubRepositoryId) {
            return current
          }
          const repository = response.repositories.find((item) => String(item.id) === current.githubRepositoryId)
          if (!repository) {
            return { ...current, githubRepositoryId: '', githubRepositoryName: '', githubInstallationId: '' }
          }
          return {
            ...current,
            githubInstallationId: repository.installationId ? String(repository.installationId) : current.githubInstallationId,
          }
        })
      })
      .catch(() => {
        // 未授权 OAuth 账号时回退到「按安装列出仓库」的旧流程
        if (!active) return
        setGitHubOAuthAuthorized(false)
        setGitHubRepositoriesScope('installation')
        setGitHubRepositories([])
      })
      .finally(() => {
        if (active) {
          setGitHubRepositoriesLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [draft.cloneSource, mode, open])

  useEffect(() => {
    if (!open || mode !== 'clone' || draft.cloneSource !== 'github-app' || githubRepositoriesScope !== 'installation') {
      return
    }

    const installationId = Number(draft.githubInstallationId || '0')
    if (!Number.isFinite(installationId) || installationId < 1) {
      setGitHubRepositories([])
      setGitHubRepositoriesLoading(false)
      return
    }

    let active = true
    setGitHubRepositoriesLoading(true)
    void api.listUserGitHubAppInstallationRepositories(installationId)
      .then((response) => {
        if (!active) return
        setGitHubRepositories(response.repositories)
        setDraft((current) => {
          if (current.githubInstallationId !== String(installationId) || !current.githubRepositoryId) {
            return current
          }
          const stillAvailable = response.repositories.some((repository) => String(repository.id) === current.githubRepositoryId)
          return stillAvailable ? current : { ...current, githubRepositoryId: '', githubRepositoryName: '' }
        })
      })
      .catch((error) => {
        if (!active) return
        setGitHubRepositories([])
        toast.error(error instanceof Error ? error.message : '读取 GitHub 仓库列表失败')
      })
      .finally(() => {
        if (active) {
          setGitHubRepositoriesLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [draft.cloneSource, draft.githubInstallationId, githubRepositoriesScope, mode, open])

  useEffect(() => {
    if (mode !== 'clone') {
      return
    }
    const extracted = extractProjectNameFromGitUrl(draft.gitUrl)
    if (!extracted) {
      return
    }
    if (draft.name && draft.name !== autoFilledNameFromUrl) {
      return
    }
    setDraft((current) => ({ ...current, name: extracted }))
    setAutoFilledNameFromUrl(extracted)
  }, [mode, draft.gitUrl])

  const handleNameChange = (name: string) => {
    setDraft((current) => ({ ...current, name }))
    if (name !== autoFilledNameFromUrl) {
      setAutoFilledNameFromUrl('')
    }
  }

  const handleGitUrlChange = (gitUrl: string) => {
    setDraft((current) => {
      const currentRepository = githubRepositories.find((repository) => String(repository.id) === current.githubRepositoryId)
      const keepGitHubRepository = current.gitBindingMode === 'github-app'
        && currentRepository
        && currentRepository.cloneUrl === gitUrl.trim()
      return {
        ...current,
        gitUrl,
        githubRepositoryId: keepGitHubRepository ? current.githubRepositoryId : '',
        githubRepositoryName: keepGitHubRepository ? current.githubRepositoryName : '',
      }
    })
  }

  const handleGitBindingModeChange = (gitBindingMode: CreateProjectDraft['gitBindingMode']) => {
    setDraft((current) => ({
      ...current,
      gitBindingMode,
      gitCredentialId: gitBindingMode === 'credential' ? current.gitCredentialId : '',
      githubInstallationId: gitBindingMode === 'github-app'
        ? current.githubInstallationId || (githubAppInstallations.length === 1 ? String(githubAppInstallations[0].installationId) : '')
        : '',
      githubRepositoryId: '',
      githubRepositoryName: '',
    }))
  }

  const handleCloneSourceChange = (cloneSource: CreateProjectDraft['cloneSource']) => {
    setDraft((current) => ({
      ...current,
      cloneSource,
      gitBindingMode: cloneSource === 'github-app' ? 'github-app' : 'none',
      gitCredentialId: '',
      githubInstallationId: cloneSource === 'github-app'
        ? current.githubInstallationId || (githubAppInstallations.length === 1 ? String(githubAppInstallations[0].installationId) : '')
        : '',
      githubRepositoryId: '',
      githubRepositoryName: '',
      gitUrl: cloneSource === 'github-app' ? '' : current.gitUrl,
    }))
  }

  const handleGitHubRepositoryChange = (repositoryId: string) => {
    const repository = githubRepositories.find((item) => String(item.id) === repositoryId) ?? null
    setDraft((current) => {
      const nextName = repository && (!current.name.trim() || current.name === autoFilledNameFromUrl)
        ? repository.name
        : current.name
      return {
        ...current,
        githubRepositoryId: repository ? String(repository.id) : '',
        githubRepositoryName: repository?.fullName ?? '',
        githubInstallationId: repository?.installationId ? String(repository.installationId) : current.githubInstallationId,
        gitUrl: repository?.cloneUrl ?? current.gitUrl,
        name: nextName,
      }
    })
    if (repository) {
      setAutoFilledNameFromUrl(repository.name)
    }
  }

  const handleSubmit = async () => {
    if (!draft.name.trim()) {
      return
    }
    if (draft.visibility === 'workspace' && !draft.workspaceId.trim()) {
      toast.error('请选择一个组织，或改成仅自己可见。')
      return
    }

    if (mode === 'clone') {
      if (!draft.gitUrl.trim()) {
        return
      }
      setIsCloning(true)
      try {
        await runMutation(() => api.cloneProject(buildCloneProjectRequest(draft)))
        onOpenChange(false)
        setDraft(EMPTY_DRAFT)
      } finally {
        setIsCloning(false)
      }
      return
    }

    await runMutation(() => api.createProject(buildCreateProjectRequest(draft)))
    onOpenChange(false)
    setDraft(EMPTY_DRAFT)
  }

  const handleGoToSettingsGit = () => {
    // GitHub App 绑定统一走设置页「Git 身份治理」的绑定浮窗，不在弹窗内直接发起授权。
    onOpenChange(false)
    void navigate({
      to: '/settings',
      search: {
        section: 'git',
        githubAppConnect: '1',
      } as never,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] overflow-y-auto border-zinc-800 bg-[#09090b] text-zinc-100 sm:max-w-[520px]">
        <CreateProjectModalContent
          mode={mode}
          flow={flow}
          draft={draft}
          setMode={setMode}
          setDraft={setDraft}
          workspaces={workspaces}
          hasWorkspaceChoices={hasWorkspaceChoices}
          currentWorkspace={currentWorkspace}
          githubAppInstallations={githubAppInstallations}
          githubAppConfigured={githubAppConfigured}
          githubRepositories={githubRepositories}
          githubRepositoriesLoading={githubRepositoriesLoading}
          githubRepositoriesScope={githubRepositoriesScope}
          githubRepositoryOptions={githubRepositoryOptions}
          selectedGitHubRepository={selectedGitHubRepository}
          filteredCredentials={filteredCredentials}
          credentialRepoHost={credentialRepoHost}
          onNameChange={handleNameChange}
          onGitUrlChange={handleGitUrlChange}
          onGitBindingModeChange={handleGitBindingModeChange}
          onCloneSourceChange={handleCloneSourceChange}
          onGitHubRepositoryChange={handleGitHubRepositoryChange}
          onGoToSettingsGit={handleGoToSettingsGit}
          busy={busy}
          isCloning={isCloning}
          onSubmit={handleSubmit}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}
