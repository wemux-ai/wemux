import assert from 'node:assert/strict'
import test from 'node:test'
import { getNodeVersionStatus, isExecutorUpdateAvailable, isNodeVersionOutdated } from './node-version'

test('version status comparison distinguishes outdated, current, ahead, and unknown', () => {
  assert.equal(getNodeVersionStatus('0.3.136', '0.3.137'), 'outdated')
  assert.equal(getNodeVersionStatus('0.3.137', '0.3.137'), 'current')
  assert.equal(getNodeVersionStatus('0.3.138', '0.3.137'), 'ahead')
  assert.equal(getNodeVersionStatus(undefined, '0.3.137'), 'unknown')
})

test('executor update availability requires both online status and an outdated version', () => {
  assert.equal(isNodeVersionOutdated('0.3.136', '0.3.137'), true)
  assert.equal(isExecutorUpdateAvailable({ status: 'online', version: '0.3.136' }, '0.3.137'), true)
  assert.equal(isExecutorUpdateAvailable({ status: 'offline', version: '0.3.136' }, '0.3.137'), false)
  assert.equal(isExecutorUpdateAvailable({ status: 'paired', version: '0.3.136' }, '0.3.137'), false)
  assert.equal(isExecutorUpdateAvailable({ status: 'online', version: '0.3.137' }, '0.3.137'), false)
  assert.equal(isExecutorUpdateAvailable({ status: 'online', version: undefined }, '0.3.137'), false)
})
