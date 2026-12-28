import assert from 'node:assert/strict'
import test from 'node:test'
import { parseDriveRouteSearch } from './-drive-route-search'

test('/drive?approvals=1 enables the direct approvals dialog flag', () => {
  assert.deepEqual(parseDriveRouteSearch({ approvals: 1 }), { approvals: 1 })
  assert.deepEqual(parseDriveRouteSearch({ approvals: '1' }), { approvals: 1 })
})

test('/drive ignores other approvals query values', () => {
  assert.deepEqual(parseDriveRouteSearch({}), { approvals: undefined })
  assert.deepEqual(parseDriveRouteSearch({ approvals: '0' }), { approvals: undefined })
  assert.deepEqual(parseDriveRouteSearch({ approvals: 'true' }), { approvals: undefined })
})
