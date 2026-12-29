import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasPathTraversal,
  isAbsoluteLocalPath,
  isLanTransferHost,
  nodesShareTransferScope,
  normalizeLanCandidates,
} from './file-transfer'

test('normalizeLanCandidates keeps private hosts and drops public or invalid ports', () => {
  const normalized = normalizeLanCandidates([
    { host: '192.168.1.8', port: 41234 },
    { host: '8.8.8.8', port: 41234 },
    { host: '127.0.0.1', port: 41234 },
    { host: '10.0.0.2', port: 0 },
    { host: '192.168.1.8', port: 41234 },
  ])
  assert.deepEqual(normalized, [
    { host: '192.168.1.8', port: 41234 },
    { host: '127.0.0.1', port: 41234 },
  ])
})

test('path helpers reject traversal and relative paths', () => {
  assert.equal(hasPathTraversal('/tmp/ok.bin'), false)
  assert.equal(hasPathTraversal('/tmp/../etc/passwd'), true)
  assert.equal(isAbsoluteLocalPath('/var/data/a.bin'), true)
  assert.equal(isAbsoluteLocalPath('relative/a.bin'), false)
  assert.equal(isLanTransferHost('192.168.0.12'), true)
  assert.equal(isLanTransferHost('1.1.1.1'), false)
})

test('nodesShareTransferScope allows same owner or overlapping workspace', () => {
  assert.equal(nodesShareTransferScope({
    sourceOwnerUserId: 'user-1',
    targetOwnerUserId: 'user-1',
  }), true)
  assert.equal(nodesShareTransferScope({
    sourceOwnerUserId: 'user-1',
    targetOwnerUserId: 'user-2',
    sourceWorkspaceIds: ['ws-1'],
    targetWorkspaceIds: ['ws-1', 'ws-2'],
  }), true)
  assert.equal(nodesShareTransferScope({
    sourceOwnerUserId: 'user-1',
    targetOwnerUserId: 'user-2',
    sourceWorkspaceIds: ['ws-1'],
    targetWorkspaceIds: ['ws-9'],
  }), false)
})
