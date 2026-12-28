import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { changeLanguage } from '../../lib/i18n'
import {
  persistServerSelectorUrl,
  ServerSelector,
  validateServerSelectorUrl,
} from './server-selector'

const readLocale = (locale: 'en' | 'zh') => JSON.parse(
  readFileSync(new URL(`../../lib/i18n/locales/${locale}.json`, import.meta.url), 'utf8'),
) as Record<string, unknown>

const readKey = (locale: Record<string, unknown>, key: string) => key
  .split('.')
  .reduce<unknown>((current, part) => (
    current && typeof current === 'object'
      ? (current as Record<string, unknown>)[part]
      : undefined
  ), locale)

test('server selector copy is shell-neutral and en/zh keys stay aligned', () => {
  const en = readLocale('en')
  const zh = readLocale('zh')
  const enSelector = readKey(en, 'login.serverSelector') as Record<string, string>
  const zhSelector = readKey(zh, 'login.serverSelector') as Record<string, string>

  assert.deepEqual(Object.keys(enSelector).sort(), Object.keys(zhSelector).sort())
  for (const [key, value] of Object.entries(enSelector)) {
    assert.equal(typeof value, 'string')
    assert.notEqual(value.trim(), '', `empty en login.serverSelector.${key}`)
    assert.equal(typeof zhSelector[key], 'string')
    assert.notEqual(zhSelector[key].trim(), '', `empty zh login.serverSelector.${key}`)
    assert.equal(/desktop client|桌面客户端/i.test(value), false, `desktop wording in en ${key}`)
    assert.equal(/desktop client|桌面客户端/i.test(zhSelector[key]), false, `desktop wording in zh ${key}`)
  }
})

test('server selector renders localized, mobile-friendly copy for both locales', async () => {
  await changeLanguage('zh')
  const zhHtml = renderToStaticMarkup(<ServerSelector />)
  assert.match(zhHtml, /服务器地址/)
  assert.match(zhHtml, /保存并重连/)
  assert.match(zhHtml, /切换服务器会退出当前登录状态/)
  assert.match(zhHtml, /data-testid="login-server-selector"/)
  assert.match(zhHtml, /id="login-server-url"/)
  assert.doesNotMatch(zhHtml, /桌面客户端/)

  await changeLanguage('en')
  const enHtml = renderToStaticMarkup(<ServerSelector />)
  assert.match(enHtml, /Server address/)
  assert.match(enHtml, /Save &amp; reconnect/)
  assert.match(enHtml, /Switching servers signs you out of the current session/)
  assert.doesNotMatch(enHtml, /desktop client/i)
})

test('server selector validates http(s) URLs and strips trailing slashes', () => {
  assert.deepEqual(validateServerSelectorUrl('https://self.example.com///'), {
    ok: true,
    url: 'https://self.example.com',
  })
  assert.deepEqual(validateServerSelectorUrl('  http://192.168.1.10:15173/ '), {
    ok: true,
    url: 'http://192.168.1.10:15173',
  })
  assert.deepEqual(validateServerSelectorUrl(''), { ok: true, url: '' })
  assert.deepEqual(validateServerSelectorUrl('self.example.com'), { ok: false })
  assert.deepEqual(validateServerSelectorUrl('ftp://self.example.com'), { ok: false })
})

test('persisting a server URL clears old auth session and updates the custom server override', () => {
  const storage = new Map<string, string>([
    ['auth_token', 'token'],
    ['user', '{"id":"u1"}'],
    ['wemux.serverUrl', 'https://old.example.com'],
  ])
  const previousWindow = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    },
  }
  try {
    persistServerSelectorUrl('https://self.example.com')
    assert.equal(storage.has('auth_token'), false)
    assert.equal(storage.has('user'), false)
    assert.equal(storage.get('wemux.serverUrl'), 'https://self.example.com')

    storage.set('auth_token', 'token-2')
    persistServerSelectorUrl('')
    assert.equal(storage.has('auth_token'), false)
    assert.equal(storage.has('user'), false)
    assert.equal(storage.has('wemux.serverUrl'), false)
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      (globalThis as { window?: unknown }).window = previousWindow
    }
  }
})
