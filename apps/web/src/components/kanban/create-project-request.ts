/**
 * [INPUT]: 项目创建/克隆草稿。
 * [OUTPUT]: 不包含执行节点绑定与节点目录字段的 /api/projects 兼容请求载荷。
 * [POS]: 项目创建请求载荷白名单构造器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { ProjectPayload } from '../../lib/api'
import type { CreateProjectDraft } from './create-project-modal-content'

type CreateProjectRequestDraft = Pick<CreateProjectDraft, 'name' | 'color' | 'workspaceId' | 'visibility'>

type CloneProjectRequestDraft = CreateProjectRequestDraft & Pick<
  CreateProjectDraft,
  | 'gitUrl'
  | 'gitBindingMode'
  | 'gitCredentialId'
  | 'githubInstallationId'
  | 'githubRepositoryId'
  | 'githubRepositoryName'
>

export const buildCreateProjectRequest = (draft: CreateProjectRequestDraft): ProjectPayload => ({
  name: draft.name,
  color: draft.color.trim() || undefined,
  gitUrl: '',
  workspaceId: draft.workspaceId.trim() || undefined,
  visibility: draft.visibility,
})

export const buildCloneProjectRequest = (draft: CloneProjectRequestDraft): ProjectPayload => ({
  name: draft.name,
  color: draft.color.trim() || undefined,
  gitUrl: draft.gitUrl,
  gitCredentialId: draft.gitBindingMode === 'credential' ? draft.gitCredentialId.trim() || undefined : undefined,
  githubInstallationId: draft.gitBindingMode === 'github-app' ? Number(draft.githubInstallationId || '0') || undefined : undefined,
  githubRepositoryId: draft.gitBindingMode === 'github-app' ? Number(draft.githubRepositoryId || '0') || undefined : undefined,
  githubRepositoryName: draft.gitBindingMode === 'github-app' ? draft.githubRepositoryName.trim() || undefined : undefined,
  workspaceId: draft.workspaceId.trim() || undefined,
  visibility: draft.visibility,
})
