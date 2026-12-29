import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { normalizeTaskChatAttachments } from '@shared/task-chat-attachment'
import { downloadFileFromPresignedUrl, uploadFileToPresignedUrl } from '../../../worker/src/file-transfer/relay-stream'
import { digestLocalFile } from '../../../worker/src/file-transfer/stream-file'

test('Bot message file refs keep Drive/transfer metadata and receiver can land the bytes locally', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-bot-file-'))
  const sourcePath = path.join(dir, 'clip.mp4')
  const targetPath = path.join(dir, 'inbox', 'clip.mp4')
  const payload = randomBytes(128 * 1024)
  await writeFile(sourcePath, payload)
  const digest = await digestLocalFile(sourcePath)

  const objects = new Map<string, Buffer>()
  const store = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    request.on('end', () => {
      if (request.method === 'PUT') {
        objects.set('drive-file', Buffer.concat(chunks))
        response.writeHead(200)
        response.end()
        return
      }
      const body = objects.get('drive-file')
      if (!body) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200)
      response.end(body)
    })
  })
  await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', () => resolve()))
  const address = store.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const objectUrl = `http://127.0.0.1:${port}/drive-file`

  try {
    await uploadFileToPresignedUrl({ sourcePath, uploadUrl: objectUrl, contentType: 'video/mp4' })
    const attachments = normalizeTaskChatAttachments([{
      id: 'att-1',
      url: 'drive://file-clip',
      filename: 'clip.mp4',
      contentType: 'video/mp4',
      kind: 'drive',
      driveFileId: 'file-clip',
      sizeBytes: digest.sizeBytes,
      sha256: digest.sha256,
    }])
    assert.equal(attachments[0]?.driveFileId, 'file-clip')
    assert.equal(attachments[0]?.sha256, digest.sha256)

    const landed = await downloadFileFromPresignedUrl({
      downloadUrl: objectUrl,
      targetPath,
      expectedSizeBytes: attachments[0]?.sizeBytes,
      expectedSha256: attachments[0]?.sha256,
    })
    assert.equal(landed.sha256, createHash('sha256').update(payload).digest('hex'))
    assert.deepEqual(await readFile(targetPath), payload)
  } finally {
    await new Promise<void>((resolve, reject) => store.close((error) => (error ? reject(error) : resolve())))
  }
})
