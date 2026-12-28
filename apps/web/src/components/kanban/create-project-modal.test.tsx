import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Dialog } from '../ui/dialog'
import {
  CreateProjectModalContent,
  type CreateProjectDraft,
  type CreateProjectModalContentProps,
} from './create-project-modal-content'
import { buildCloneProjectRequest, buildCreateProjectRequest } from './create-project-request'

const baseDraft: CreateProjectDraft = {
  name: 'demo-project',
  color: '#43dba8',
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

const renderContent = (overrides: Partial<CreateProjectModalContentProps> = {}) => renderToStaticMarkup(
  <Dialog open onOpenChange={() => {}}>
    <CreateProjectModalContent
      mode="create"
      flow="default"
      draft={baseDraft}
      setMode={() => {}}
      setDraft={() => {}}
      workspaces={[]}
      hasWorkspaceChoices={false}
      currentWorkspace={null}
      githubAppInstallations={[]}
      githubAppConfigured
      githubRepositories={[]}
      githubRepositoriesLoading={false}
      githubRepositoriesScope="installation"
      githubRepositoryOptions={[]}
      selectedGitHubRepository={null}
      filteredCredentials={[]}
      credentialRepoHost=""
      onNameChange={() => {}}
      onGitUrlChange={() => {}}
      onGitBindingModeChange={() => {}}
      onCloneSourceChange={() => {}}
      onGitHubRepositoryChange={() => {}}
      onGoToSettingsGit={() => {}}
      busy={false}
      isCloning={false}
      onSubmit={() => {}}
      onCancel={() => {}}
      {...overrides}
    />
  </Dialog>,
)

test('create project modal no longer renders executor selector or node directory UI', () => {
  const html = renderContent()

  assert.match(html, /项目名称/)
  assert.match(html, /新建空项目/)
  assert.match(html, /创建项目/)
  assert.doesNotMatch(html, /执行节点/)
  assert.doesNotMatch(html, /当前节点项目目录/)
  assert.doesNotMatch(html, /选择目录/)
  assert.doesNotMatch(html, /暂不绑定（执行时再选）/)
  assert.doesNotMatch(html, /留空则使用节点默认目录/)
  assert.doesNotMatch(html, /使用节点默认目录/)
  assert.doesNotMatch(html, /Hosted Cloud/)
})

test('clone project modal keeps git clone fields without executor or node directory UI', () => {
  const html = renderContent({
    mode: 'clone',
    draft: {
      ...baseDraft,
      gitUrl: 'https://github.com/example/demo.git',
      gitBindingMode: 'github-app',
      githubInstallationId: '12',
    },
  })

  assert.match(html, /Git Clone/)
  assert.match(html, /仓库来源/)
  assert.match(html, /Git 仓库 URL/)
  assert.match(html, /执行 Clone/)
  assert.doesNotMatch(html, /执行节点/)
  assert.doesNotMatch(html, /当前节点项目目录/)
  assert.doesNotMatch(html, /选择目录/)
})

test('create project request omits executor binding and node directory fields', () => {
  const request = buildCreateProjectRequest({
    ...baseDraft,
    workspaceId: ' workspace-1 ',
    visibility: 'workspace',
    // 旧调用方可能仍携带这些字段；创建请求必须只提交白名单字段。
    preferredExecutorId: 'executor-legacy',
    pathHint: '/tmp/legacy-path',
  } as CreateProjectDraft)

  assert.deepEqual(request, {
    name: 'demo-project',
    color: '#43dba8',
    gitUrl: '',
    workspaceId: 'workspace-1',
    visibility: 'workspace',
  })
  assert.equal('preferredExecutorId' in request, false)
  assert.equal('pathHint' in request, false)
})

test('clone project request omits executor binding and node directory fields', () => {
  const request = buildCloneProjectRequest({
    ...baseDraft,
    gitUrl: 'https://github.com/example/demo.git',
    gitBindingMode: 'credential',
    gitCredentialId: ' credential-1 ',
    visibility: 'workspace',
    workspaceId: 'ws-1',
    preferredExecutorId: 'executor-legacy',
    pathHint: '/tmp/legacy-path',
  } as CreateProjectDraft)

  assert.deepEqual(request, {
    name: 'demo-project',
    color: '#43dba8',
    gitUrl: 'https://github.com/example/demo.git',
    gitCredentialId: 'credential-1',
    githubInstallationId: undefined,
    githubRepositoryId: undefined,
    githubRepositoryName: undefined,
    workspaceId: 'ws-1',
    visibility: 'workspace',
  })
  assert.equal('preferredExecutorId' in request, false)
  assert.equal('pathHint' in request, false)
})
