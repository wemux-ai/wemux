import assert from 'node:assert/strict'
import test from 'node:test'
import { claimExecutorLivenessOwnership, getOwnerPresenceReader } from './executor-liveness-owner'

test('only the first loaded module instance owns executor liveness checks', () => {
  const scope: Record<symbol, unknown> = {}
  const coreToken = Symbol('core')
  const enterpriseToken = Symbol('enterprise')

  assert.equal(claimExecutorLivenessOwnership(scope, coreToken), true)
  assert.equal(claimExecutorLivenessOwnership(scope, enterpriseToken), false)
  assert.equal(claimExecutorLivenessOwnership(scope, coreToken), true)
})

test('a second registry reads current task IDs without mutating the socket owner', () => {
  const scope: Record<symbol, unknown> = {}
  const active = { runningTaskIds: ['one'], queuedTaskIds: ['two'] }
  const core = getOwnerPresenceReader(scope, true, id => id === 'a' ? active : undefined)
  const extension = getOwnerPresenceReader(scope, false, () => ({ runningTaskIds: ['stale'], queuedTaskIds: ['stale'] }))
  assert.deepEqual(extension('a'), core('a'))
  extension('a')?.runningTaskIds.pop()
  assert.deepEqual(active.runningTaskIds, ['one'])
  active.queuedTaskIds.pop()
  assert.deepEqual(extension('a')?.queuedTaskIds, [])
  assert.equal(extension('b'), undefined)
})
