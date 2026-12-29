/**
 * [INPUT]: One-time transfer grants and inbound LAN HTTP pull requests.
 * [OUTPUT]: Token-gated single-file streaming responses on a dedicated transfer port.
 * [POS]: Worker LAN Direct P2P endpoint; exposes only the authorized file for one transferId.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import http from 'node:http'
import os from 'node:os'
import { isLanTransferHost, type FileTransferLanCandidate } from '@shared/file-transfer'
import { consumeFileTransferGrant } from './token-store'
import { openFileReadStream } from './stream-file'

export type FileTransferLanServer = {
  port: number
  candidates: FileTransferLanCandidate[]
  close: () => Promise<void>
}

const collectLanCandidates = (port: number): FileTransferLanCandidate[] => {
  const hosts = new Set<string>(['127.0.0.1'])
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry || entry.internal || !entry.address) {
        continue
      }
      if (entry.family === 'IPv4' && isLanTransferHost(entry.address)) {
        hosts.add(entry.address)
      }
    }
  }
  return [...hosts].map((host) => ({ host, port }))
}

const readBearerToken = (header: string | undefined) => {
  const value = header?.trim() ?? ''
  if (!value.toLowerCase().startsWith('bearer ')) {
    return ''
  }
  return value.slice(7).trim()
}

export const startFileTransferLanServer = async (options?: {
  host?: string
  port?: number
}): Promise<FileTransferLanServer> => {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true }))
      return
    }

    const match = url.pathname.match(/^\/v1\/file-transfer\/([^/]+)$/)
    if (!match || (request.method !== 'GET' && request.method !== 'HEAD')) {
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, message: 'not found' }))
      return
    }

    const transferId = decodeURIComponent(match[1] ?? '')
    const token = readBearerToken(request.headers.authorization) || url.searchParams.get('token') || ''
    if (request.method === 'HEAD') {
      response.writeHead(token ? 204 : 401)
      response.end()
      return
    }

    const grant = consumeFileTransferGrant({ transferId, token })
    if ('error' in grant) {
      response.writeHead(grant.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, message: grant.error }))
      return
    }

    response.writeHead(200, {
      'content-type': grant.mimeType,
      'content-length': String(grant.sizeBytes),
      'x-wemux-sha256': grant.sha256,
      'x-wemux-size': String(grant.sizeBytes),
      'cache-control': 'no-store',
    })
    openFileReadStream(grant.filePath).pipe(response)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options?.port ?? 0, options?.host ?? '0.0.0.0', () => resolve())
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    candidates: collectLanCandidates(port),
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    }),
  }
}
