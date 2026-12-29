/**
 * [INPUT]: Worker home/workspace roots plus control-plane file-transfer requests.
 * [OUTPUT]: LAN endpoint lifecycle and local stat/prepare/pull/relay operations.
 * [POS]: Worker file-transfer runtime coordinator used by daemon heartbeat and WS dispatch.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import type { ControlPlaneToExecutorMessage, FileTransferOpResult } from '@shared/types'
import { FILE_TRANSFER_MAX_BYTES } from '@shared/file-transfer'
import { pullFileOverLan } from './lan-client'
import { startFileTransferLanServer, type FileTransferLanServer } from './lan-server'
import { resolveTransferFilePath } from './path-guard'
import { downloadFileFromPresignedUrl, uploadFileToPresignedUrl } from './relay-stream'
import { digestLocalFile } from './stream-file'
import { issueFileTransferGrant, revokeFileTransferGrant } from './token-store'

type FileTransferRequest = Extract<ControlPlaneToExecutorMessage, { type: 'executor.file-transfer.request' }>

let lanServer: FileTransferLanServer | null = null
let allowedRoots: string[] = []

export const getFileTransferRuntimeSnapshot = () => ({
  transferListenPort: lanServer?.port,
  transferLanCandidates: lanServer?.candidates ?? [],
})

export const startFileTransferRuntime = async (params: {
  workspaceRoot: string
  workerHome: string
}) => {
  allowedRoots = [params.workspaceRoot, params.workerHome, os.tmpdir()]
  if (!lanServer) {
    lanServer = await startFileTransferLanServer()
  }
  return getFileTransferRuntimeSnapshot()
}

export const stopFileTransferRuntime = async () => {
  if (!lanServer) {
    return
  }
  await lanServer.close().catch(() => undefined)
  lanServer = null
}

const resolveAllowedPath = (filePath: string | undefined) => {
  if (!filePath?.trim()) {
    throw new Error('缺少文件路径。')
  }
  return resolveTransferFilePath({ filePath, allowedRoots })
}

export const handleFileTransferRequest = async (message: FileTransferRequest): Promise<FileTransferOpResult> => {
  try {
    if (message.action === 'stat') {
      const filePath = resolveAllowedPath(message.sourcePath)
      const digest = await digestLocalFile(filePath)
      if (digest.sizeBytes > FILE_TRANSFER_MAX_BYTES) {
        return { ok: false, message: '文件超过跨节点传输上限。' }
      }
      return { ok: true, ...digest }
    }

    if (message.action === 'prepare') {
      if (!lanServer) {
        return { ok: false, transferId: message.transferId ?? '', message: '局域网传输端点未启动。' }
      }
      const filePath = resolveAllowedPath(message.sourcePath)
      const digest = await digestLocalFile(filePath)
      if (digest.sizeBytes > FILE_TRANSFER_MAX_BYTES) {
        return { ok: false, transferId: message.transferId ?? '', message: '文件超过跨节点传输上限。' }
      }
      const transferId = message.transferId?.trim() || randomUUID()
      const token = issueFileTransferGrant({
        transferId,
        filePath,
        sizeBytes: digest.sizeBytes,
        sha256: digest.sha256,
        mimeType: digest.mimeType,
        fileName: digest.fileName,
      })
      return {
        ok: true,
        transferId,
        token,
        listenPort: lanServer.port,
        lanCandidates: lanServer.candidates,
        ...digest,
      }
    }

    if (message.action === 'pull') {
      const targetPath = resolveAllowedPath(message.targetPath)
      if (!message.transferId || !message.token) {
        return { ok: false, message: '缺少 transferId 或一次性 Token。' }
      }
      return pullFileOverLan({
        transferId: message.transferId,
        token: message.token,
        lanCandidates: message.lanCandidates ?? [],
        targetPath,
        expectedSizeBytes: message.expectedSizeBytes,
        expectedSha256: message.expectedSha256,
      })
    }

    if (message.action === 'relay-upload') {
      const sourcePath = resolveAllowedPath(message.sourcePath)
      if (!message.uploadUrl) {
        return { ok: false, message: '缺少对象存储上传地址。' }
      }
      const digest = await uploadFileToPresignedUrl({
        sourcePath,
        uploadUrl: message.uploadUrl,
        contentType: message.contentType,
      })
      return { ok: true, sizeBytes: digest.sizeBytes, sha256: digest.sha256 }
    }

    if (message.action === 'relay-download') {
      const targetPath = resolveAllowedPath(message.targetPath)
      if (!message.downloadUrl) {
        return { ok: false, message: '缺少对象存储下载地址。' }
      }
      const digest = await downloadFileFromPresignedUrl({
        downloadUrl: message.downloadUrl,
        targetPath,
        expectedSizeBytes: message.expectedSizeBytes,
        expectedSha256: message.expectedSha256,
      })
      return { ok: true, targetPath, sizeBytes: digest.sizeBytes, sha256: digest.sha256 }
    }

    if (message.action === 'revoke') {
      if (message.transferId) {
        revokeFileTransferGrant(message.transferId)
      }
      return { ok: true }
    }

    return { ok: false, message: '未知的文件传输动作。' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '文件传输失败。' }
  }
}
