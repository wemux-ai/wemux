import assert from 'node:assert/strict'
import test from 'node:test'

import { shouldFetchDesktopOverlayAgents } from './desktop-overlay-agents'

test('public unauthenticated pages do not fetch the overlay agent catalog', () => {
  assert.equal(shouldFetchDesktopOverlayAgents({ hasOverlayBridge: false, authToken: null }), false)
  assert.equal(shouldFetchDesktopOverlayAgents({ hasOverlayBridge: false, authToken: 'token' }), false)
  assert.equal(shouldFetchDesktopOverlayAgents({ hasOverlayBridge: true, authToken: null }), false)
})

test('authenticated desktop overlay sessions still fetch the agent catalog', () => {
  assert.equal(shouldFetchDesktopOverlayAgents({ hasOverlayBridge: true, authToken: 'token' }), true)
})
