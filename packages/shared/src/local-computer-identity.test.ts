import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isCurrentComputerExecutorId,
  normalizeTrustedLocalExecutorIdentities,
  resolveTrustedLocalExecutorIds,
} from './local-computer-identity'

test('current computer matching only accepts exact executor ids from trusted local sources', () => {
  const identities = [
    { source: 'desktop_bridge' as const, executorId: 'exec-local' },
    { source: 'loopback_worker' as const, executorId: ' exec-local ' },
  ]
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-local', trustedIdentities: identities }), true)
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-remote', trustedIdentities: identities }), false)
  assert.equal(isCurrentComputerExecutorId({ executorId: '', trustedIdentities: identities }), false)
  assert.equal(isCurrentComputerExecutorId({ executorId: 'exec-local', trustedIdentities: [] }), false)
})

test('unknown or malformed local identities never mark a node as current computer', () => {
  assert.deepEqual(resolveTrustedLocalExecutorIds([
    { source: 'desktop_bridge', executorId: '   ' },
    { source: 'loopback_worker', executorId: null },
    { source: 'hostname' as never, executorId: 'machine-name-match' },
    { source: 'desktop_bridge', executorId: 'x'.repeat(300) },
  ]), [])
  assert.equal(isCurrentComputerExecutorId({
    executorId: 'machine-name-match',
    trustedIdentities: [{ source: 'desktop_bridge', executorId: '' }],
  }), false)
})

test('trusted identities normalize, de-duplicate, and keep source provenance', () => {
  assert.deepEqual(normalizeTrustedLocalExecutorIdentities([
    { source: 'desktop_bridge', executorId: ' exec-1 ' },
    { source: 'desktop_bridge', executorId: 'exec-1' },
    { source: 'loopback_worker', executorId: 'exec-1' },
    null,
  ]), [
    { source: 'desktop_bridge', executorId: 'exec-1' },
    { source: 'loopback_worker', executorId: 'exec-1' },
  ])
})
