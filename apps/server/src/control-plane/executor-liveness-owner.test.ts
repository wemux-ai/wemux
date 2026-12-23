import assert from 'node:assert/strict'
import test from 'node:test'
import { claimExecutorLivenessOwnership } from './executor-liveness-owner'

test('only the first loaded module instance owns executor liveness checks', () => {
  const scope: Record<symbol, unknown> = {}
  const coreToken = Symbol('core')
  const enterpriseToken = Symbol('enterprise')

  assert.equal(claimExecutorLivenessOwnership(scope, coreToken), true)
  assert.equal(claimExecutorLivenessOwnership(scope, enterpriseToken), false)
  assert.equal(claimExecutorLivenessOwnership(scope, coreToken), true)
})
