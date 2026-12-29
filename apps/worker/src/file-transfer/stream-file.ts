/**
 * [INPUT]: Local file paths and readable/writable byte streams.
 * [OUTPUT]: Streamed copies with SHA-256 and size, plus atomic .part rename.
 * [POS]: File-transfer I/O core; never buffers a whole file in memory.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { guessMimeTypeFromName } from '@shared/file-transfer'

export type StreamDigest = {
  sizeBytes: number
  sha256: string
}

const createDigestTransform = () => {
  const hash = createHash('sha256')
  let sizeBytes = 0
  const transform = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      hash.update(buffer)
      sizeBytes += buffer.byteLength
      callback(null, buffer)
    },
  })
  return {
    transform,
    digest: (): StreamDigest => ({
      sizeBytes,
      sha256: hash.digest('hex'),
    }),
  }
}

export const digestLocalFile = async (filePath: string): Promise<StreamDigest & { fileName: string; mimeType: string }> => {
  const info = await stat(filePath)
  if (!info.isFile()) {
    throw new Error('目标不是可传输的文件。')
  }
  const hasher = createDigestTransform()
  await pipeline(createReadStream(filePath), hasher.transform, async function* (source) {
    for await (const _chunk of source) {
      // drain without retaining bytes
    }
  })
  const digest = hasher.digest()
  if (digest.sizeBytes !== info.size) {
    throw new Error('读取文件时字节大小发生变化。')
  }
  const fileName = path.basename(filePath)
  return { ...digest, fileName, mimeType: guessMimeTypeFromName(fileName) }
}

export const writeStreamAtomically = async (params: {
  targetPath: string
  source: NodeJS.ReadableStream
  expectedSizeBytes?: number
  expectedSha256?: string
}): Promise<StreamDigest> => {
  await mkdir(path.dirname(params.targetPath), { recursive: true })
  const partPath = `${params.targetPath}.part`
  const hasher = createDigestTransform()
  try {
    await pipeline(params.source, hasher.transform, createWriteStream(partPath))
    const digest = hasher.digest()
    if (params.expectedSizeBytes !== undefined && digest.sizeBytes !== params.expectedSizeBytes) {
      throw new Error(`文件大小校验失败：期望 ${params.expectedSizeBytes}，实际 ${digest.sizeBytes}。`)
    }
    if (params.expectedSha256 && digest.sha256 !== params.expectedSha256) {
      throw new Error('文件 SHA-256 校验失败。')
    }
    await rename(partPath, params.targetPath)
    return digest
  } catch (error) {
    await unlink(partPath).catch(() => undefined)
    throw error
  }
}

export const openFileReadStream = (filePath: string) => createReadStream(filePath)
