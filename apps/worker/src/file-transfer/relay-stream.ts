/**
 * [INPUT]: Local file path and object-storage presigned PUT/GET URLs.
 * [OUTPUT]: Streamed upload/download with SHA-256, never buffering the whole object.
 * [POS]: Worker cloud-relay transport for cross-network or offline-LAN fallback.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { digestLocalFile, openFileReadStream, writeStreamAtomically } from './stream-file'

export const uploadFileToPresignedUrl = async (params: {
  sourcePath: string
  uploadUrl: string
  contentType?: string
}) => {
  const digest = await digestLocalFile(params.sourcePath)
  const response = await fetch(params.uploadUrl, {
    method: 'PUT',
    headers: {
      'content-type': params.contentType || digest.mimeType,
      'content-length': String(digest.sizeBytes),
    },
    body: openFileReadStream(params.sourcePath) as unknown as BodyInit,
    duplex: 'half',
  } as RequestInit)
  if (!response.ok) {
    const message = await response.text().catch(() => '')
    throw new Error(message || `对象存储直传失败（HTTP ${response.status}）。`)
  }
  return digest
}

export const downloadFileFromPresignedUrl = async (params: {
  downloadUrl: string
  targetPath: string
  expectedSizeBytes?: number
  expectedSha256?: string
}) => {
  const response = await fetch(params.downloadUrl, { method: 'GET' })
  if (!response.ok || !response.body) {
    throw new Error(`对象存储直下失败（HTTP ${response.status}）。`)
  }
  return writeStreamAtomically({
    targetPath: params.targetPath,
    source: response.body as unknown as NodeJS.ReadableStream,
    expectedSizeBytes: params.expectedSizeBytes,
    expectedSha256: params.expectedSha256,
  })
}
