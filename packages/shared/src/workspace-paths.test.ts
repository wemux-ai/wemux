import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildWorkspacePlaygroundSessionDir,
  buildWorkspaceProjectRootPath,
  buildWorkspaceRepoPath,
  buildWorkspaceWorktreePath,
  generatePlaygroundSuffix,
  isManagedWorkspaceOwnedProjectPath,
  isManagedWorkspaceProjectPath,
  buildBotComputerWorkspaceRoot,
  isManagedWorkspaceRepoPath,
  isPathWithinScopeRoot,
  resolvePathWithinScopeRoot,
} from './workspace-paths'

const createProject = (overrides: Partial<{ name: string; gitUrl: string }> = {}) => ({
  name: overrides.name ?? 'todoMap',
  gitUrl: overrides.gitUrl ?? '',
})

test('isManagedWorkspaceProjectPath matches the configured projects directory', () => {
  assert.equal(
    isManagedWorkspaceProjectPath(
      '/Users/x/custom-vibe/workspaces/workspace-a/projects/todomap',
      createProject(),
      '/Users/x/custom-vibe',
      'workspace-a',
      'user-a',
    ),
    true,
  )
  assert.equal(
    isManagedWorkspaceProjectPath(
      '/Users/x/custom-vibe/projects/todomap',
      createProject(),
      '/Users/x/custom-vibe',
    ),
    false,
  )
})

test('isManagedWorkspaceProjectPath matches legacy home-expanded project roots', () => {
  assert.equal(
    isManagedWorkspaceProjectPath(
      '/Users/x/.vibemux-preview/workspace/projects/todomap',
      createProject(),
      '~/.vibemux-preview/workspace',
    ),
    true,
  )
})

test('isManagedWorkspaceRepoPath matches managed clone directories', () => {
  assert.equal(
    isManagedWorkspaceRepoPath(
      '/Users/x/custom-vibe/workspaces/workspace-a/repos/todomap',
      createProject({ gitUrl: 'https://github.com/acme/todoMap.git' }),
      '/Users/x/custom-vibe',
      'workspace-a',
      'user-a',
    ),
    true,
  )
})

test('workspace-scoped paths include workspace id before managed containers', () => {
  const workspaceRoot = '/Users/x/custom-vibe'
  const project = createProject({ gitUrl: 'https://github.com/acme/todoMap.git' })

  assert.equal(
    buildWorkspaceRepoPath(workspaceRoot, project, 'workspace-a', 'user-a'),
    '/Users/x/custom-vibe/workspaces/workspace-a/repos/todomap',
  )
  assert.equal(
    buildWorkspaceProjectRootPath(workspaceRoot, project, 'workspace-a', 'user-a'),
    '/Users/x/custom-vibe/workspaces/workspace-a/projects/todomap',
  )
  assert.equal(
    buildWorkspaceWorktreePath(workspaceRoot, { ...project, id: 'project-1' }, 'worktree-1', 'workspace-a', 'user-a'),
    '/Users/x/custom-vibe/workspaces/workspace-a/worktrees/worktree-1',
  )
})

test('user-scoped paths omit workspace id when no execution workspace is provided', () => {
  const workspaceRoot = '/Users/x/custom-vibe'
  const project = createProject({ gitUrl: 'https://github.com/acme/todoMap.git' })

  assert.equal(
    buildWorkspaceRepoPath(workspaceRoot, project, undefined, 'user-a'),
    '/Users/x/custom-vibe/users/user-a/repos/todomap',
  )
  assert.equal(
    buildWorkspaceProjectRootPath(workspaceRoot, project, undefined, 'user-a'),
    '/Users/x/custom-vibe/users/user-a/projects/todomap',
  )
  assert.equal(
    buildWorkspaceWorktreePath(workspaceRoot, { ...project, id: 'project-1' }, 'worktree-1', undefined, 'user-a'),
    '/Users/x/custom-vibe/users/user-a/worktrees/worktree-1',
  )
})

test('managed user paths require an explicit non-placeholder user id', () => {
  const workspaceRoot = '/Users/x/custom-vibe'
  const project = createProject({ gitUrl: 'https://github.com/acme/todoMap.git' })

  assert.throws(
    () => buildWorkspaceRepoPath(workspaceRoot, project),
    /userId is required/,
  )
  assert.throws(
    () => buildWorkspaceProjectRootPath(workspaceRoot, project, undefined, 'unknown'),
    /userId is required/,
  )
  assert.throws(
    () => buildWorkspaceProjectRootPath(workspaceRoot, project, 'unknown', 'user-a'),
    /workspaceId is required/,
  )
})

test('managed path checks can target a specific workspace scope', () => {
  const project = createProject({ gitUrl: 'https://github.com/acme/todoMap.git' })

  assert.equal(
    isManagedWorkspaceRepoPath(
      '/Users/x/custom-vibe/workspaces/workspace-a/repos/todomap',
      project,
      '/Users/x/custom-vibe',
      'workspace-a',
      'user-a',
    ),
    true,
  )
  assert.equal(
    isManagedWorkspaceRepoPath(
      '/Users/x/custom-vibe/workspaces/workspace-b/repos/todomap',
      project,
      '/Users/x/custom-vibe',
      'workspace-a',
      'user-a',
    ),
    false,
  )
})

test('isManagedWorkspaceOwnedProjectPath rejects original directories', () => {
  assert.equal(
    isManagedWorkspaceOwnedProjectPath(
      '/Users/x/work/todoMap',
      createProject({ gitUrl: 'https://github.com/acme/todoMap.git' }),
      '/Users/x/custom-vibe',
    ),
    false,
  )
})

test('buildWorkspacePlaygroundSessionDir produces codex-style date/random layout', () => {
  assert.equal(
    buildWorkspacePlaygroundSessionDir('/Users/x/vibe', 'workspace-a', '2026-08-10T12:00:00.000Z', 'k7xq'),
    '/Users/x/vibe/workspaces/workspace-a/playground/2026-08-10/k7xq',
  )
  assert.equal(
    buildWorkspacePlaygroundSessionDir('/Users/x/vibe', 'workspace-a', new Date('2026-08-10T12:00:00.000Z'), 'k7xq'),
    '/Users/x/vibe/workspaces/workspace-a/playground/2026-08-10/k7xq',
  )
})

test('buildWorkspacePlaygroundSessionDir sanitizes suffix and rejects invalid date', () => {
  assert.equal(
    buildWorkspacePlaygroundSessionDir('/Users/x/vibe', 'workspace-a', '2026-08-10T12:00:00.000Z', 'a b/c'),
    '/Users/x/vibe/workspaces/workspace-a/playground/2026-08-10/a-b-c',
  )
  assert.equal(
    buildWorkspacePlaygroundSessionDir('/Users/x/vibe', 'workspace-a', 'not-a-date', 'k7xq'),
    '',
  )
  assert.equal(
    buildWorkspacePlaygroundSessionDir('/Users/x/vibe', 'workspace-a', new Date('2026-08-10T12:00:00.000Z'), '  '),
    '/Users/x/vibe/workspaces/workspace-a/playground/2026-08-10/work',
  )
})

test('generatePlaygroundSuffix always returns an alphanumeric string', () => {
  assert.match(generatePlaygroundSuffix(), /^[a-z0-9]{4}$/)
  assert.match(generatePlaygroundSuffix(6), /^[a-z0-9]{6}$/)
  assert.equal(generatePlaygroundSuffix(0), 'work')
})

test('bot computer workspace roots isolate two BOTs on the same Computer and workspace', () => {
  const botA = buildBotComputerWorkspaceRoot('~/.wemux', 'computer-1', 'bot-a')
  const botB = buildBotComputerWorkspaceRoot('~/.wemux', 'computer-1', 'bot-b')
  assert.equal(botA, '~/.wemux/computers/computer-1/bots/bot-a')
  assert.notEqual(botA, botB)

  const worktreeA = buildWorkspaceWorktreePath(botA, { id: 'p', name: 'repo', gitUrl: 'https://example.com/repo.git' }, 'wt-1', 'workspace-1')
  const worktreeB = buildWorkspaceWorktreePath(botB, { id: 'p', name: 'repo', gitUrl: 'https://example.com/repo.git' }, 'wt-1', 'workspace-1')
  assert.equal(worktreeA, '~/.wemux/computers/computer-1/bots/bot-a/workspaces/workspace-1/worktrees/wt-1')
  assert.equal(worktreeB, '~/.wemux/computers/computer-1/bots/bot-b/workspaces/workspace-1/worktrees/wt-1')
  assert.equal(worktreeA.includes('/bot-b/'), false)
})

test('bot computer workspace root rejects unknown or traversal ids and preserves old root compatibility', () => {
  assert.throws(() => buildBotComputerWorkspaceRoot('~/.wemux', 'unknown', 'bot-a'))
  assert.throws(() => buildBotComputerWorkspaceRoot('~/.wemux', 'computer-1', '..'))
  assert.equal(buildWorkspaceWorktreePath('~/.wemux', { id: 'p', name: 'repo', gitUrl: '' }, 'wt-1', 'workspace-1'), '~/.wemux/workspaces/workspace-1/worktrees/wt-1')
})

test('path containment rejects traversal and prefix siblings but accepts descendants', () => {
  const root = '/home/user/.wemux/computers/c1/bots/b1'
  assert.equal(isPathWithinScopeRoot(root, `${root}/workspaces/w1/repo`), true)
  assert.equal(isPathWithinScopeRoot(root, root), true)
  assert.equal(isPathWithinScopeRoot(root, `${root}-evil/workspaces/w1`), false)
  assert.equal(isPathWithinScopeRoot(root, `${root}/../b2/workspaces/w1`), false)
  assert.equal(isPathWithinScopeRoot(root, '/etc/passwd'), false)
  assert.equal(resolvePathWithinScopeRoot(root, `${root}/workspaces/w1`), `${root}/workspaces/w1`)
  assert.equal(resolvePathWithinScopeRoot(root, `${root}/../b2`), null)
})
