// [INPUT]: 主题列表
// [OUTPUT]: 主题索引页
// [POS]: 主题索引页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { requireIndexedMarketingPage } from '@shared/site-seo'
import { MarketingTopicIndex } from '../components/marketing/marketing-content-page'
import { MarketingPageLayout } from '../components/marketing/marketing-page-layout'
import { listMarketingTopicsWithDocuments } from '../lib/marketing-content'
import { buildMarketingTopicDirectoryStructuredData } from '../lib/marketing-content-seo'
import { buildMarketingHead } from '../lib/marketing-site'

const seoPage = requireIndexedMarketingPage('/topics')
const topics = listMarketingTopicsWithDocuments()

export const Route = createFileRoute('/topics/')({
  head: () => buildMarketingHead({
    description: seoPage.description,
    path: '/topics',
    structuredData: buildMarketingTopicDirectoryStructuredData(topics),
    title: seoPage.title,
  }),
  component: TopicsIndexRoute,
})

function TopicsIndexRoute() {
  return (
    <MarketingPageLayout
      description={seoPage.description}
      eyebrow="Library"
      title="Topics"
    >
      <MarketingTopicIndex topics={topics} />
    </MarketingPageLayout>
  )
}
