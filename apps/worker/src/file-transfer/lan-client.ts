/**
 * [INPUT]: Source LAN candidates, transferId, one-time token, and local target path.
 * [OUTPUT]: Streamed LAN pull with integrity checks, or a structured unreachable error.
 * [POS]: Target-node LAN Direct P2P client; probes candidates then streams to disk.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { FILE_TRANSFER_LAN_PROBE_TIMEOUT_MS, normalizeLanCandidates, type FileTransferLanCandidate } from '@shared/file-transfer'
import { writeStreamAtomically } from './stream-file'

const probeCandidate = async (candidate: FileTransferLanCandidate, timeoutMs: number) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`http://${candidate.host}:${candidate.port}/health`, {
      method: 'GET',
      signal: controller.signal,
    })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export const pullFileOverLan = async (params: {
  transferId: string
  token: string
  lanCandidates: FileTransferLanCandidate[]
  targetPath: string
  expectedSizeBytes?: number
  expectedSha256?: string
  probeTimeoutMs?: number
}) => {
  const candidates = normalizeLanCandidates(params.lanCandidates)
  if (candidates.length === 0) {
    return { ok: false as const, message: '源节点没有可用的局域网候选地址。' }
  }

  let lastError = '局域网直连探测失败。'
  for (const candidate of candidates) {
    const reachable = await probeCandidate(candidate, params.probeTimeoutMs ?? FILE_TRANSFER_LAN_PROBE_TIMEOUT_MS)
    if (!reachable) {
      lastError = `局域网候选 ${candidate.host}:${candidate.port} 不可达。`
      continue
    }

    try {
      const response = await fetch(
        `http://${candidate.host}:${candidate.port}/v1/file-transfer/${encodeURIComponent(params.transferId)}`,
        {
          method: 'GET',
          headers: { authorization: `Bearer ${params.token}` },
        },
      )
      if (!response.ok || !response.body) {
        lastError = `局域网直连下载失败（HTTP ${response.status}）。`
        continue
      }
      const digest = await writeStreamAtomically({
        targetPath: params.targetPath,
        source: response.body as unknown as NodeJS.ReadableStream,
        expectedSizeBytes: params.expectedSizeBytes,
        expectedSha256: params.expectedSha256,
      })
      return {
        ok: true as const,
        targetPath: params.targetPath,
        sizeBytes: digest.sizeBytes,
        sha256: digest.sha256,
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : '局域网直连传输失败。'
    }
  }

  return { ok: false as const, message: lastError }
}
