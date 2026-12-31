import assert from 'node:assert/strict'
import test from 'node:test'

import { markRouterForSsrHydration } from './ssr-hydration'

test('SSR hydration marks the router so Matches skips the client-only Suspense wrap', () => {
  const router: { ssr?: { manifest: unknown } } = {}
  markRouterForSsrHydration(router)
  assert.deepEqual(router.ssr, { manifest: undefined })
})

test('SSR hydration preserves an existing router manifest', () => {
  const manifest = { routes: {} }
  const router = { ssr: { manifest } }
  markRouterForSsrHydration(router)
  assert.equal(router.ssr?.manifest, manifest)
})
