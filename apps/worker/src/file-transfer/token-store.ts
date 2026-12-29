/**
 * [INPUT]: Transfer grants bound to a single file and transferId.
 * [OUTPUT]: One-time LAN tokens with TTL, consume-on-use, and expiry cleanup.
 * [POS]: Worker-local authorization store for LAN Direct P2P file pulls.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { FILE_TRANSFER_TOKEN_TTL_MS } from '@shared/file-transfer'

export type FileTransferGrant = {
  transferId: string
  tokenHash: string
  filePath: string
  sizeBytes: number
  sha256: string
  mimeType: string
  fileName: string
  expiresAt: number
  consumed: boolean
}

const grants = new Map<string, FileTransferGrant>()

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

const hashesEqual = (left: string, right: string) => {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

export const issueFileTransferGrant = (params: {
  transferId: string
  filePath: string
  sizeBytes: number
  sha256: string
  mimeType: string
  fileName: string
  ttlMs?: number
  now?: number
}) => {
  const token = randomBytes(32).toString('base64url')
  const now = params.now ?? Date.now()
  grants.set(params.transferId, {
    transferId: params.transferId,
    tokenHash: hashToken(token),
    filePath: params.filePath,
    sizeBytes: params.sizeBytes,
    sha256: params.sha256,
    mimeType: params.mimeType,
    fileName: params.fileName,
    expiresAt: now + (params.ttlMs ?? FILE_TRANSFER_TOKEN_TTL_MS),
    consumed: false,
  })
  return token
}

export const consumeFileTransferGrant = (params: {
  transferId: string
  token: string
  now?: number
}): FileTransferGrant | { error: string; status: number } => {
  const grant = grants.get(params.transferId)
  if (!grant) {
    return { error: '传输授权不存在。', status: 404 }
  }
  const now = params.now ?? Date.now()
  if (grant.expiresAt <= now) {
    grants.delete(params.transferId)
    return { error: '传输 Token 已过期。', status: 401 }
  }
  if (grant.consumed) {
    return { error: '传输 Token 已使用，拒绝重放。', status: 401 }
  }
  if (!hashesEqual(grant.tokenHash, hashToken(params.token))) {
    return { error: '传输 Token 无效。', status: 401 }
  }
  grant.consumed = true
  return grant
}

export const peekFileTransferGrant = (transferId: string) => grants.get(transferId) ?? null

export const revokeFileTransferGrant = (transferId: string) => {
  grants.delete(transferId)
}

export const resetFileTransferGrantsForTest = () => {
  grants.clear()
}
