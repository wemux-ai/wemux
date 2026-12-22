import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeAgentsTab } from './custom-agent-detail-panel-shared'

test('normalizeAgentsTab keeps canonical user-facing tabs', () => {
  for (const tab of ['overview', 'mind', 'model', 'skills', 'mcp', 'channels', 'files', 'heartbeat', 'workspace', 'chat', 'inbox', 'activity']) {
    assert.equal(normalizeAgentsTab(tab), tab)
  }
})

test('normalizeAgentsTab canonicalizes legacy and unknown tab values', () => {
  assert.equal(normalizeAgentsTab('runtime'), 'model')
  assert.equal(normalizeAgentsTab('workdir'), 'files')
  assert.equal(normalizeAgentsTab('advanced'), 'overview')
  assert.equal(normalizeAgentsTab('does-not-exist'), 'overview')
  assert.equal(normalizeAgentsTab(''), undefined)
  assert.equal(normalizeAgentsTab(undefined), undefined)
  assert.equal(normalizeAgentsTab(42), undefined)
})
