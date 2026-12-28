import { resolveDocsSeoOgLocale, type DocsAlternateHeadLink } from '@shared/docs-seo'
import { buildMarketingDiscoveryHeadLinks } from '@shared/marketing-head-links'
import { buildPageUrl, isMarketingSeoIndexableHost, siteLogoUrl, siteOgImageUrl, siteOrigin } from '@shared/site-seo'
import { withDevDocumentTitlePrefix } from './document-title'

const HOME_PATH = '/'

const isIndexableRuntimeHost = () => {
  if (typeof window === 'undefined' || !window.location?.host) {
    return true
  }

  return isMarketingSeoIndexableHost(window.location.host)
}

type MarketingHeadOptions = {
  alternateLinks?: DocsAlternateHeadLink[]
  description: string
  imageAlt?: string
  imageUrl?: string
  path?: string
  structuredData?: Record<string, unknown>
  title: string
}

export function resolveMarketingOgLocale(path: string) {
  return resolveDocsSeoOgLocale(path)
}

export const marketingSite = {
  homePath: HOME_PATH,
  homeUrl: buildPageUrl(HOME_PATH),
  logoUrl: siteLogoUrl,
  ogImageUrl: siteOgImageUrl,
  origin: siteOrigin,
}

export { buildPageUrl }

export function buildMarketingHead({
  alternateLinks = [],
  description,
  imageAlt,
  imageUrl,
  path = HOME_PATH,
  structuredData,
  title,
}: MarketingHeadOptions) {
  const pageUrl = buildPageUrl(path)
  const resolvedTitle = withDevDocumentTitlePrefix(title)
  const resolvedImageUrl = imageUrl || marketingSite.ogImageUrl
  const resolvedImageAlt = imageAlt || resolvedTitle
  const indexable = isIndexableRuntimeHost()
  const robots = indexable ? 'index, follow, max-image-preview:large' : 'noindex, nofollow'
  const ogLocale = resolveMarketingOgLocale(path)
  const meta: Array<Record<string, unknown>> = [
    { title: resolvedTitle },
    { name: 'description', content: description },
    { name: 'robots', content: robots },
    { name: 'googlebot', content: robots },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: 'Wemux' },
    { property: 'og:title', content: resolvedTitle },
    { property: 'og:description', content: description },
    { property: 'og:url', content: pageUrl },
    { property: 'og:image', content: resolvedImageUrl },
    { property: 'og:image:alt', content: resolvedImageAlt },
    { property: 'og:image:width', content: '1200' },
    { property: 'og:image:height', content: '630' },
    { property: 'og:locale', content: ogLocale },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: resolvedTitle },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: resolvedImageUrl },
    { name: 'twitter:image:alt', content: resolvedImageAlt },
    { name: 'author', content: 'Wemux' },
  ]

  if (structuredData) {
    meta.push({ 'script:ld+json': structuredData })
  }

  const links: Array<Record<string, unknown>> = []
  if (indexable) {
    links.push({ rel: 'canonical', href: pageUrl })
    for (const alternate of alternateLinks) {
      links.push({
        href: alternate.href,
        hrefLang: alternate.hrefLang,
        rel: alternate.rel,
      })
    }
  }
  links.push(...buildMarketingDiscoveryHeadLinks(path))

  return {
    links,
    meta,
  }
}

export function buildNoIndexHead({ description, title }: { description: string; title: string }) {
  const resolvedTitle = withDevDocumentTitlePrefix(title)

  return {
    meta: [
      { title: resolvedTitle },
      { name: 'description', content: description },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'googlebot', content: 'noindex, nofollow' },
    ],
  }
}
