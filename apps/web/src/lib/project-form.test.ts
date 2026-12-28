import assert from 'node:assert/strict'
import test from 'node:test'
import type { Project } from '@shared/types'
import { buildProjectPayload, projectToDraft } from './project-form'

test('editing an existing project keeps executor binding data and submits it on update', () => {
  const project = {
    id: 'project-1',
    name: 'existing-project',
    color: '#43dba8',
    gitUrl: 'https://github.com/example/existing.git',
    defaultBranch: 'main',
    versionControl: 'git-remote',
    preferredExecutorId: 'executor-existing',
    rootPath: '/managed/existing-project',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as Project

  const draft = projectToDraft(project)
  assert.equal(draft.preferredExecutorId, 'executor-existing')
  assert.equal(draft.name, 'existing-project')

  const payload = buildProjectPayload(draft, project)
  assert.equal(payload.preferredExecutorId, 'executor-existing')
  assert.equal(payload.name, 'existing-project')
  assert.equal(payload.gitUrl, 'https://github.com/example/existing.git')
})
