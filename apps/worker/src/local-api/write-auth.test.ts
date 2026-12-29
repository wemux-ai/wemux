import assert from 'node:assert/strict'
import test from 'node:test'
import {
  authorizeLocalActionEventSubscription,
  authorizeLocalWorkerWriteRequest,
  isLoopbackLocalRequest,
  isStateChangingLocalApiMethod,
  parseLoopbackRequestHost,
} from './write-auth'

const baseWriteInput = {
  method: 'POST',
  remoteAddress: '127.0.0.1',
  localPort: 48121,
  headers: {
    host: '127.0.0.1:48121',
  } as Record<string, string | string[] | undefined>,
}

const assertDenied = (
  decision: ReturnType<typeof authorizeLocalWorkerWriteRequest>,
  code?: string,
) => {
  assert.equal(decision.allowed, false)
  if (decision.allowed) {
    return
  }
  assert.equal(decision.statusCode, 403)
  if (code) {
    assert.equal(decision.code, code)
  }
}

test('isStateChangingLocalApiMethod detects mutation methods only', () => {
  assert.equal(isStateChangingLocalApiMethod('POST'), true)
  assert.equal(isStateChangingLocalApiMethod('put'), true)
  assert.equal(isStateChangingLocalApiMethod('PATCH'), true)
  assert.equal(isStateChangingLocalApiMethod('DELETE'), true)
  assert.equal(isStateChangingLocalApiMethod('GET'), false)
  assert.equal(isStateChangingLocalApiMethod('HEAD'), false)
  assert.equal(isStateChangingLocalApiMethod('OPTIONS'), false)
  assert.equal(isStateChangingLocalApiMethod(undefined), false)
})

test('isLoopbackLocalRequest only accepts loopback socket addresses', () => {
  assert.equal(isLoopbackLocalRequest('127.0.0.1'), true)
  assert.equal(isLoopbackLocalRequest('::1'), true)
  assert.equal(isLoopbackLocalRequest('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackLocalRequest('192.168.1.10'), false)
  assert.equal(isLoopbackLocalRequest(''), false)
})

test('parseLoopbackRequestHost accepts only a loopback Host matching the local port', () => {
  assert.deepEqual(parseLoopbackRequestHost('127.0.0.1:48121', 48121), {
    hostname: '127.0.0.1',
    port: 48121,
    origin: 'http://127.0.0.1:48121',
  })
  assert.deepEqual(parseLoopbackRequestHost('LOCALHOST:48121', 48121), {
    hostname: 'localhost',
    port: 48121,
    origin: 'http://localhost:48121',
  })
  assert.deepEqual(parseLoopbackRequestHost('[::1]:48121', 48121), {
    hostname: '::1',
    port: 48121,
    origin: 'http://[::1]:48121',
  })
  assert.equal(parseLoopbackRequestHost('127.0.0.1:48121', 48122), null)
  assert.equal(parseLoopbackRequestHost('evil.example:48121', 48121), null)
  assert.equal(parseLoopbackRequestHost('127.0.0.1.evil.example:48121', 48121), null)
  assert.equal(parseLoopbackRequestHost('localhost.evil.example:48121', 48121), null)
  assert.equal(parseLoopbackRequestHost('127.0.0.1:48121@evil.example', 48121), null)
  assert.equal(parseLoopbackRequestHost('127.0.0.1:', 48121), null)
  assert.equal(parseLoopbackRequestHost(':48121', 48121), null)
  assert.equal(parseLoopbackRequestHost('::1:48121', 48121), null)
  assert.equal(parseLoopbackRequestHost('', 48121), null)
  assert.equal(parseLoopbackRequestHost(undefined, 48121), null)
})

test('authorizeLocalWorkerWriteRequest allows safe methods without write checks', () => {
  const decision = authorizeLocalWorkerWriteRequest({
    method: 'GET',
    remoteAddress: '10.0.0.8',
    headers: { host: 'evil.example' },
  })
  assert.deepEqual(decision, { allowed: true, reason: 'safe_method' })
})

test('authorizeLocalWorkerWriteRequest allows exact same-origin Worker Console writes', () => {
  const decision = authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: {
      host: '127.0.0.1:48121',
      origin: 'http://127.0.0.1:48121',
      'content-type': 'application/json; charset=utf-8',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
    },
  })
  assert.deepEqual(decision, { allowed: true, reason: 'same_origin_console' })

  const localhostDecision = authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: {
      host: 'localhost:48121',
      origin: 'http://localhost:48121',
    },
  })
  assert.deepEqual(localhostDecision, { allowed: true, reason: 'same_origin_console' })

  const ipv6Decision = authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: {
      host: '[::1]:48121',
      origin: 'http://[::1]:48121',
    },
  })
  assert.deepEqual(ipv6Decision, { allowed: true, reason: 'same_origin_console' })
})

test('authorizeLocalWorkerWriteRequest allows trusted local no-Origin callers', () => {
  assert.deepEqual(authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: { host: '127.0.0.1:48121' },
  }), { allowed: true, reason: 'trusted_local_no_origin' })

  assert.deepEqual(authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: {
      host: '127.0.0.1:48121',
      'content-type': 'application/json',
    },
  }), { allowed: true, reason: 'trusted_local_no_origin' })

  assert.deepEqual(authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    method: 'POST',
    headers: {
      host: '127.0.0.1:48121',
      referer: 'http://127.0.0.1:48121/',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
    },
  }), { allowed: true, reason: 'trusted_local_no_origin' })
})

test('authorizeLocalWorkerWriteRequest rejects non-loopback sockets and DNS-rebinding hosts', () => {
  assertDenied(
    authorizeLocalWorkerWriteRequest({ ...baseWriteInput, remoteAddress: '10.0.0.8' }),
    'non_loopback_remote',
  )

  for (const host of ['evil.example:48121', '127.0.0.1.evil.example:48121', '127.0.0.1:9999', '']) {
    assertDenied(
      authorizeLocalWorkerWriteRequest({
        ...baseWriteInput,
        headers: {
          host,
          origin: 'http://127.0.0.1:48121',
        },
      }),
      'invalid_host',
    )
  }

  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {},
    }),
    'invalid_host',
  )
})

test('authorizeLocalWorkerWriteRequest rejects foreign, read-only CORS, null, and extension origins', () => {
  const origins = [
    'https://evil.example',
    'https://wemux.ai',
    'https://app.wemux.ai',
    'https://preview.wemux.xyz',
    'http://app.wemux.localtest.me:15173',
    'http://127.0.0.1:3000',
    'http://localhost:48121',
    'null',
    'chrome-extension://extension-id',
    'https://127.0.0.1:48121',
    'http://127.0.0.1:48121.evil.example',
    'http://127.0.0.1:48121/',
  ]

  for (const origin of origins) {
    assertDenied(
      authorizeLocalWorkerWriteRequest({
        ...baseWriteInput,
        headers: {
          host: '127.0.0.1:48121',
          origin,
        },
      }),
      'forbidden_origin',
    )
  }

  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {
        host: '127.0.0.1:48121',
        referer: 'https://evil.example/form',
      },
    }),
    'forbidden_referer',
  )
})

test('authorizeLocalWorkerWriteRequest rejects cross-site fetch metadata and simple form content types', () => {
  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {
        host: '127.0.0.1:48121',
        'sec-fetch-site': 'cross-site',
      },
    }),
    'cross_site_request',
  )

  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {
        host: '127.0.0.1:48121',
        'sec-fetch-site': 'same-site',
      },
    }),
    'cross_site_request',
  )

  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {
        host: '127.0.0.1:48121',
        'sec-fetch-mode': 'no-cors',
      },
    }),
    'forbidden_fetch_mode',
  )

  assertDenied(
    authorizeLocalWorkerWriteRequest({
      ...baseWriteInput,
      headers: {
        host: '127.0.0.1:48121',
        'sec-fetch-mode': 'navigate',
      },
    }),
    'forbidden_fetch_mode',
  )

  for (const contentType of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
    assertDenied(
      authorizeLocalWorkerWriteRequest({
        ...baseWriteInput,
        headers: {
          host: '127.0.0.1:48121',
          origin: 'http://127.0.0.1:48121',
          'content-type': contentType,
        },
      }),
      'unsupported_content_type',
    )
  }

  assert.equal(authorizeLocalWorkerWriteRequest({
    ...baseWriteInput,
    headers: {
      host: '127.0.0.1:48121',
      origin: 'http://127.0.0.1:48121',
      'content-type': 'application/merge-patch+json',
    },
  }).allowed, true)
})

const baseSubscriptionInput = {
  method: 'GET',
  remoteAddress: '127.0.0.1',
  localPort: 48121,
  headers: {
    host: '127.0.0.1:48121',
    accept: 'text/event-stream',
  } as Record<string, string | string[] | undefined>,
}

const assertSubscriptionDenied = (
  decision: ReturnType<typeof authorizeLocalActionEventSubscription>,
  code: string,
  statusCode = 403,
) => {
  assert.equal(decision.allowed, false)
  if (decision.allowed) return
  assert.equal(decision.code, code)
  assert.equal(decision.statusCode, statusCode)
}

test('authorizeLocalActionEventSubscription accepts only the trusted desktop main-process SSE request shape', () => {
  assert.deepEqual(authorizeLocalActionEventSubscription(baseSubscriptionInput), {
    allowed: true,
    reason: 'trusted_local_action_subscriber',
  })
  assert.equal(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '[::1]:48121', accept: 'text/event-stream, */*;q=0.1' },
  }).allowed, true)
  assert.equal(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: 'localhost:48121', accept: 'TEXT/EVENT-STREAM' },
  }).allowed, true)
  // Node/undici fetch (the desktop main-process bridge) sends this single fetch-mode header.
  assert.equal(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', 'sec-fetch-mode': 'cors' },
  }).allowed, true)
})

test('authorizeLocalActionEventSubscription rejects writes, non-loopback sockets, bad hosts, browser origins, and non-SSE accept', () => {
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({ ...baseSubscriptionInput, method: 'POST' }), 'method_not_allowed', 405)
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({ ...baseSubscriptionInput, method: 'OPTIONS' }), 'method_not_allowed', 405)
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({ ...baseSubscriptionInput, remoteAddress: '10.0.0.8' }), 'non_loopback_remote')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: 'evil.example:48121', accept: 'text/event-stream' },
  }), 'invalid_host')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48122', accept: 'text/event-stream' },
  }), 'invalid_host')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', origin: 'http://127.0.0.1:48121' },
  }), 'forbidden_origin')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', origin: 'https://evil.example' },
  }), 'forbidden_origin')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', origin: 'null' },
  }), 'forbidden_origin')
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', referer: 'http://127.0.0.1:48121/' },
  }), 'forbidden_referer')
  for (const header of ['sec-fetch-site', 'sec-fetch-dest', 'sec-fetch-user']) {
    assertSubscriptionDenied(authorizeLocalActionEventSubscription({
      ...baseSubscriptionInput,
      headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', [header]: 'same-origin' },
    }), 'forbidden_fetch_metadata')
  }
  for (const mode of ['same-origin', 'navigate', 'no-cors']) {
    assertSubscriptionDenied(authorizeLocalActionEventSubscription({
      ...baseSubscriptionInput,
      headers: { host: '127.0.0.1:48121', accept: 'text/event-stream', 'sec-fetch-mode': mode },
    }), 'forbidden_fetch_metadata')
  }
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121' },
  }), 'unsupported_accept', 406)
  assertSubscriptionDenied(authorizeLocalActionEventSubscription({
    ...baseSubscriptionInput,
    headers: { host: '127.0.0.1:48121', accept: 'application/json, */*' },
  }), 'unsupported_accept', 406)
})
