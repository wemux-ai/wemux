// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
//
// INPUT: 文档模型（en/zh 页面列表）与公开文档路径
// OUTPUT: 文档 SEO 纯函数：og:locale、html lang、hreflang 翻译对（含 x-default）、可索引页面/站点地图条目
// POS: 文档站 SEO 契约；web 与私有 SSR 共用。纯函数，不依赖 Node fs / 浏览器 API。
// 只有 en/zh 实际同时存在的页面才输出 hreflang；x-default 指向对应 EN 版本；/docs 与旧版 /docs/... 重定向不入索引。

import {
  buildDocsLandingUrl,
  buildDocsPageUrl,
  docsLocales,
  isDocsLocale,
  type DocsLocale,
} from './docs-content'
import { buildPageUrl } from './site-seo-config'

export type DocsSeoPageSource = {
  pages: ReadonlyArray<{
    section: string
    slug: string
  }>
}

export type DocsSeoModelSet = Partial<Record<DocsLocale, DocsSeoPageSource>>

export type DocsSeoResolvedPath = {
  alternateLocale: DocsLocale
  alternatePath: string
  isLanding: boolean
  locale: DocsLocale
  localePath: string
  pageKey: string
  section: string
  slug: string
}

export type DocsAlternateHrefLang = DocsLocale | 'x-default'

export type DocsAlternateHeadLink = {
  href: string
  hrefLang: DocsAlternateHrefLang
  rel: 'alternate'
}

export type DocsTranslationPair = {
  en: string
  pageKey: string
  zh: string
}

export type DocsSeoIndexablePage = {
  kind: 'landing' | 'page'
  locale: DocsLocale
  path: string
}

export const docsOgLocaleByLocale: Record<DocsLocale, string> = {
  en: 'en_US',
  zh: 'zh_CN',
}

export const docsHreflangByLocale: Record<DocsLocale, string> = {
  en: 'en',
  zh: 'zh',
}

export const docsHtmlLangByLocale: Record<DocsLocale, 'en' | 'zh-CN'> = {
  en: 'en',
  zh: 'zh-CN',
}

const docsSeoPathPattern = /^\/docs\/(en|zh)(?:\/(docs)(?:\/([^/]+)\/([^/]+))?)?$/

const stripQueryAndHash = (pathname: string) => pathname.split(/[?#]/, 1)[0] ?? pathname

export function resolveDocsSeoPath(pathname: string): DocsSeoResolvedPath | null {
  const normalizedPath = stripQueryAndHash(pathname)
  const match = normalizedPath.match(docsSeoPathPattern)
  if (!match) {
    return null
  }

  const localeValue = match[1]
  if (!isDocsLocale(localeValue)) {
    return null
  }

  const isLanding = match[2] === undefined
  const locale = localeValue
  const alternateLocale: DocsLocale = locale === 'en' ? 'zh' : 'en'
  const section = isLanding || match[3] === undefined ? '' : match[3]
  const slug = isLanding ? '' : match[4] ?? 'index'
  const pageKey = isLanding ? 'landing' : `${section}/${slug}`
  const localePath = isLanding
    ? buildDocsLandingUrl(locale)
    : buildDocsPageUrl(locale, section, slug)
  const alternatePath = isLanding
    ? buildDocsLandingUrl(alternateLocale)
    : buildDocsPageUrl(alternateLocale, section, slug)

  return {
    alternateLocale,
    alternatePath,
    isLanding,
    locale,
    localePath,
    pageKey,
    section,
    slug,
  }
}

const modelHasPage = (model: DocsSeoPageSource | undefined, resolved: DocsSeoResolvedPath) => {
  if (!model) {
    return false
  }
  if (resolved.isLanding) {
    return true
  }
  return model.pages.some((page) => page.section === resolved.section && page.slug === resolved.slug)
}

const modelHasLocale = (models: DocsSeoModelSet, locale: DocsLocale) => Boolean(models[locale])

export function hasDocsTranslationPair(pathname: string, models: DocsSeoModelSet): boolean {
  const resolved = resolveDocsSeoPath(pathname)
  if (!resolved) {
    return false
  }
  if (!modelHasLocale(models, resolved.locale) || !modelHasLocale(models, resolved.alternateLocale)) {
    return false
  }
  if (!modelHasPage(models[resolved.locale], resolved)) {
    return false
  }
  return modelHasPage(models[resolved.alternateLocale], resolved)
}

export function isIndexableDocsSeoPath(pathname: string, models?: DocsSeoModelSet): boolean {
  const resolved = resolveDocsSeoPath(pathname)
  if (!resolved) {
    return false
  }
  if (!models) {
    return true
  }
  return modelHasLocale(models, resolved.locale) && modelHasPage(models[resolved.locale], resolved)
}

export function buildDocsAlternateHeadLinks(
  pathname: string,
  models: DocsSeoModelSet,
): DocsAlternateHeadLink[] {
  const resolved = resolveDocsSeoPath(pathname)
  if (!resolved || !hasDocsTranslationPair(pathname, models)) {
    return []
  }

  const enPath = resolved.locale === 'en' ? resolved.localePath : resolved.alternatePath
  const zhPath = resolved.locale === 'zh' ? resolved.localePath : resolved.alternatePath

  return [
    { href: enPath, hrefLang: 'en', rel: 'alternate' },
    { href: zhPath, hrefLang: 'zh', rel: 'alternate' },
    { href: enPath, hrefLang: 'x-default', rel: 'alternate' },
  ]
}

export function buildDocsAlternateHeadLinkTags(pathname: string, models: DocsSeoModelSet): string {
  return buildDocsAlternateHeadLinks(pathname, models)
    .map((link) => `<link rel="alternate" hreflang="${link.hrefLang}" href="${link.href}" />`)
    .join('\n')
}

export function listDocsTranslationPairs(models: DocsSeoModelSet): DocsTranslationPair[] {
  const enModel = models.en
  const zhModel = models.zh
  if (!enModel || !zhModel) {
    return []
  }

  const pairs: DocsTranslationPair[] = [
    {
      en: buildDocsLandingUrl('en'),
      pageKey: 'landing',
      zh: buildDocsLandingUrl('zh'),
    },
  ]

  const zhPageKeys = new Set(zhModel.pages.map((page) => `${page.section}\u0000${page.slug}`))
  for (const page of enModel.pages) {
    if (!zhPageKeys.has(`${page.section}\u0000${page.slug}`)) {
      continue
    }
    pairs.push({
      en: buildDocsPageUrl('en', page.section, page.slug),
      pageKey: `${page.section}/${page.slug}`,
      zh: buildDocsPageUrl('zh', page.section, page.slug),
    })
  }

  return pairs
}

export function listIndexableDocsSeoPages(models: DocsSeoModelSet): DocsSeoIndexablePage[] {
  const pages: DocsSeoIndexablePage[] = []
  const seen = new Set<string>()
  const pushPage = (page: DocsSeoIndexablePage) => {
    if (seen.has(page.path)) {
      return
    }
    seen.add(page.path)
    pages.push(page)
  }

  for (const locale of docsLocales) {
    const model = models[locale]
    if (!model) {
      continue
    }
    pushPage({ kind: 'landing', locale, path: buildDocsLandingUrl(locale) })
    for (const page of model.pages) {
      pushPage({
        kind: 'page',
        locale,
        path: buildDocsPageUrl(locale, page.section, page.slug),
      })
    }
  }

  return pages
}

export function listIndexableDocsSeoPaths(models: DocsSeoModelSet): string[] {
  return listIndexableDocsSeoPages(models).map((page) => page.path)
}

export function buildIndexableDocsSitemapEntriesXml(models: DocsSeoModelSet): string {
  return listIndexableDocsSeoPages(models).map((page) => [
    '  <url>',
    `    <loc>${buildPageUrl(page.path)}</loc>`,
    '  </url>',
  ].join('\n')).join('\n')
}

export function resolveDocsSeoOgLocale(pathname: string): string {
  const resolved = resolveDocsSeoPath(pathname)
  return resolved ? docsOgLocaleByLocale[resolved.locale] : docsOgLocaleByLocale.en
}

/** 按请求路径解析文档页的 <html lang>：zh 文档站输出 zh-CN，其余（含 EN 文档与营销页）保持 en。 */
export function resolveDocsSeoHtmlLang(pathname: string): 'en' | 'zh-CN' {
  const resolved = resolveDocsSeoPath(pathname)
  return resolved ? docsHtmlLangByLocale[resolved.locale] : docsHtmlLangByLocale.en
}
