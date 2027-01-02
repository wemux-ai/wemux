import assert from 'node:assert/strict'
import test from 'node:test'

import { buildMarketingHead, resolveMarketingOgLocale } from './marketing-site'

test('marketing head og:locale is zh_CN for zh docs paths and en_US elsewhere', () => {
  assert.equal(resolveMarketingOgLocale('/docs/zh'), 'zh_CN')
  assert.equal(resolveMarketingOgLocale('/docs/zh/docs/guides/cli-reference'), 'zh_CN')
  assert.equal(resolveMarketingOgLocale('/docs/en'), 'en_US')
  assert.equal(resolveMarketingOgLocale('/docs/en/docs'), 'en_US')
  assert.equal(resolveMarketingOgLocale('/docs'), 'en_US')
  assert.equal(resolveMarketingOgLocale('/docs/zhfoo'), 'en_US')
  assert.equal(resolveMarketingOgLocale('/download'), 'en_US')

  const zhHead = buildMarketingHead({ description: 'docs', path: '/docs/zh', title: 'Wemux 文档' })
  const zhLocaleMeta = (zhHead.meta as Array<Record<string, unknown>>).find((entry) => entry.property === 'og:locale')
  assert.equal(zhLocaleMeta?.content, 'zh_CN')

  const enHead = buildMarketingHead({ description: 'docs', path: '/docs/en/docs', title: 'Wemux Docs' })
  const enLocaleMeta = (enHead.meta as Array<Record<string, unknown>>).find((entry) => entry.property === 'og:locale')
  assert.equal(enLocaleMeta?.content, 'en_US')
})

test('marketing head emits canonical, hreflang alternates, and discovery links for docs pages', () => {
  const head = buildMarketingHead({
    alternateLinks: [
      { href: '/docs/en/docs/guides/cli-reference', hrefLang: 'en', rel: 'alternate' },
      { href: '/docs/zh/docs/guides/cli-reference', hrefLang: 'zh', rel: 'alternate' },
      { href: '/docs/en/docs/guides/cli-reference', hrefLang: 'x-default', rel: 'alternate' },
    ],
    description: 'CLI',
    path: '/docs/zh/docs/guides/cli-reference',
    title: 'CLI Reference',
  })

  assert.ok(head.links.some((link) => link.rel === 'canonical' && link.href === 'https://wemux.ai/docs/zh/docs/guides/cli-reference'))
  assert.ok(head.links.some((link) => link.rel === 'alternate' && link.hrefLang === 'en' && link.href === '/docs/en/docs/guides/cli-reference'))
  assert.ok(head.links.some((link) => link.rel === 'alternate' && link.hrefLang === 'zh' && link.href === '/docs/zh/docs/guides/cli-reference'))
  assert.ok(head.links.some((link) => link.rel === 'alternate' && link.hrefLang === 'x-default' && link.href === '/docs/en/docs/guides/cli-reference'))
  assert.ok(head.links.some((link) => link.rel === 'describedby' && link.href === '/llms.txt'))
})
