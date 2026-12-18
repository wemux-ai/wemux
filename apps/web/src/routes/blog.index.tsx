// [INPUT]: blog 列表
// [OUTPUT]: 博客列表页
// [POS]: 博客索引页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { requireIndexedMarketingPage } from '@shared/site-seo'
import { MarketingContentIndex, MarketingFeaturedContent } from '../components/marketing/marketing-content-page'
import { MarketingPageLayout } from '../components/marketing/marketing-page-layout'
import { listFeaturedMarketingContentDocumentsByCollection, listMarketingContentDocumentsByCollection } from '../lib/marketing-content'
import { buildMarketingCollectionStructuredData } from '../lib/marketing-content-seo'
import { buildMarketingHead } from '../lib/marketing-site'

const seoPage = requireIndexedMarketingPage('/blog')
const blogDocuments = listMarketingContentDocumentsByCollection('blog')
const featuredBlogDocuments = listFeaturedMarketingContentDocumentsByCollection('blog')

export const Route = createFileRoute('/blog/')({
  head: () => buildMarketingHead({
    description: seoPage.description,
    path: '/blog',
    structuredData: buildMarketingCollectionStructuredData({
      description: seoPage.description,
      documents: blogDocuments,
      path: '/blog',
      title: seoPage.title,
    }),
    title: seoPage.title,
  }),
  component: BlogIndexRoute,
})

function BlogIndexRoute() {
  return (
    <MarketingPageLayout
      description={seoPage.description}
      eyebrow="Library"
      title="Wemux blog"
    >
      <MarketingFeaturedContent documents={featuredBlogDocuments} title="Featured blog posts" />
      <MarketingContentIndex collectionLabel="Blog" documents={blogDocuments} />
    </MarketingPageLayout>
  )
}
