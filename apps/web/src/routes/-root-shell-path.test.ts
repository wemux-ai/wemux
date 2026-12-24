import assert from 'node:assert/strict'
import test from 'node:test'
import { isIndexedMarketingPath } from '@shared/site-seo'
import { resolveRootShellPathname } from './-root-shell-path'

test('resolveRootShellPathname follows the rendered match tree when location advances first', () => {
  assert.equal(
    resolveRootShellPathname(
      [{ pathname: '/' }, { pathname: '/chat' }],
      '/login',
    ),
    '/chat',
  )
})

test('resolveRootShellPathname uses the deepest matched route', () => {
  assert.equal(
    resolveRootShellPathname(
      [{ pathname: '/' }, { pathname: '/computers' }, { pathname: '/computers/machine-1' }],
      '/computers/machine-1',
    ),
    '/computers/machine-1',
  )
})

test('resolveRootShellPathname falls back to location when matches have not loaded yet', () => {
  assert.equal(resolveRootShellPathname([], '/login'), '/login')
  assert.equal(resolveRootShellPathname([{ pathname: '' }], '/chat'), '/chat')
  assert.equal(resolveRootShellPathname(undefined, ''), '/')
})

test('resolveRootShellPathname strips trailing slashes from index routes so public marketing pages stay public', () => {
  for (const pathname of ['/blog/', '/compare/', '/use-cases/', '/topics/', '/docs/']) {
    const resolved = resolveRootShellPathname([{ pathname: '/' }, { pathname }], pathname)
    assert.equal(resolved, pathname.slice(0, -1))
  }

  assert.equal(resolveRootShellPathname([{ pathname: '/' }], '/'), '/')
  assert.equal(resolveRootShellPathname([{ pathname: '///' }], '/'), '/')
  assert.equal(resolveRootShellPathname([], '/blog/'), '/blog')
})

test('resolved marketing collection index routes pass isIndexedMarketingPath', () => {
  for (const pathname of ['/blog/', '/compare/', '/use-cases/', '/topics/']) {
    const resolved = resolveRootShellPathname([{ pathname: '/' }, { pathname }], pathname)
    assert.equal(isIndexedMarketingPath(resolved), true, `${pathname} should resolve to an indexed marketing path`)
  }
})
