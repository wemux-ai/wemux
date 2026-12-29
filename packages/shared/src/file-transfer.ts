/**
 * [INPUT]: Cross-node file transfer requests, LAN candidates, and local file paths.
 * [OUTPUT]: Shared transfer contracts, channel/mode enums, and path/LAN candidate guards.
 * [POS]: Cross-runtime file-transfer contract used by server signaling, worker engines, and Bot tools.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export const FILE_TRANSFER_TOKEN_TTL_MS = 90_000
export const FILE_TRANSFER_LAN_PROBE_TIMEOUT_MS = 800
export const FILE_TRANSFER_MAX_BYTES = 2 * 1024 * 1024 * 1024

export type FileTransferChannel = 'lan_direct' | 'cloud_relay'
export type FileTransferMode = 'auto' | 'lan' | 'relay'

export type FileTransferLanCandidate = {
  host: string
  port: number
}

export type FileTransferStatResult = {
  ok: boolean
  fileName?: string
  mimeType?: string
  sizeBytes?: number
  sha256?: string
  message?: string
}

export type FileTransferPrepareResult = {
  ok: boolean
  transferId: string
  token?: string
  listenPort?: number
  lanCandidates?: FileTransferLanCandidate[]
  fileName?: string
  mimeType?: string
  sizeBytes?: number
  sha256?: string
  message?: string
}

export type FileTransferPullResult = {
  ok: boolean
  targetPath?: string
  sizeBytes?: number
  sha256?: string
  message?: string
}

export type FileTransferRelayResult = {
  ok: boolean
  targetPath?: string
  sizeBytes?: number
  sha256?: string
  message?: string
}

export type FileTransferOpResult =
  | FileTransferStatResult
  | FileTransferPrepareResult
  | FileTransferPullResult
  | FileTransferRelayResult
  | { ok: boolean; message?: string }

export type FileTransferResult = {
  ok: boolean
  channel?: FileTransferChannel
  fallbackReason?: string
  targetPath: string
  sizeBytes: number
  sha256: string
  durationMs: number
  transferId: string
  sourceNodeId: string
  targetNodeId: string
  message?: string
}

export type DriveBinaryFileResult = {
  ok: boolean
  fileId: string
  name: string
  mimeType: string | null
  sizeBytes: number
  sha256: string
  localPath?: string
  message?: string
}

const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|127\.)/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])

export const isLanTransferHost = (host: string) => {
  const value = host.trim().toLowerCase()
  if (!value) {
    return false
  }
  if (LOOPBACK_HOSTS.has(value) || PRIVATE_IPV4.test(value)) {
    return true
  }
  return value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')
}

export const isValidTransferPort = (port: number) => (
  Number.isInteger(port) && port > 0 && port <= 65_535
)

export const normalizeLanCandidates = (candidates: FileTransferLanCandidate[] | undefined) => {
  const seen = new Set<string>()
  const normalized: FileTransferLanCandidate[] = []
  for (const candidate of candidates ?? []) {
    const host = candidate.host.trim()
    if (!isLanTransferHost(host) || !isValidTransferPort(candidate.port)) {
      continue
    }
    const key = `${host}:${candidate.port}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    normalized.push({ host, port: candidate.port })
  }
  return normalized
}

export const hasPathTraversal = (value: string) => {
  const trimmed = value.trim()
  if (!trimmed) {
    return true
  }
  return trimmed.split(/[\\/]+/).some((segment) => segment === '..')
}

export const isAbsoluteLocalPath = (value: string) => {
  const trimmed = value.trim()
  return trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
}

export const guessMimeTypeFromName = (fileName: string) => {
  const lower = fileName.trim().toLowerCase()
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.zip')) return 'application/zip'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.html')) return 'text/html'
  if (lower.endsWith('.txt')) return 'text/plain'
  return 'application/octet-stream'
}

export const nodesShareTransferScope = (params: {
  sourceOwnerUserId: string
  targetOwnerUserId: string
  sourceWorkspaceIds?: string[]
  targetWorkspaceIds?: string[]
}) => {
  if (params.sourceOwnerUserId && params.sourceOwnerUserId === params.targetOwnerUserId) {
    return true
  }
  const sourceIds = new Set((params.sourceWorkspaceIds ?? []).map((id) => id.trim()).filter(Boolean))
  return (params.targetWorkspaceIds ?? []).some((id) => sourceIds.has(id.trim()))
}
