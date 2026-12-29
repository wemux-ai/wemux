// [INPUT]: Newline-delimited JSON commands on stdin: publish / drop-clients / close; loopback HTTP GET /api/host/action-events.
// [OUTPUT]: Isolated fixture process serving worker-shaped SSE (ready {v:1,seq} then computer.action frames) on an ephemeral 127.0.0.1 port.
// [POS]: Test-only stand-in worker process for cross-process loopback integration; never touches a real worker, Electron, input or permissions.

import http from 'node:http'
import readline from 'node:readline'

let seq = 0
let port = 0
let connections = 0
let closed = false
const clients = new Set()

const has = (headers, name) => Object.prototype.hasOwnProperty.call(headers, name)

/** Fixture-side mirror of the worker trusted-subscriber auth gate (Host, Accept, no browser metadata). */
const authorizeSubscription = (request) => {
  if (request.method !== 'GET') return { status: 405, code: 'method_not_allowed' }
  const headers = request.headers
  const host = typeof headers.host === 'string' ? headers.host.trim().toLowerCase() : ''
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
  if (!allowedHosts.has(host)) return { status: 403, code: 'invalid_host' }
  if (has(headers, 'origin')) return { status: 403, code: 'forbidden_origin' }
  if (has(headers, 'referer')) return { status: 403, code: 'forbidden_referer' }
  if (has(headers, 'sec-fetch-site') || has(headers, 'sec-fetch-dest') || has(headers, 'sec-fetch-user')) {
    return { status: 403, code: 'forbidden_fetch_metadata' }
  }
  if (has(headers, 'sec-fetch-mode') && headers['sec-fetch-mode'].trim().toLowerCase() !== 'cors') {
    return { status: 403, code: 'forbidden_fetch_metadata' }
  }
  const accept = typeof headers.accept === 'string' ? headers.accept : ''
  if (!accept.split(',').map((entry) => entry.split(';', 1)[0]?.trim().toLowerCase()).includes('text/event-stream')) {
    return { status: 406, code: 'unsupported_accept' }
  }
  return null
}

const write = (text) => {
  for (const response of [...clients]) {
    try {
      response.write(text)
    } catch {
      clients.delete(response)
    }
  }
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (url.pathname !== '/api/host/action-events') {
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ message: 'not found' }))
    return
  }
  const denial = authorizeSubscription(request)
  if (denial) {
    process.stdout.write(`REJECTED ${denial.code}\n`)
    response.writeHead(denial.status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ message: denial.code, code: denial.code }))
    return
  }
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  response.write(`event: ready\ndata: ${JSON.stringify({ v: 1, seq })}\n\n`)
  connections += 1
  clients.add(response)
  process.stdout.write(`CONNECTIONS ${connections}\n`)
  const cleanup = () => clients.delete(response)
  request.once('close', cleanup)
  response.once('close', cleanup)
  response.once('error', cleanup)
})

const shutdown = () => {
  if (closed) return
  closed = true
  for (const response of [...clients]) {
    clients.delete(response)
    response.destroy()
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 200).unref()
}

server.listen(0, '127.0.0.1', () => {
  port = server.address().port
  process.stdout.write(`PORT ${port}\n`)
})

const input = readline.createInterface({ input: process.stdin })
input.on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.type === 'publish') {
    seq += 1
    const draft = message.draft && typeof message.draft === 'object' ? message.draft : {}
    const kind = draft.kind ?? 'cursor'
    const emittedAt = typeof draft.emittedAt === 'number' ? draft.emittedAt : Date.now()
    const event = {
      v: 1,
      kind,
      origin: 'native-action',
      authoritative: true,
      sessionId: 'run-1',
      ...(kind === 'cursor' || kind === 'click' ? { actor: { actorType: 'bot', id: 'bot-1', name: 'Wemux' } } : {}),
      ...draft,
      seq,
      emittedAt,
    }
    write(`event: computer.action\ndata: ${JSON.stringify(event)}\n\n`)
  } else if (message.type === 'drop-clients') {
    for (const response of [...clients]) {
      clients.delete(response)
      response.destroy()
    }
    process.stdout.write('DROPPED 1\n')
  } else if (message.type === 'close') {
    shutdown()
  }
})

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
