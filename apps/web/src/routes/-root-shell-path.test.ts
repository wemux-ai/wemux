import assert from 'node:assert/strict'
import test from 'node:test'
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
