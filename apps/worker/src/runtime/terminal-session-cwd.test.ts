import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  DEFAULT_MANAGED_TERMINAL_CWD,
  resolveTerminalSessionCwd,
} from './terminal-session-cwd'

const withTempDir = (run: (root: string) => void) => {
  const root = mkdtempSync('/tmp/opencode/wemux-terminal-session-cwd-')
  try {
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('terminal session cwd defaults empty workspace roots to /workspace', () => {
  assert.equal(DEFAULT_MANAGED_TERMINAL_CWD, '/workspace')
  assert.equal(resolveTerminalSessionCwd(undefined, undefined), '/workspace')
  assert.equal(resolveTerminalSessionCwd('', ''), '/workspace')
  assert.equal(resolveTerminalSessionCwd('   ', '   '), '/workspace')
})

test('terminal session cwd remaps managed workspace paths into the root and creates them', () => {
  withTempDir((root) => {
    const legacyCwd = `${root}/users/user-1/workspaces/ws-1/projects/demo`
    const expected = join(root, 'workspaces', 'ws-1', 'projects', 'demo')

    const resolved = resolveTerminalSessionCwd(root, legacyCwd)
    assert.equal(resolved, expected)
    assert.equal(existsSync(expected), true)

    const legacyBrandedCwd = `${root}-legacy/.wemux/users/user-1/workspaces/ws-2/projects/demo`
    const expectedBranded = join(root, 'workspaces', 'ws-2', 'projects', 'demo')
    const resolvedBranded = resolveTerminalSessionCwd(root, legacyBrandedCwd)
    assert.equal(resolvedBranded, expectedBranded)
    assert.equal(existsSync(expectedBranded), true)
  })
})

test('terminal session cwd keeps non-managed cwd unchanged without creating it', () => {
  withTempDir((root) => {
    const customCwd = join(root, 'custom-dir')
    const resolved = resolveTerminalSessionCwd(root, customCwd)
    assert.equal(resolved, customCwd)
    assert.equal(existsSync(customCwd), false)
  })
})

test('terminal session cwd trims workspace root suffix and defaults cwd to normalized root', () => {
  withTempDir((root) => {
    const workspaceRoot = `${root}/.wemux/workspace`
    const resolved = resolveTerminalSessionCwd(workspaceRoot)
    assert.equal(resolved, `${root}/.wemux`)
  })
})
