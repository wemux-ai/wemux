// [INPUT]: 场景列表
// [OUTPUT]: 场景索引页
// [POS]: 场景索引页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { requireIndexedMarketingPage } from '@shared/site-seo'
import { MarketingContentIndex, MarketingFeaturedContent } from '../components/marketing/marketing-content-page'
import { MarketingPageLayout } from '../components/marketing/marketing-page-layout'
import { listFeaturedMarketingContentDocumentsByCollection, listMarketingContentDocumentsByCollection } from '../lib/marketing-content'
import { buildMarketingCollectionStructuredData } from '../lib/marketing-content-seo'
import { buildMarketingHead } from '../lib/marketing-site'

const seoPage = requireIndexedMarketingPage('/use-cases')
const useCaseDocuments = listMarketingContentDocumentsByCollection('use-cases')
const featuredUseCaseDocuments = listFeaturedMarketingContentDocumentsByCollection('use-cases')

export const Route = createFileRoute('/use-cases/')({
  head: () => buildMarketingHead({
    description: seoPage.description,
    path: '/use-cases',
    structuredData: buildMarketingCollectionStructuredData({
      description: seoPage.description,
      documents: useCaseDocuments,
      path: '/use-cases',
      title: seoPage.title,
    }),
    title: seoPage.title,
  }),
  component: UseCasesIndexRoute,
})

function UseCasesIndexRoute() {
  return (
    <MarketingPageLayout
      description={seoPage.description}
      eyebrow="Library"
      title="Wemux use cases"
    >
      <MarketingFeaturedContent documents={featuredUseCaseDocuments} title="Featured use cases" />
      <MarketingContentIndex collectionLabel="Use cases" documents={useCaseDocuments} />
    </MarketingPageLayout>
  )
}
