// [INPUT]: 对比列表
// [OUTPUT]: 对比索引页
// [POS]: 对比索引页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { requireIndexedMarketingPage } from '@shared/site-seo'
import { MarketingContentIndex, MarketingFeaturedContent } from '../components/marketing/marketing-content-page'
import { MarketingPageLayout } from '../components/marketing/marketing-page-layout'
import { listFeaturedMarketingContentDocumentsByCollection, listMarketingContentDocumentsByCollection } from '../lib/marketing-content'
import { buildMarketingCollectionStructuredData } from '../lib/marketing-content-seo'
import { buildMarketingHead } from '../lib/marketing-site'

const seoPage = requireIndexedMarketingPage('/compare')
const compareDocuments = listMarketingContentDocumentsByCollection('compare')
const featuredCompareDocuments = listFeaturedMarketingContentDocumentsByCollection('compare')

export const Route = createFileRoute('/compare/')({
  head: () => buildMarketingHead({
    description: seoPage.description,
    path: '/compare',
    structuredData: buildMarketingCollectionStructuredData({
      description: seoPage.description,
      documents: compareDocuments,
      path: '/compare',
      title: seoPage.title,
    }),
    title: seoPage.title,
  }),
  component: CompareIndexRoute,
})

function CompareIndexRoute() {
  return (
    <MarketingPageLayout
      description={seoPage.description}
      eyebrow="Library"
      title="Wemux compare pages"
    >
      <MarketingFeaturedContent documents={featuredCompareDocuments} title="Featured comparisons" />
      <MarketingContentIndex collectionLabel="Compare" documents={compareDocuments} />
    </MarketingPageLayout>
  )
}
