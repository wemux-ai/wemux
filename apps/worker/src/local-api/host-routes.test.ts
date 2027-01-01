import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { handleHostLocalApiRequest, isLoopbackLocalRequest } from './host-routes'
import { loadWorkerConfig } from '../core/config'
import { updateWorkerRuntimeState } from '../core/runtime-state'
import { getHostComputerController, resetHostComputerRuntimeForTests } from '../host/computer/runtime'

const createRequest = (method: string, body?: unknown, headers: http.IncomingHttpHeaders = {}) => {
  const request = new EventEmitter() as unknown as http.IncomingMessage
  request.method = method
  request.headers = {
    host: '127.0.0.1:48121',
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...headers,
  }
  Object.defineProperty(request, 'socket', {
    value: { remoteAddress: '127.0.0.1', localPort: 48121 },
    writable: true,
  })
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  request[Symbol.asyncIterator] = async function* () {
    for (const chunk of chunks) {
      yield chunk
    }
  }
  return request
}

const createResponse = () => {
  const state: { statusCode: number; payload: unknown } = { statusCode: 0, payload: null }
  const response = {
    setHeader() {},
    end(body?: string) {
      state.payload = body ? JSON.parse(body.replace(/\n$/, '')) : null
    },
    state,
  } as unknown as http.ServerResponse & { state: typeof state }
  return response
}

const readJsonBody = async <T,>(request: http.IncomingMessage) => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
}

const invokeHostRoute = async (method: string, pathname: string, options: {
  remoteAddress?: string
  body?: unknown
  headers?: http.IncomingHttpHeaders
} = {}) => {
  const request = createRequest(method, options.body, options.headers)
  if (options.remoteAddress) {
    ;(request as unknown as { socket: { remoteAddress?: string } }).socket.remoteAddress = options.remoteAddress
  }
  const response = createResponse()
  const handled = await handleHostLocalApiRequest({
    request,
    response,
    url: new URL(`http://127.0.0.1:48121${pathname}`),
    sendJson(_res, statusCode, payload) {
      response.state.statusCode = statusCode
      response.state.payload = payload
    },
    readJsonBody,
  })
  return { handled, ...response.state }
}

const withTempWorkerHome = async (run: () => Promise<void>) => {
  const previousHome = process.env.WEMUX_WORKER_HOME
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'wemux-host-routes-test-'))
  process.env.WEMUX_WORKER_HOME = tmp
  updateWorkerRuntimeState({ config: undefined, paired: false, connected: false, executorId: undefined, featureFlags: undefined })
  try {
    await run()
  } finally {
    if (previousHome === undefined) {
      delete process.env.WEMUX_WORKER_HOME
    } else {
      process.env.WEMUX_WORKER_HOME = previousHome
    }
    await rm(tmp, { recursive: true, force: true })
  }
}

test('isLoopbackLocalRequest only accepts loopback socket addresses', () => {
  assert.equal(isLoopbackLocalRequest('127.0.0.1'), true)
  assert.equal(isLoopbackLocalRequest('::1'), true)
  assert.equal(isLoopbackLocalRequest('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackLocalRequest('192.168.1.10'), false)
  assert.equal(isLoopbackLocalRequest(''), false)
})

test('host local API rejects non-loopback requests and exposes local status/enable gating', async () => {
  await withTempWorkerHome(async () => {
    const remote = await invokeHostRoute('GET', '/api/host/status', { remoteAddress: '10.0.0.8' })
    assert.equal(remote.handled, true)
    assert.equal(remote.statusCode, 403)

    const status = await invokeHostRoute('GET', '/api/host/status')
    assert.equal(status.statusCode, 200)
    assert.equal((status.payload as { hostEnabled: boolean }).hostEnabled, false)
    assert.equal((status.payload as { reportingActive: boolean }).reportingActive, false)

    const enable = await invokeHostRoute('POST', '/api/host/enable', { body: {} })
    assert.equal(enable.statusCode, 409)

    const rotate = await invokeHostRoute('POST', '/api/host/approval-code/rotate', { body: {} })
    assert.equal(rotate.statusCode, 409)

    const enrollMissing = await invokeHostRoute('POST', '/api/host/enroll', { body: {} })
    assert.equal(enrollMissing.statusCode, 400)
    assert.match((enrollMissing.payload as { message: string }).message, /enrollmentCode/)

    const stop = await invokeHostRoute('POST', '/api/host/stop', { body: {} })
    assert.equal(stop.statusCode, 200)
    assert.equal((stop.payload as { ok: boolean }).ok, true)

    const emergency = await invokeHostRoute('POST', '/api/host/emergency-stop', { body: {} })
    assert.equal(emergency.statusCode, 200)
    assert.equal((emergency.payload as { ok: boolean }).ok, true)

    const unrelated = await handleHostLocalApiRequest({
      request: createRequest('GET'),
      response: createResponse(),
      url: new URL('http://127.0.0.1:48121/api/status'),
      sendJson() {},
      readJsonBody,
    })
    assert.equal(unrelated, false)
  })
})

test('host local API rejects cross-origin and simple text/plain writes before mutation', async () => {
  await withTempWorkerHome(async () => {
    const remotePost = await invokeHostRoute('POST', '/api/host/enable', {
      remoteAddress: '10.0.0.8',
      body: {},
    })
    assert.equal(remotePost.statusCode, 403)

    const crossOrigin = await invokeHostRoute('POST', '/api/host/enable', {
      body: {},
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
    })
    assert.equal(crossOrigin.statusCode, 403)
    assert.equal((crossOrigin.payload as { code?: string }).code, 'forbidden_origin')

    const simpleForm = await invokeHostRoute('POST', '/api/host/stop', {
      body: 'ignored',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'text/plain',
      },
    })
    assert.equal(simpleForm.statusCode, 403)
    assert.equal((simpleForm.payload as { code?: string }).code, 'forbidden_origin')

    const sameOriginSimple = await invokeHostRoute('POST', '/api/host/stop', {
      body: 'ignored',
      headers: {
        origin: 'http://127.0.0.1:48121',
        'content-type': 'text/plain',
      },
    })
    assert.equal(sameOriginSimple.statusCode, 403)
    assert.equal((sameOriginSimple.payload as { code?: string }).code, 'unsupported_content_type')

    const reboundHost = await invokeHostRoute('POST', '/api/host/stop', {
      body: {},
      headers: {
        host: 'evil.example:48121',
        'content-type': 'application/json',
      },
    })
    assert.equal(reboundHost.statusCode, 403)
    assert.equal((reboundHost.payload as { code?: string }).code, 'invalid_host')

    const sameOrigin = await invokeHostRoute('POST', '/api/host/stop', {
      body: {},
      headers: {
        origin: 'http://127.0.0.1:48121',
        'content-type': 'application/json',
      },
    })
    assert.equal(sameOrigin.statusCode, 200)
  })
})

test('host status exposes active control holder and local stop clears it fail-closed', async () => {
  await withTempWorkerHome(async () => {
    resetHostComputerRuntimeForTests()
    try {
      const controller = getHostComputerController(loadWorkerConfig(), { computerId: 'computer-1', driver: 'fake' })
      controller.applyLeaseState({
        status: 'controlled',
        leaseId: 'lease-1',
        generation: 1,
        epoch: 1,
        holderActorType: 'bot',
        holderActorId: 'bot-a',
        expiresAt: '2099-01-01T00:00:00.000Z',
      })
      const status = await invokeHostRoute('GET', '/api/host/status')
      assert.equal(status.statusCode, 200)
      assert.deepEqual((status.payload as { control?: unknown }).control, {
        status: 'controlled',
        holderActorType: 'bot',
        holderActorId: 'bot-a',
      })

      const stop = await invokeHostRoute('POST', '/api/host/stop', { body: {} })
      assert.equal(stop.statusCode, 200)
      const stopStatus = stop.payload as { ok: boolean; status: { control?: unknown } }
      assert.equal(stopStatus.ok, true)
      assert.equal(stopStatus.status.control, undefined)

      const afterStop = await invokeHostRoute('GET', '/api/host/status')
      assert.equal((afterStop.payload as { control?: unknown }).control, undefined)
    } finally {
      resetHostComputerRuntimeForTests()
    }
  })
})

test('permission prompt and refresh endpoints validate targets and require local write auth', async () => {
  await withTempWorkerHome(async () => {
    const crossOrigin = await invokeHostRoute('POST', '/api/host/permissions/prompt', {
      body: { target: 'screenRecording' },
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
    })
    assert.equal(crossOrigin.statusCode, 403)

    const sameOriginHeaders = {
      origin: 'http://127.0.0.1:48121',
      'content-type': 'application/json',
    }
    const invalidTarget = await invokeHostRoute('POST', '/api/host/permissions/prompt', {
      body: { target: 'camera' },
      headers: sameOriginHeaders,
    })
    assert.equal(invalidTarget.statusCode, 400)

    const prompt = await invokeHostRoute('POST', '/api/host/permissions/prompt', {
      body: { target: 'accessibility' },
      headers: sameOriginHeaders,
    })
    assert.equal(prompt.statusCode, 200)
    assert.equal((prompt.payload as { hostEnabled?: boolean }).hostEnabled, false)

    const refresh = await invokeHostRoute('POST', '/api/host/permissions/refresh', {
      body: {},
      headers: sameOriginHeaders,
    })
    assert.equal(refresh.statusCode, 200)
  })
})
