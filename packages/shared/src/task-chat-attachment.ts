/**
 * [INPUT]: Unknown attachment metadata from task chat and task comment boundaries.
 * [OUTPUT]: Normalized attachment records plus shared comment upload limits.
 * [POS]: Pure cross-runtime attachment contract; object upload remains server-owned.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import type { FileTransferChannel } from './file-transfer'
import { isRecord } from './utils'

export const TASK_COMMENT_ATTACHMENT_LIMIT = 5
export const TASK_COMMENT_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024

export interface TaskChatAttachment {
  id: string
  url: string
  filename: string
  contentType?: string
  /** 'file'（上传副本，默认）| 'drive'（Drive 文件引用）| 'transfer'（跨节点传输产物引用） */
  kind?: 'file' | 'drive' | 'transfer'
  /** kind === 'drive' 时的 Drive 文件记录 id（写回原文件用） */
  driveFileId?: string
  /** kind === 'drive' 时的归属组织（null = 个人文件；写回 drive.write_file 需 scope） */
  driveWorkspaceId?: string | null
  sizeBytes?: number
  sha256?: string
  transferId?: string
  /** Drive / 传输结果里的文件 id；kind=drive 时与 driveFileId 对齐 */
  fileId?: string
  mimeType?: string
  channel?: FileTransferChannel
  fallbackReason?: string
  targetPath?: string
  durationMs?: number
}

const FILE_TRANSFER_CHANNELS = new Set<FileTransferChannel>(['lan_direct', 'cloud_relay'])

const readTrimmedString = (value: unknown) => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

const readNonNegativeNumber = (value: unknown) => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
)

export const normalizeTaskChatAttachments = (value: unknown): TaskChatAttachment[] => {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((item) => {
    if (!isRecord(item)) {
      return []
    }

    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    const filename = typeof item.filename === 'string' ? item.filename.trim() : ''
    const mimeType = readTrimmedString(item.mimeType)
    const contentType = readTrimmedString(item.contentType) || mimeType
    if (!id || !url || !filename) {
      return []
    }

    const kind = item.kind === 'drive' ? 'drive' : item.kind === 'transfer' ? 'transfer' : 'file'
    const fileId = readTrimmedString(item.fileId)
    const driveFileId = readTrimmedString(item.driveFileId) || (kind === 'drive' ? fileId : undefined)

    const driveWorkspaceId = typeof item.driveWorkspaceId === 'string' && item.driveWorkspaceId.trim()
      ? item.driveWorkspaceId.trim()
      : null
    const sizeBytes = readNonNegativeNumber(item.sizeBytes)
    const sha256 = readTrimmedString(item.sha256)
    const transferId = readTrimmedString(item.transferId)
    const channel = typeof item.channel === 'string' && FILE_TRANSFER_CHANNELS.has(item.channel as FileTransferChannel)
      ? item.channel as FileTransferChannel
      : undefined
    const fallbackReason = readTrimmedString(item.fallbackReason)
    const targetPath = readTrimmedString(item.targetPath)
    const durationMs = readNonNegativeNumber(item.durationMs)

    return [{
      id,
      url,
      filename,
      contentType: contentType || undefined,
      kind,
      ...(kind === 'drive' && driveFileId ? { driveFileId } : {}),
      ...(kind === 'drive' ? { driveWorkspaceId } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(sha256 ? { sha256 } : {}),
      ...(kind === 'transfer' && transferId ? { transferId } : {}),
      ...(fileId ? { fileId } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(channel ? { channel } : {}),
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(targetPath ? { targetPath } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    } satisfies TaskChatAttachment]
  })
}
