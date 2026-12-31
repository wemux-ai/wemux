import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MANAGED_CLOUD_TERMINAL_DEFAULT_CWD,
  resolveExecutorTerminalCwd,
} from './executor-terminal-cwd'

test('managed-cloud executor with empty workspaceRoot defaults terminal cwd to /workspace', () => {
  assert.equal(MANAGED_CLOUD_TERMINAL_DEFAULT_CWD, '/workspace')
  assert.equal(
    resolveExecutorTerminalCwd({
      workspaceRoot: '',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
      runtimeClass: 'managed-worker',
    }),
    '/workspace',
  )
  assert.equal(
    resolveExecutorTerminalCwd({
      workspaceRoot: '   ',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
      runtimeClass: 'managed-worker',
    }),
    '/workspace',
  )
})

test('managed-cloud executor with workspaceRoot uses it as terminal cwd', () => {
  assert.equal(
    resolveExecutorTerminalCwd({
      workspaceRoot: '/workspace/cloud-root',
      executorSource: 'managed-cloud',
      managedBy: 'vibemux',
      runtimeClass: 'managed-worker',
    }),
    '/workspace/cloud-root',
  )
  assert.equal(
    resolveExecutorTerminalCwd(
      {
        workspaceRoot: '/workspace/cloud-root',
        executorSource: 'managed-cloud',
        managedBy: 'vibemux',
        runtimeClass: 'managed-worker',
      },
      '/workspace/cloud-root/projects/demo',
    ),
    '/workspace/cloud-root/projects/demo',
  )
})

test('local executor leaves cwd unset by default and remaps managed workspace paths safely', () => {
  const localExecutor = {
    workspaceRoot: '/home/user/.wemux',
    executorSource: 'customer-worker' as const,
    managedBy: 'user' as const,
    runtimeClass: 'local-worker' as const,
  }

  assert.equal(resolveExecutorTerminalCwd(localExecutor), undefined)
  assert.equal(
    resolveExecutorTerminalCwd(localExecutor, '/home/user/.wemux/users/u1/projects/demo'),
    '/home/user/.wemux/users/u1/projects/demo',
  )
  assert.equal(
    resolveExecutorTerminalCwd(
      localExecutor,
      '/home/user/.wemux/users/u1/workspaces/ws-1/projects/demo',
    ),
    '/home/user/.wemux/workspaces/ws-1/projects/demo',
  )
  assert.equal(
    resolveExecutorTerminalCwd(
      localExecutor,
      '/home/user/.wemux/workspace/users/u1/projects/demo',
    ),
    '/home/user/.wemux/users/u1/projects/demo',
  )
  assert.equal(
    resolveExecutorTerminalCwd(localExecutor, '  /tmp/other  '),
    '/tmp/other',
  )
})
