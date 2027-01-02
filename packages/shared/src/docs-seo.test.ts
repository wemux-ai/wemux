// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { docsFileKey } from './docs-content'
import { collectDocsModel } from './docs-fs'
import {
  buildDocsAlternateHeadLinkTags,
  buildDocsAlternateHeadLinks,
  buildIndexableDocsSitemapEntriesXml,
  docsHtmlLangByLocale,
  docsOgLocaleByLocale,
  hasDocsTranslationPair,
  isIndexableDocsSeoPath,
  listDocsTranslationPairs,
  listIndexableDocsSeoPages,
  listIndexableDocsSeoPaths,
  resolveDocsSeoHtmlLang,
  resolveDocsSeoOgLocale,
  resolveDocsSeoPath,
} from './docs-seo'

const repoRoot = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const docsContentDir = path.join(repoRoot, 'apps/web/src/content/docs')

const walkFiles = (dir: string): string[] => {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkFiles(fullPath))
      continue
    }
    if (entry.isFile()) {
      files.push(fullPath)
    }
  }
  return files
}

test('resolveDocsSeoPath only accepts canonical locale docs paths', () => {
  assert.equal(resolveDocsSeoPath('/docs'), null)
  assert.equal(resolveDocsSeoPath('/docs/'), null)
  assert.equal(resolveDocsSeoPath('/docs/getting-started/installation'), null)
  assert.equal(resolveDocsSeoPath('/docs/zh/'), null)
  assert.equal(resolveDocsSeoPath('/docs/en/docs/guides'), null)
  assert.equal(resolveDocsSeoPath('/docs/en/docs/guides/cli-reference/extra'), null)
  assert.equal(resolveDocsSeoPath('/computers'), null)
  assert.equal(resolveDocsSeoPath('/docs/zhfoo'), null)

  assert.deepEqual(resolveDocsSeoPath('/docs/zh'), {
    alternateLocale: 'en',
    alternatePath: '/docs/en',
    isLanding: true,
    locale: 'zh',
    localePath: '/docs/zh',
    pageKey: 'landing',
    section: '',
    slug: '',
  })
  assert.deepEqual(resolveDocsSeoPath('/docs/en/docs'), {
    alternateLocale: 'zh',
    alternatePath: '/docs/zh/docs',
    isLanding: false,
    locale: 'en',
    localePath: '/docs/en/docs',
    pageKey: '/index',
    section: '',
    slug: 'index',
  })
  assert.deepEqual(resolveDocsSeoPath('/docs/zh/docs/guides/cli-reference'), {
    alternateLocale: 'en',
    alternatePath: '/docs/en/docs/guides/cli-reference',
    isLanding: false,
    locale: 'zh',
    localePath: '/docs/zh/docs/guides/cli-reference',
    pageKey: 'guides/cli-reference',
    section: 'guides',
    slug: 'cli-reference',
  })
})

test('docs og:locale is zh_CN for zh docs paths and en_US elsewhere', () => {
  assert.deepEqual(docsOgLocaleByLocale, { en: 'en_US', zh: 'zh_CN' })
  assert.equal(resolveDocsSeoOgLocale('/docs/zh'), 'zh_CN')
  assert.equal(resolveDocsSeoOgLocale('/docs/zh/docs/guides/cli-reference'), 'zh_CN')
  assert.equal(resolveDocsSeoOgLocale('/docs/en'), 'en_US')
  assert.equal(resolveDocsSeoOgLocale('/docs/en/docs/guides/cli-reference'), 'en_US')
  assert.equal(resolveDocsSeoOgLocale('/docs'), 'en_US')
  assert.equal(resolveDocsSeoOgLocale('/docs/zhfoo'), 'en_US')
  assert.equal(resolveDocsSeoOgLocale('/computers'), 'en_US')
})

test('real docs content files yield hreflang only for actual en/zh translation pairs', async () => {
  const models = {
    en: await collectDocsModel(docsContentDir, 'en'),
    zh: await collectDocsModel(docsContentDir, 'zh'),
  }

  const enKeys = new Set<string>()
  const zhKeys = new Set<string>()
  for (const file of walkFiles(docsContentDir)) {
    if (!file.endsWith('.mdx')) {
      continue
    }
    const relative = path.relative(docsContentDir, file).split(path.sep).join('/')
    const key = docsFileKey(relative)
    if (!key) {
      continue
    }
    const pageKey = `${key.section}/${key.slug}`
    if (key.locale === 'en') {
      enKeys.add(pageKey)
    } else {
      zhKeys.add(pageKey)
    }
  }

  const sourcePairKeys = new Set([...enKeys].filter((key) => zhKeys.has(key)))
  assert.ok(sourcePairKeys.size > 0, 'expected at least one translated docs page')

  const pairs = listDocsTranslationPairs(models)
  assert.deepEqual(pairs[0], { en: '/docs/en', pageKey: 'landing', zh: '/docs/zh' })
  assert.deepEqual(
    new Set(pairs.slice(1).map((pair) => pair.pageKey)),
    sourcePairKeys,
  )

  for (const key of sourcePairKeys) {
    const [section, slug] = key.split('/')
    const enPath = section ? `/docs/en/docs/${section}/${slug}` : '/docs/en/docs'
    const zhPath = section ? `/docs/zh/docs/${section}/${slug}` : '/docs/zh/docs'
    assert.equal(hasDocsTranslationPair(enPath, models), true, `missing en pair ${enPath}`)
    assert.equal(hasDocsTranslationPair(zhPath, models), true, `missing zh pair ${zhPath}`)
    assert.deepEqual(buildDocsAlternateHeadLinks(enPath, models), [
      { href: enPath, hrefLang: 'en', rel: 'alternate' },
      { href: zhPath, hrefLang: 'zh', rel: 'alternate' },
      { href: enPath, hrefLang: 'x-default', rel: 'alternate' },
    ])
    assert.deepEqual(buildDocsAlternateHeadLinks(zhPath, models), [
      { href: enPath, hrefLang: 'en', rel: 'alternate' },
      { href: zhPath, hrefLang: 'zh', rel: 'alternate' },
      { href: enPath, hrefLang: 'x-default', rel: 'alternate' },
    ])
  }

  assert.deepEqual(buildDocsAlternateHeadLinks('/docs/en', models), [
    { href: '/docs/en', hrefLang: 'en', rel: 'alternate' },
    { href: '/docs/zh', hrefLang: 'zh', rel: 'alternate' },
    { href: '/docs/en', hrefLang: 'x-default', rel: 'alternate' },
  ])
  assert.equal(
    buildDocsAlternateHeadLinkTags('/docs/zh', models),
    '<link rel="alternate" hreflang="en" href="/docs/en" />\n<link rel="alternate" hreflang="zh" href="/docs/zh" />\n<link rel="alternate" hreflang="x-default" href="/docs/en" />',
  )
})

test('all 20 real en/zh docs pairs resolve html lang and x-default alternates', async () => {
  const models = {
    en: await collectDocsModel(docsContentDir, 'en'),
    zh: await collectDocsModel(docsContentDir, 'zh'),
  }
  const pairs = listDocsTranslationPairs(models)
  assert.equal(pairs.length, 20)
  assert.deepEqual(docsHtmlLangByLocale, { en: 'en', zh: 'zh-CN' })

  for (const pair of pairs) {
    assert.equal(resolveDocsSeoHtmlLang(pair.en), 'en', `expected en html lang for ${pair.en}`)
    assert.equal(resolveDocsSeoHtmlLang(pair.zh), 'zh-CN', `expected zh-CN html lang for ${pair.zh}`)
    assert.equal(resolveDocsSeoHtmlLang(`${pair.zh}?from=nav#intro`), 'zh-CN', `query/hash must not affect html lang for ${pair.zh}`)
    assert.deepEqual(buildDocsAlternateHeadLinks(pair.zh, models), [
      { href: pair.en, hrefLang: 'en', rel: 'alternate' },
      { href: pair.zh, hrefLang: 'zh', rel: 'alternate' },
      { href: pair.en, hrefLang: 'x-default', rel: 'alternate' },
    ])
  }

  for (const pathname of ['/', '/docs', '/docs/en', '/docs/zhfoo', '/build', '/use-cases/local-node', '/blog/connect-local-node-verify-first-bot-task']) {
    assert.equal(resolveDocsSeoHtmlLang(pathname), 'en', `expected en html lang for ${pathname}`)
  }
})

test('missing translations do not emit hreflang and legacy redirect paths stay out of index/sitemap', () => {
  const untranslatedModels = {
    en: {
      pages: [
        { section: 'guides', slug: 'only-en' },
        { section: '', slug: 'index' },
      ],
    },
    zh: {
      pages: [
        { section: '', slug: 'index' },
      ],
    },
  }

  assert.equal(hasDocsTranslationPair('/docs/en/docs/guides/only-en', untranslatedModels), false)
  assert.equal(hasDocsTranslationPair('/docs/zh/docs/guides/only-en', untranslatedModels), false)
  assert.equal(hasDocsTranslationPair('/docs/en/docs', untranslatedModels), true)
  assert.deepEqual(buildDocsAlternateHeadLinks('/docs/en/docs/guides/only-en', untranslatedModels), [])
  assert.equal(isIndexableDocsSeoPath('/docs/en/docs/guides/only-en', untranslatedModels), true)
  assert.equal(isIndexableDocsSeoPath('/docs/zh/docs/guides/only-en', untranslatedModels), false)

  const paths = listIndexableDocsSeoPaths(untranslatedModels)
  for (const expected of ['/docs/en', '/docs/zh', '/docs/en/docs', '/docs/zh/docs', '/docs/en/docs/guides/only-en']) {
    assert.ok(paths.includes(expected), `missing indexable path ${expected}`)
  }
  for (const forbidden of ['/docs', '/docs/', '/docs/guides/only-en', '/docs/guides/only-en/', '/login', '/computers', '/computers/']) {
    assert.equal(paths.includes(forbidden), false, `unexpected indexable path ${forbidden}`)
  }
  assert.equal(isIndexableDocsSeoPath('/docs'), false)
  assert.equal(isIndexableDocsSeoPath('/docs/'), false)
  assert.equal(isIndexableDocsSeoPath('/docs/guides/only-en'), false)
  assert.equal(isIndexableDocsSeoPath('/login'), false)
  assert.equal(isIndexableDocsSeoPath('/computers'), false)
  assert.equal(isIndexableDocsSeoPath('/computers/machine-1'), false)

  const xml = buildIndexableDocsSitemapEntriesXml(untranslatedModels)
  assert.match(xml, /<loc>https:\/\/wemux\.ai\/docs\/en\/docs<\/loc>/)
  assert.match(xml, /<loc>https:\/\/wemux\.ai\/docs\/zh<\/loc>/)
  for (const forbidden of ['/docs', '/docs/', '/docs/guides/only-en', '/login', '/computers']) {
    assert.equal(xml.includes(`<loc>https://wemux.ai${forbidden}</loc>`), false, `unexpected sitemap loc ${forbidden}`)
  }
})

test('real docs models expose only canonical indexable docs pages for sitemap consumers', async () => {
  const models = {
    en: await collectDocsModel(docsContentDir, 'en'),
    zh: await collectDocsModel(docsContentDir, 'zh'),
  }
  const pages = listIndexableDocsSeoPages(models)
  const paths = pages.map((page) => page.path)

  assert.ok(paths.includes('/docs/en'))
  assert.ok(paths.includes('/docs/zh'))
  assert.ok(paths.includes('/docs/en/docs'))
  assert.ok(paths.includes('/docs/zh/docs'))

  const enPaths = models.en.pages.map((page) =>
    page.section ? `/docs/en/docs/${page.section}/${page.slug}` : '/docs/en/docs')
  const zhPaths = models.zh.pages.map((page) =>
    page.section ? `/docs/zh/docs/${page.section}/${page.slug}` : '/docs/zh/docs')
  for (const expected of [...enPaths, ...zhPaths]) {
    assert.ok(paths.includes(expected), `missing indexable docs page ${expected}`)
  }

  for (const forbidden of ['/docs', '/docs/', '/docs/getting-started/installation', '/login', '/computers', '/computers/']) {
    assert.equal(paths.includes(forbidden), false, `unexpected docs sitemap path ${forbidden}`)
  }
  assert.ok(pages.every((page) => page.locale === 'en' || page.locale === 'zh'))

  const xml = buildIndexableDocsSitemapEntriesXml(models)
  assert.match(xml, /<loc>https:\/\/wemux\.ai\/docs\/en\/docs<\/loc>/)
  assert.match(xml, /<loc>https:\/\/wemux\.ai\/docs\/zh\/docs<\/loc>/)
  assert.doesNotMatch(xml, /<loc>https:\/\/wemux\.ai\/docs<\/loc>/)
  assert.doesNotMatch(xml, /<loc>https:\/\/wemux\.ai\/docs\/<\/loc>/)
  assert.doesNotMatch(xml, /<loc>https:\/\/wemux\.ai\/docs\/getting-started\//)
  assert.doesNotMatch(xml, /<loc>https:\/\/wemux\.ai\/(?:login|computers)/)
})
