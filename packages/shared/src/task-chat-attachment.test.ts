import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeTaskChatAttachments } from './task-chat-attachment'

test('normalizeTaskChatAttachments keeps legacy plain attachments as kind=file', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'a-1',
    url: '/uploads/attachments/x.png',
    filename: 'x.png',
    contentType: 'image/png',
  }])

  assert.deepEqual(normalized, [{
    id: 'a-1',
    url: '/uploads/attachments/x.png',
    filename: 'x.png',
    contentType: 'image/png',
    kind: 'file',
  }])
})

test('normalizeTaskChatAttachments preserves drive reference attachments', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'drive-file-1',
    url: '/api/drive-attachments/token/download',
    filename: 'report.pdf',
    contentType: 'application/pdf',
    kind: 'drive',
    driveFileId: 'file-1',
  }])

  assert.deepEqual(normalized, [{
    id: 'drive-file-1',
    url: '/api/drive-attachments/token/download',
    filename: 'report.pdf',
    contentType: 'application/pdf',
    kind: 'drive',
    driveFileId: 'file-1',
    driveWorkspaceId: null,
  }])
})

test('normalizeTaskChatAttachments drops driveFileId for non-drive attachments', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'a-2',
    url: '/uploads/attachments/x.txt',
    filename: 'x.txt',
    driveFileId: 'file-1',
  }])

  assert.equal(normalized[0]?.kind, 'file')
  assert.equal(normalized[0]?.driveFileId, undefined)
})

test('normalizeTaskChatAttachments rejects invalid entries', () => {
  assert.deepEqual(normalizeTaskChatAttachments(null), [])
  assert.deepEqual(normalizeTaskChatAttachments([{ id: 'x' }]), [])
  assert.deepEqual(normalizeTaskChatAttachments([{ id: 'x', url: '', filename: 'f' }]), [])
})

test('normalizeTaskChatAttachments preserves binary metadata and transfer refs', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'xfer-1',
    url: 'transfer://xfer-1',
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    kind: 'transfer',
    transferId: 'xfer-1',
    sizeBytes: 2048,
    sha256: 'abc123',
  }])
  assert.deepEqual(normalized, [{
    id: 'xfer-1',
    url: 'transfer://xfer-1',
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    kind: 'transfer',
    transferId: 'xfer-1',
    sizeBytes: 2048,
    sha256: 'abc123',
  }])
})

test('normalizeTaskChatAttachments preserves transfer channel and landing metadata', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'xfer-2',
    url: 'transfer://xfer-2',
    filename: 'clip.mp4',
    mimeType: 'video/mp4',
    kind: 'transfer',
    transferId: 'xfer-2',
    fileId: 'file-clip',
    sizeBytes: 13_002_342,
    sha256: 'abcdef1234567890',
    channel: 'lan_direct',
    targetPath: '/Users/demo/inbox/clip.mp4',
    durationMs: 180,
  }])

  assert.deepEqual(normalized, [{
    id: 'xfer-2',
    url: 'transfer://xfer-2',
    filename: 'clip.mp4',
    contentType: 'video/mp4',
    kind: 'transfer',
    transferId: 'xfer-2',
    fileId: 'file-clip',
    mimeType: 'video/mp4',
    sizeBytes: 13_002_342,
    sha256: 'abcdef1234567890',
    channel: 'lan_direct',
    targetPath: '/Users/demo/inbox/clip.mp4',
    durationMs: 180,
  }])
})

test('normalizeTaskChatAttachments maps drive fileId onto driveFileId', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'drive-3',
    url: 'drive://file-9',
    filename: 'notes.md',
    kind: 'drive',
    fileId: 'file-9',
  }])
  assert.equal(normalized[0]?.driveFileId, 'file-9')
  assert.equal(normalized[0]?.fileId, 'file-9')
})

test('normalizeTaskChatAttachments drops unknown transfer channels', () => {
  const normalized = normalizeTaskChatAttachments([{
    id: 'xfer-3',
    url: 'transfer://xfer-3',
    filename: 'a.bin',
    kind: 'transfer',
    channel: 'wifi',
  }])
  assert.equal(normalized[0]?.channel, undefined)
})

test('normalizeTaskChatAttachments preserves drive workspace scope', () => {
  const team = normalizeTaskChatAttachments([{
    id: 'drive-1',
    url: '/api/drive-attachments/token/download',
    filename: 'report.md',
    kind: 'drive',
    driveFileId: 'file-1',
    driveWorkspaceId: 'ws-1',
  }])
  assert.equal(team[0]?.driveWorkspaceId, 'ws-1')

  const personal = normalizeTaskChatAttachments([{
    id: 'drive-2',
    url: '/api/drive-attachments/token/download',
    filename: 'notes.md',
    kind: 'drive',
    driveFileId: 'file-2',
    driveWorkspaceId: null,
  }])
  assert.equal(personal[0]?.driveWorkspaceId, null)
})
