import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { ExecutorRecord } from '@shared/types'
import { pullFileOverLan } from '../../../worker/src/file-transfer/lan-client'
import { startFileTransferLanServer } from '../../../worker/src/file-transfer/lan-server'
import { downloadFileFromPresignedUrl, uploadFileToPresignedUrl } from '../../../worker/src/file-transfer/relay-stream'
import { digestLocalFile } from '../../../worker/src/file-transfer/stream-file'
import { issueFileTransferGrant, resetFileTransferGrantsForTest } from '../../../worker/src/file-transfer/token-store'
import { transferFileBetweenNodes, type FileTransferServiceDeps } from './file-transfer-service'

const executor = (id: string, patch: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: id,
  machineId: id,
  machineName: id,
  name: id,
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: os.tmpdir(),
  maxConcurrency: 1,
  capabilities: [],
  labels: [],
  createdAt: new Date().toISOString(),
  transferListenPort: 1,
  executorSource: 'customer-worker',
  runtimeClass: 'user-worker',
  managedBy: 'user',
  billingClass: 'standard',
  ...patch,
})

test('transferFileBetweenNodes uses LAN signaling then streams with matching SHA-256', async () => {
  resetFileTransferGrantsForTest()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-svc-lan-'))
  const sourcePath = path.join(dir, 'source.bin')
  const targetPath = path.join(dir, 'target.bin')
  const payload = randomBytes(64 * 1024)
  await writeFile(sourcePath, payload)
  const digest = await digestLocalFile(sourcePath)
  const lan = await startFileTransferLanServer({ host: '127.0.0.1' })

  const deps: FileTransferServiceDeps = {
    getExecutor: (id) => executor(id, { transferListenPort: lan.port }),
    requestFileTransfer: async (executorId, request) => {
      if (request.action === 'stat') {
        return { ok: true, ...digest }
      }
      if (request.action === 'prepare') {
        const token = issueFileTransferGrant({
          transferId: request.transferId!,
          filePath: sourcePath,
          sizeBytes: digest.sizeBytes,
          sha256: digest.sha256,
          mimeType: digest.mimeType,
          fileName: digest.fileName,
        })
        return {
          ok: true,
          transferId: request.transferId!,
          token,
          listenPort: lan.port,
          lanCandidates: [{ host: '127.0.0.1', port: lan.port }],
          ...digest,
        }
      }
      if (request.action === 'pull') {
        return pullFileOverLan({
          transferId: request.transferId!,
          token: request.token!,
          lanCandidates: request.lanCandidates ?? [],
          targetPath: request.targetPath!,
          expectedSizeBytes: request.expectedSizeBytes,
          expectedSha256: request.expectedSha256,
        })
      }
      return { ok: true }
    },
    createPresignedUploadUrl: async () => {
      throw new Error('LAN path should not use object storage')
    },
    createPresignedDownloadUrl: async () => {
      throw new Error('LAN path should not use object storage')
    },
    deleteObjectKey: async () => undefined,
  }

  try {
    const result = await transferFileBetweenNodes({
      userId: 'user-1',
      sourceNodeId: 'node-a',
      sourcePath,
      targetNodeId: 'node-b',
      targetPath,
      deps,
    })
    assert.equal(result.channel, 'lan_direct')
    assert.equal(result.sizeBytes, payload.byteLength)
    assert.equal(result.sha256, createHash('sha256').update(payload).digest('hex'))
  } finally {
    await lan.close()
  }
})

test('transferFileBetweenNodes falls back to cloud relay when LAN is unreachable', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wemux-svc-relay-'))
  const sourcePath = path.join(dir, 'source.bin')
  const targetPath = path.join(dir, 'target.bin')
  const payload = randomBytes(2 * 1024 * 1024)
  await writeFile(sourcePath, payload)
  const digest = await digestLocalFile(sourcePath)

  const objects = new Map<string, Buffer>()
  const store = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    request.on('end', () => {
      const key = request.url ?? '/'
      if (request.method === 'PUT') {
        objects.set(key, Buffer.concat(chunks))
        response.writeHead(200)
        response.end()
        return
      }
      const body = objects.get(key)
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
  const objectUrl = `http://127.0.0.1:${port}/object`

  const deps: FileTransferServiceDeps = {
    getExecutor: (id) => executor(id, { transferListenPort: 9 }),
    requestFileTransfer: async (_executorId, request) => {
      if (request.action === 'stat') return { ok: true, ...digest }
      if (request.action === 'prepare') {
        return { ok: false, transferId: request.transferId ?? '', message: 'LAN endpoint unavailable' }
      }
      if (request.action === 'relay-upload') {
        const uploaded = await uploadFileToPresignedUrl({
          sourcePath,
          uploadUrl: request.uploadUrl!,
        })
        return { ok: true, sizeBytes: uploaded.sizeBytes, sha256: uploaded.sha256 }
      }
      if (request.action === 'relay-download') {
        const downloaded = await downloadFileFromPresignedUrl({
          downloadUrl: request.downloadUrl!,
          targetPath: request.targetPath!,
          expectedSizeBytes: request.expectedSizeBytes,
          expectedSha256: request.expectedSha256,
        })
        return { ok: true, targetPath: request.targetPath, sizeBytes: downloaded.sizeBytes, sha256: downloaded.sha256 }
      }
      return { ok: true }
    },
    createPresignedUploadUrl: async () => objectUrl,
    createPresignedDownloadUrl: async () => objectUrl,
    deleteObjectKey: async () => undefined,
  }

  try {
    const result = await transferFileBetweenNodes({
      userId: 'user-1',
      sourceNodeId: 'node-a',
      sourcePath,
      targetNodeId: 'node-b',
      targetPath,
      mode: 'auto',
      deps,
    })
    assert.equal(result.channel, 'cloud_relay')
    assert.equal(result.sha256, digest.sha256)
    assert.equal(result.sizeBytes, payload.byteLength)
    assert.ok(result.fallbackReason)
  } finally {
    await new Promise<void>((resolve, reject) => store.close((error) => (error ? reject(error) : resolve())))
  }
})

test('transferFileBetweenNodes rejects cross-owner private nodes', async () => {
  await assert.rejects(() => transferFileBetweenNodes({
    userId: 'user-1',
    sourceNodeId: 'node-a',
    sourcePath: '/tmp/a.bin',
    targetNodeId: 'node-b',
    targetPath: '/tmp/b.bin',
    deps: {
      getExecutor: (id) => executor(id, { ownerUserId: id === 'node-a' ? 'user-1' : 'user-2' }),
      requestFileTransfer: async () => ({ ok: true }),
      createPresignedUploadUrl: async () => 'http://example.invalid',
      createPresignedDownloadUrl: async () => 'http://example.invalid',
      deleteObjectKey: async () => undefined,
    },
  }), /无权|不属于/)
})
