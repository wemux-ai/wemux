import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveLegacyPathRedirect } from './legacy-path-redirects'

const cases: Array<[string, string | null]> = [
  ['http://localhost/admin/users', null],
  ['https://wemux.ai/docs', null],
  ['https://wemux.ai/docs/', null],
  ['https://wemux.ai/computers', null],
  ['https://wemux.ai/computers/', null],
  ['https://wemux.ai/computers/machine-1', null],
  ['https://wemux.ai/docs/worker-install/', '/docs/worker-install'],
  ['https://wemux.ai/settings/?tab=1', '/settings?tab=1'],
]

test('legacy path redirects leave page-fallback canonical redirects to page-fallback for single-hop 301s', () => {
  for (const [input, expected] of cases) {
    assert.equal(resolveLegacyPathRedirect(input), expected)
  }
})
