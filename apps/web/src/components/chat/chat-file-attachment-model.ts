/**
 * [INPUT]: Chat attachments and Bot tool payloads for Drive/transfer/chat.send/handoff.
 * [OUTPUT]: Normalized file-card models, size/duration labels, and SHA-256 prefixes.
 * [POS]: Pure presentation model for chat file/video cards; no DOM or network I/O.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { guessMimeTypeFromName, type FileTransferChannel } from '@shared/file-transfer'
import { normalizeTaskChatAttachments, type TaskChatAttachment } from '@shared/task-chat-attachment'
import { isRecord } from '@shared/utils'

export type ChatFileKind = 'code' | 'video' | 'image' | 'file'

export type ChatFileCardModel = {
  id: string
  filename: string
  mimeType?: string
  sizeBytes?: number
  sha256?: string
  channel?: FileTransferChannel
  fallbackReason?: string
  targetPath?: string
  durationMs?: number
  downloadUrl?: string
  kind: ChatFileKind
  source: 'attachment' | 'transfer' | 'drive' | 'chat'
}

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'py', 'go', 'rs', 'java', 'kt',
  'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'swift', 'sh', 'bash', 'zsh',
  'yml', 'yaml', 'toml', 'xml', 'html', 'css', 'scss', 'md', 'sql',
])

const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'])

const FILE_TOOL_NAMES = [
  'transfer_file',
  'drive.upload_file',
  'drive.download_file',
  'chat.send',
  'agent.handoff',
] as const

const readTrimmedString = (value: unknown) => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
)

const readNonNegativeNumber = (value: unknown) => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
)

const fileExtension = (filename: string) => {
  const base = filename.trim().split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export const classifyChatFileKind = (filename: string, mimeType?: string): ChatFileKind => {
  const mime = (mimeType || guessMimeTypeFromName(filename)).toLowerCase()
  const ext = fileExtension(filename)
  if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
    return 'video'
  }
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
    return 'image'
  }
  if (
    mime.includes('javascript')
    || mime.includes('json')
    || mime.includes('xml')
    || CODE_EXTENSIONS.has(ext)
  ) {
    return 'code'
  }
  return 'file'
}

export const formatChatFileSize = (bytes?: number) => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return undefined
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  }
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

export const formatChatTransferDuration = (durationMs?: number) => {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return undefined
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`
  }
  return `${(durationMs / 1000).toFixed(1)}s`
}

export const sha256Prefix = (sha256?: string, length = 12) => {
  const value = sha256?.trim()
  if (!value) {
    return undefined
  }
  return value.length > length ? value.slice(0, length) : value
}

export const isBrowserDownloadUrl = (url?: string) => {
  const value = url?.trim() ?? ''
  return /^(https?:|blob:|data:|\/)/i.test(value)
}

export const basenameFromPath = (value?: string) => {
  const trimmed = value?.trim()
  if (!trimmed) {
    return undefined
  }
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1]
}

const parseJsonValue = (value: unknown): unknown => {
  if (typeof value !== 'string') {
    return value
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return undefined
  }
}

export const unwrapToolPayload = (value: unknown): unknown => {
  const parsed = parseJsonValue(value) ?? value
  if (!isRecord(parsed)) {
    return parsed
  }
  if (Array.isArray(parsed.content)) {
    const textPart = parsed.content.find((item) => isRecord(item) && item.type === 'text' && typeof item.text === 'string')
    if (isRecord(textPart) && typeof textPart.text === 'string') {
      return unwrapToolPayload(textPart.text)
    }
  }
  if (typeof parsed.text === 'string' && (parsed.text.trim().startsWith('{') || parsed.text.trim().startsWith('['))) {
    return unwrapToolPayload(parsed.text)
  }
  return parsed
}

const normalizeToolName = (name: string) => name.trim().toLowerCase().replace(/[:/]+/g, '.')

export const isChatFileToolName = (name: string) => {
  const normalized = normalizeToolName(name)
  return FILE_TOOL_NAMES.some((toolName) => (
    normalized === toolName || normalized.endsWith(`.${toolName}`) || normalized.endsWith(`_${toolName.replace('.', '_')}`)
  ))
}

const cardFromAttachment = (attachment: TaskChatAttachment, source: ChatFileCardModel['source']): ChatFileCardModel => {
  const mimeType = attachment.mimeType || attachment.contentType
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType,
    sizeBytes: attachment.sizeBytes,
    sha256: attachment.sha256,
    channel: attachment.channel,
    fallbackReason: attachment.fallbackReason,
    targetPath: attachment.targetPath,
    durationMs: attachment.durationMs,
    downloadUrl: isBrowserDownloadUrl(attachment.url) ? attachment.url : undefined,
    kind: classifyChatFileKind(attachment.filename, mimeType),
    source,
  }
}

export const chatFileCardsFromAttachments = (attachments: TaskChatAttachment[] | undefined): ChatFileCardModel[] => (
  (attachments ?? [])
    .filter((attachment) => attachment.filename)
    .map((attachment) => cardFromAttachment(attachment, attachment.kind === 'transfer' ? 'transfer' : attachment.kind === 'drive' ? 'drive' : 'attachment'))
)

const cardFromRecord = (
  record: Record<string, unknown>,
  fallback: Partial<ChatFileCardModel> & { source: ChatFileCardModel['source'] },
): ChatFileCardModel | null => {
  const filename = readTrimmedString(record.filename)
    || readTrimmedString(record.name)
    || basenameFromPath(readTrimmedString(record.targetPath) || readTrimmedString(record.localPath) || fallback.targetPath)
    || fallback.filename
  if (!filename) {
    return null
  }

  const mimeType = readTrimmedString(record.mimeType) || readTrimmedString(record.contentType) || fallback.mimeType
  const targetPath = readTrimmedString(record.targetPath) || readTrimmedString(record.localPath) || fallback.targetPath
  const channelValue = readTrimmedString(record.channel)
  const channel = channelValue === 'lan_direct' || channelValue === 'cloud_relay' ? channelValue : fallback.channel
  const id = readTrimmedString(record.transferId)
    || readTrimmedString(record.fileId)
    || readTrimmedString(record.driveFileId)
    || readTrimmedString(record.id)
    || fallback.id
    || `${fallback.source}:${filename}`

  return {
    id,
    filename,
    mimeType,
    sizeBytes: readNonNegativeNumber(record.sizeBytes) ?? fallback.sizeBytes,
    sha256: readTrimmedString(record.sha256) || fallback.sha256,
    channel,
    fallbackReason: readTrimmedString(record.fallbackReason) || fallback.fallbackReason,
    targetPath,
    durationMs: readNonNegativeNumber(record.durationMs) ?? fallback.durationMs,
    downloadUrl: fallback.downloadUrl,
    kind: classifyChatFileKind(filename, mimeType),
    source: fallback.source,
  }
}

export const parseChatFileToolCards = (tool: { name: string; args?: string; result?: string }): ChatFileCardModel[] => {
  if (!isChatFileToolName(tool.name)) {
    return []
  }

  const normalizedName = normalizeToolName(tool.name)
  const args = unwrapToolPayload(tool.args ?? '')
  const result = unwrapToolPayload(tool.result ?? '')
  const argsRecord = isRecord(args) ? args : {}
  const resultRecord = isRecord(result) ? result : {}

  if (normalizedName.endsWith('chat.send') || normalizedName.endsWith('agent.handoff')) {
    const attachments = normalizeTaskChatAttachments(
      Array.isArray(argsRecord.attachments) ? argsRecord.attachments
        : Array.isArray(resultRecord.attachments) ? resultRecord.attachments
          : [],
    )
    return chatFileCardsFromAttachments(attachments).map((card) => ({ ...card, source: 'chat' }))
  }

  if (normalizedName.endsWith('transfer_file')) {
    const card = cardFromRecord(resultRecord, {
      source: 'transfer',
      filename: basenameFromPath(readTrimmedString(argsRecord.targetPath) || readTrimmedString(argsRecord.sourcePath)),
      targetPath: readTrimmedString(argsRecord.targetPath),
    })
    return card ? [card] : []
  }

  if (normalizedName.endsWith('drive.upload_file') || normalizedName.endsWith('drive.download_file')) {
    const card = cardFromRecord(resultRecord, {
      source: 'drive',
      filename: readTrimmedString(argsRecord.name) || basenameFromPath(readTrimmedString(argsRecord.localPath) || readTrimmedString(argsRecord.targetPath)),
      targetPath: readTrimmedString(argsRecord.targetPath) || readTrimmedString(argsRecord.localPath),
    })
    return card ? [card] : []
  }

  return []
}
