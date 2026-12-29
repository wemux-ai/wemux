import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pullFileOverLan } from './lan-client'
import { startFileTransferLanServer } from './lan-server'
import { resolveTransferFilePath } from './path-guard'
import { downloadFileFromPresignedUrl, uploadFileToPresignedUrl } from './relay-stream'
import { digestLocalFile } from './stream-file'
import {
  consumeFileTransferGrant,
  issueFileTransferGrant,
  resetFileTransferGrantsForTest,
} from './token-store'

const sha256Of = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex')

test('LAN direct transfer streams bytes and matches size plus SHA-256', async () => {
  resetFileTransferGrantsForTest()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-lan-'))
  const sourcePath = path.join(dir, 'source.bin')
  const targetPath = path.join(dir, 'target.bin')
  const payload = randomBytes(256 * 1024)
  await writeFile(sourcePath, payload)
  const digest = await digestLocalFile(sourcePath)
  const server = await startFileTransferLanServer({ host: '127.0.0.1' })
  const transferId = 'lan-transfer-1'
  const token = issueFileTransferGrant({
    transferId,
    filePath: sourcePath,
    sizeBytes: digest.sizeBytes,
    sha256: digest.sha256,
    mimeType: digest.mimeType,
    fileName: digest.fileName,
  })

  try {
    const pulled = await pullFileOverLan({
      transferId,
      token,
      lanCandidates: [{ host: '127.0.0.1', port: server.port }],
      targetPath,
      expectedSizeBytes: digest.sizeBytes,
      expectedSha256: digest.sha256,
    })
    assert.equal(pulled.ok, true)
    assert.equal(pulled.sizeBytes, payload.byteLength)
    assert.equal(pulled.sha256, sha256Of(payload))
    assert.deepEqual(await readFile(targetPath), payload)
  } finally {
    await server.close()
  }
})

test('LAN security rejects expired, replayed, and path-traversal requests', async () => {
  resetFileTransferGrantsForTest()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-sec-'))
  const sourcePath = path.join(dir, 'secret.bin')
  await writeFile(sourcePath, Buffer.from('secret-bytes'))
  const digest = await digestLocalFile(sourcePath)
  const server = await startFileTransferLanServer({ host: '127.0.0.1' })

  const expiredId = 'expired-transfer'
  const expiredToken = issueFileTransferGrant({
    transferId: expiredId,
    filePath: sourcePath,
    sizeBytes: digest.sizeBytes,
    sha256: digest.sha256,
    mimeType: digest.mimeType,
    fileName: digest.fileName,
    ttlMs: 1,
    now: Date.now() - 10,
  })

  const replayId = 'replay-transfer'
  const replayToken = issueFileTransferGrant({
    transferId: replayId,
    filePath: sourcePath,
    sizeBytes: digest.sizeBytes,
    sha256: digest.sha256,
    mimeType: digest.mimeType,
    fileName: digest.fileName,
  })

  try {
    const expired = consumeFileTransferGrant({ transferId: expiredId, token: expiredToken })
    assert.equal('error' in expired, true)

    const first = await fetch(`http://127.0.0.1:${server.port}/v1/file-transfer/${replayId}`, {
      headers: { authorization: `Bearer ${replayToken}` },
    })
    assert.equal(first.status, 200)
    await first.arrayBuffer()
    const replay = await fetch(`http://127.0.0.1:${server.port}/v1/file-transfer/${replayId}`, {
      headers: { authorization: `Bearer ${replayToken}` },
    })
    assert.equal(replay.status, 401)

    assert.throws(() => resolveTransferFilePath({
      filePath: path.join(dir, '..', 'etc', 'passwd'),
      allowedRoots: [dir],
    }))
    assert.throws(() => resolveTransferFilePath({
      filePath: '/etc/passwd',
      allowedRoots: [dir],
    }))
  } finally {
    await server.close()
  }
})

test('cloud relay streams multi-MB binary through object storage without whole-file buffering on the fake store', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-relay-'))
  const sourcePath = path.join(dir, 'video.bin')
  const targetPath = path.join(dir, 'video-copy.bin')
  const payload = randomBytes(3 * 1024 * 1024)
  await writeFile(sourcePath, payload)
  const digest = await digestLocalFile(sourcePath)

  const objects = new Map<string, Buffer>()
  const store = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    request.on('end', () => {
      if (request.method === 'PUT') {
        objects.set(request.url ?? '/', Buffer.concat(chunks))
        response.writeHead(200)
        response.end()
        return
      }
      const body = objects.get(request.url ?? '/')
      if (!body) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { 'content-length': String(body.byteLength) })
      response.end(body)
    })
  })
  await new Promise<void>((resolve) => store.listen(0, '127.0.0.1', () => resolve()))
  const address = store.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const objectUrl = `http://127.0.0.1:${port}/relay-object`

  try {
    const uploaded = await uploadFileToPresignedUrl({ sourcePath, uploadUrl: objectUrl, contentType: 'application/octet-stream' })
    assert.equal(uploaded.sha256, digest.sha256)
    const downloaded = await downloadFileFromPresignedUrl({
      downloadUrl: objectUrl,
      targetPath,
      expectedSizeBytes: digest.sizeBytes,
      expectedSha256: digest.sha256,
    })
    assert.equal(downloaded.sizeBytes, payload.byteLength)
    assert.equal(downloaded.sha256, sha256Of(payload))
    assert.deepEqual(await readFile(targetPath), payload)
  } finally {
    await new Promise<void>((resolve, reject) => store.close((error) => (error ? reject(error) : resolve())))
  }
})
