import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  MobileAuthCodeRecord,
  MobileAuthFlowRecord,
  MobileAuthHandoffStore,
  StoredMobileAuthValue,
} from './mobile-auth-handoff-core'

const {
  buildMobileAuthReturnUrl,
  createMobileAuthHandoffService,
  MOBILE_AUTH_CODE_TTL_MS,
  MOBILE_AUTH_FLOW_TTL_MS,
} = await import(new URL('./mobile-auth-handoff-core.ts', import.meta.url).href) as typeof import('./mobile-auth-handoff-core')

type Entry<T> = StoredMobileAuthValue<T> & { consumed: boolean }

const createMemoryStore = () => {
  const flows = new Map<string, Entry<MobileAuthFlowRecord>>()
  const codes = new Map<string, Entry<MobileAuthCodeRecord>>()
  const live = <T>(map: Map<string, Entry<T>>, key: string, now: Date) => {
    const entry = map.get(key)
    if (!entry || entry.consumed || entry.expiresAt.getTime() <= now.getTime()) return null
    return entry
  }
  const store: MobileAuthHandoffStore = {
    putFlow: async (flowId, value, expiresAt) => {
      flows.set(flowId, { value, expiresAt, consumed: false })
    },
    readFlow: async (flowId, now) => {
      const entry = live(flows, flowId, now)
      return entry ? { value: entry.value, expiresAt: entry.expiresAt } : null
    },
    consumeFlow: async (flowId, now) => {
      const entry = live(flows, flowId, now)
      if (!entry) return null
      entry.consumed = true
      return { value: entry.value, expiresAt: entry.expiresAt }
    },
    putCode: async (codeHash, value, expiresAt) => {
      codes.set(codeHash, { value, expiresAt, consumed: false })
    },
    consumeCode: async (codeHash, now) => {
      const entry = live(codes, codeHash, now)
      if (!entry) return null
      entry.consumed = true
      return { value: entry.value, expiresAt: entry.expiresAt }
    },
  }
  return { store, flows, codes }
}

test('mobile handoff flow is state+verifier bound, one-time, and expires', async () => {
  let current = new Date('2026-12-29T00:00:00.000Z')
  const { store } = createMemoryStore()
  const service = createMobileAuthHandoffService(store, () => current)

  const flow = await service.startFlow({ turnstileVerified: true })
  assert.equal(flow.expiresAt.getTime(), current.getTime() + MOBILE_AUTH_FLOW_TTL_MS)
  const read = await service.readFlow(flow.flowId)
  assert.equal(read?.turnstileVerified, true)
  assert.ok(read?.verifierHash)

  const consumed = await service.consumeFlow(flow.flowId)
  assert.equal(consumed?.verifierHash, read?.verifierHash)
  assert.equal(await service.consumeFlow(flow.flowId), null)
  assert.equal(await service.readFlow(flow.flowId), null)

  const expiring = await service.startFlow({ turnstileVerified: false })
  current = new Date(current.getTime() + MOBILE_AUTH_FLOW_TTL_MS + 1)
  assert.equal(await service.readFlow(expiring.flowId), null)
  assert.equal(await service.consumeFlow(expiring.flowId), null)
})

test('mobile handoff code exchanges once only with matching state and verifier', async () => {
  let current = new Date('2026-12-29T00:00:00.000Z')
  const { store } = createMemoryStore()
  const service = createMobileAuthHandoffService(store, () => current)

  const flow = await service.startFlow({ turnstileVerified: false })
  const flowRecord = await service.consumeFlow(flow.flowId)
  assert.ok(flowRecord)
  const issued = await service.issueCode({
    flowId: flow.flowId,
    userId: 'user-1',
    verifierHash: flowRecord.verifierHash,
  })
  assert.equal(issued.expiresAt.getTime(), current.getTime() + MOBILE_AUTH_CODE_TTL_MS)

  assert.equal(await service.exchange({
    flowId: flow.flowId,
    code: issued.code,
    verifier: 'e'.repeat(43),
  }), null)

  const secondFlow = await service.startFlow({ turnstileVerified: false })
  const secondRecord = await service.consumeFlow(secondFlow.flowId)
  assert.ok(secondRecord)
  const secondCode = await service.issueCode({
    flowId: secondFlow.flowId,
    userId: 'user-2',
    verifierHash: secondRecord.verifierHash,
  })
  const exchanged = await service.exchange({
    flowId: secondFlow.flowId,
    code: secondCode.code,
    verifier: secondFlow.verifier,
  })
  assert.deepEqual(exchanged, { userId: 'user-2', flowId: secondFlow.flowId })
  assert.equal(await service.exchange({
    flowId: secondFlow.flowId,
    code: secondCode.code,
    verifier: secondFlow.verifier,
  }), null)

  const expiringFlow = await service.startFlow({ turnstileVerified: false })
  const expiringRecord = await service.consumeFlow(expiringFlow.flowId)
  assert.ok(expiringRecord)
  const expiringCode = await service.issueCode({
    flowId: expiringFlow.flowId,
    userId: 'user-3',
    verifierHash: expiringRecord.verifierHash,
  })
  current = new Date(current.getTime() + MOBILE_AUTH_CODE_TTL_MS + 1)
  assert.equal(await service.exchange({
    flowId: expiringFlow.flowId,
    code: expiringCode.code,
    verifier: expiringFlow.verifier,
  }), null)
})

test('mobile return URL is fixed to wemux://auth/callback and never accepts redirect targets', () => {
  const state = 'a'.repeat(43)
  const code = 'b'.repeat(43)
  const url = new URL(buildMobileAuthReturnUrl({ state, code }))
  assert.equal(url.protocol, 'wemux:')
  assert.equal(url.host, 'auth')
  assert.equal(url.pathname, '/callback')
  assert.equal(url.searchParams.get('state'), state)
  assert.equal(url.searchParams.get('code'), code)
  assert.equal(url.searchParams.has('redirect'), false)
  assert.throws(() => buildMobileAuthReturnUrl({ state: 'short' }))
  assert.throws(() => buildMobileAuthReturnUrl({ state, code: 'short' }))
  const sanitized = new URL(buildMobileAuthReturnUrl({ state, error: '<script>' }))
  assert.equal(sanitized.searchParams.get('error'), 'auth_failed')
  assert.equal(sanitized.searchParams.has('code'), false)
})

test('rejects invalid flow identifiers and mismatched exchange state', async () => {
  const { store } = createMemoryStore()
  const service = createMobileAuthHandoffService(store)

  assert.equal(await service.readFlow('short'), null)
  assert.equal(await service.consumeFlow('short'), null)
  await assert.rejects(() => service.issueCode({
    flowId: 'short',
    userId: 'user-1',
    verifierHash: 'hash',
  }))

  const flow = await service.startFlow({ turnstileVerified: false })
  const record = await service.consumeFlow(flow.flowId)
  assert.ok(record)
  const issued = await service.issueCode({
    flowId: flow.flowId,
    userId: 'user-1',
    verifierHash: record.verifierHash,
  })
  const otherFlow = await service.startFlow({ turnstileVerified: false })
  assert.equal(await service.exchange({
    flowId: otherFlow.flowId,
    code: issued.code,
    verifier: flow.verifier,
  }), null)
  assert.equal(await service.exchange({
    flowId: flow.flowId,
    code: issued.code,
    verifier: flow.verifier,
  }), null)
})

test('treats exact expiry timestamps as expired', async () => {
  let current = new Date('2026-12-29T00:00:00.000Z')
  const { store } = createMemoryStore()
  const service = createMobileAuthHandoffService(store, () => current)
  const flow = await service.startFlow({ turnstileVerified: true })
  current = new Date(current.getTime() + MOBILE_AUTH_FLOW_TTL_MS)
  assert.equal(await service.readFlow(flow.flowId), null)
  assert.equal(await service.consumeFlow(flow.flowId), null)
})
