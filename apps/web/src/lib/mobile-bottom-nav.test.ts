import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  isMobileBottomNavPathActive,
  MOBILE_BOTTOM_NAV_ITEMS,
} from './mobile-bottom-nav'

const readLocale = (locale: 'en' | 'zh') => JSON.parse(
  readFileSync(new URL(`./i18n/locales/${locale}.json`, import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>

const readKey = (locale: Record<string, unknown>, key: string) => key
  .split('.')
  .reduce<unknown>((current, part) => (
    current && typeof current === 'object'
      ? (current as Record<string, unknown>)[part]
      : undefined
  ), locale)

test('mobile bottom nav includes node management and drive approvals entries without legacy computers path', () => {
  const links = MOBILE_BOTTOM_NAV_ITEMS.filter((item) => item.type === 'link')

  assert.equal(links.some((item) => item.id === 'execution' && item.path === '/execution'), true)
  assert.equal(links.some((item) => item.path === '/computers'), false)
  assert.deepEqual(
    links.find((item) => item.id === 'approvals'),
    {
      type: 'link',
      id: 'approvals',
      labelKey: 'nav.approvals',
      path: '/drive',
      search: { approvals: 1 },
    },
  )
  assert.equal(links.some((item) => item.id === 'chat' && item.path === '/chat'), true)
})

test('mobile bottom nav labels resolve in both locales and en/zh keys stay aligned', () => {
  const en = readLocale('en')
  const zh = readLocale('zh')

  for (const item of MOBILE_BOTTOM_NAV_ITEMS) {
    const enLabel = readKey(en, item.labelKey)
    const zhLabel = readKey(zh, item.labelKey)
    assert.equal(typeof enLabel, 'string', `en missing ${item.labelKey}`)
    assert.equal(typeof zhLabel, 'string', `zh missing ${item.labelKey}`)
    assert.notEqual(enLabel, '')
    assert.notEqual(zhLabel, '')
  }

  assert.equal(readKey(en, 'nav.approvals'), 'Approvals')
  assert.equal(readKey(zh, 'nav.approvals'), '审批')
})

test('mobile bottom nav active path matches execution and drive approvals routes', () => {
  assert.equal(isMobileBottomNavPathActive('/execution', '/execution'), true)
  assert.equal(isMobileBottomNavPathActive('/drive', '/drive'), true)
  assert.equal(isMobileBottomNavPathActive('/drive', '/execution'), false)
  assert.equal(isMobileBottomNavPathActive('/dashboard', '/dashboard'), true)
  assert.equal(isMobileBottomNavPathActive('/dashboard/extra', '/dashboard'), false)
  assert.equal(isMobileBottomNavPathActive('/drive/preview', '/drive'), true)
})
