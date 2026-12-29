// [INPUT]: OpenSandbox lifecycle decision helpers.
// [OUTPUT]: Boundary coverage for concurrent reuse, reconnect keep, and delete-failure status.
// [POS]: Worker unit tests for public OpenSandbox desktop-sandbox lifecycle policy.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  pickReusableSandboxId,
  resolveOpenSandboxStopOutcome,
  shouldCreateReplacementSandbox,
  shouldKeepRunningSandboxOnReconnect,
} from './desktop-sandbox-opensandbox-lifecycle'

test('P0-1 reuses an existing running sandbox instead of creating another', () => {
  assert.equal(shouldCreateReplacementSandbox({
    connectSucceeded: true,
    sandboxState: 'Running',
  }), false)
  assert.equal(pickReusableSandboxId([
    {
      id: 'older',
      createdAt: '2026-12-29T00:00:00.000Z',
      metadata: { source: 'wemux', kind: 'desktop' },
      status: { state: 'Running' },
    },
    {
      id: 'newer',
      createdAt: '2026-12-29T01:00:00.000Z',
      metadata: { source: 'vibemux', kind: 'desktop' },
      status: { state: 'Running' },
    },
  ], 'desktop'), 'newer')
})

test('P0-2 reconnect keeps a still-running sandbox and does not recreate it', () => {
  assert.equal(shouldKeepRunningSandboxOnReconnect({
    connectSucceeded: false,
    sandboxState: 'Running',
  }), true)
  assert.equal(shouldCreateReplacementSandbox({
    connectSucceeded: false,
    sandboxState: 'Running',
  }), false)
  assert.equal(shouldCreateReplacementSandbox({
    connectSucceeded: false,
    inspectFailed: true,
    sandboxState: 'Running',
  }), false)
})

test('P0-2 replacement is allowed only after the previous sandbox is gone', () => {
  assert.equal(shouldCreateReplacementSandbox({
    connectSucceeded: false,
    sandboxState: 'Deleted',
  }), true)
  assert.equal(shouldKeepRunningSandboxOnReconnect({
    connectSucceeded: false,
    sandboxState: 'Deleted',
  }), false)
})

test('P0-3 delete failure does not report the sandbox as recycled', () => {
  assert.deepEqual(resolveOpenSandboxStopOutcome({
    killSucceeded: false,
    stillPresent: true,
  }), {
    phase: 'error',
    recycled: false,
  })
  assert.deepEqual(resolveOpenSandboxStopOutcome({
    killSucceeded: true,
    stillPresent: true,
  }), {
    phase: 'error',
    recycled: false,
  })
  assert.deepEqual(resolveOpenSandboxStopOutcome({
    killSucceeded: true,
    stillPresent: false,
  }), {
    phase: 'stopped',
    recycled: true,
  })
})
