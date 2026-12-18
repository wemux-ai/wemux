import assert from 'node:assert/strict'
import test from 'node:test'

import { getMarketingContentEntryByPath } from './marketing-content'
import { buildMarketingRssXml } from './marketing-feed'
import { getMarketingTopicBySlug, listRelatedMarketingTopics } from './marketing-topics'
import {
  buildMarketingCollectionStructuredData,
  buildMarketingContentStructuredData,
  buildMarketingHomeStructuredData,
  buildMarketingOrganizationStructuredData,
  buildMarketingTopicDirectoryStructuredData,
  buildMarketingTopicStructuredData,
  marketingOrganizationSameAs,
} from './marketing-structured-data'
import { getSeoIndexedMarketingPage } from './marketing-site-seo'
import { buildIndexedMarketingSitemapXml, buildMarketingRobotsTxt } from './site-seo'

const newPaths = [
  '/use-cases/ai-native-organization-os',
  '/blog/what-is-an-ai-native-organization-os',
  '/topics/ai-native-organization-os',
]

test('indexed marketing pages expose the required exact titles and descriptions', () => {
  assert.equal(
    getSeoIndexedMarketingPage('/')?.description,
    'wemux is the AI-Native Operating System for your organization—orchestrate AI agents across real machines, repositories, and persistent team workflows.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/topics')?.title,
    'wemux Topics — AI-Native Organization & Multi-Agent Workflows',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/topics')?.description,
    'Explore wemux guides, comparisons, and use cases on AI-native organization workflows, multi-agent orchestration, persistent execution, and real workstations.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/blog')?.description,
    'wemux founder notes and technical articles on AI-native organization workflows, multi-agent orchestration, persistent execution, and real workstations.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/compare')?.title,
    'wemux Comparisons — AI-Native Organization OS vs Coding Tools',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/compare')?.description,
    'Compare wemux against Cursor, Claude Code, Codex, Devin, Copilot, and Replit for persistent multi-agent execution and team delivery.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/use-cases')?.description,
    'See how teams use wemux for AI-native organization workflows, multi-agent orchestration, remote handoff, and persistent execution across real machines.',
  )
})

test('rss feed uses the required description and includes the new blog post', () => {
  const rssXml = buildMarketingRssXml()

  assert.match(
    rssXml,
    /<description>wemux founder notes and technical articles on AI-native organization workflows, multi-agent orchestration, persistent execution, and real workstations\.<\/description>/,
  )
  assert.match(rssXml, /https:\/\/wemux\.ai\/blog\/what-is-an-ai-native-organization-os/)
})

test('sitemap includes the new pages with 2026-12-18 lastmod dates', () => {
  const sitemapXml = buildIndexedMarketingSitemapXml()

  for (const path of newPaths) {
    const page = getSeoIndexedMarketingPage(path)
    assert.ok(page, `missing indexed page ${path}`)
    assert.equal(page.lastModified, '2026-12-18')
    assert.match(sitemapXml, new RegExp(`<loc>https://wemux\\.ai${path}</loc>\\n    <lastmod>2026-12-18</lastmod>`))
  }
})

test('homepage organization JSON-LD uses the public repo sameAs and site logo/url', () => {
  const organization = buildMarketingOrganizationStructuredData()
  const home = buildMarketingHomeStructuredData('homepage description')

  assert.deepEqual(organization.sameAs, ['https://github.com/wemux-ai/wemux'])
  assert.deepEqual(marketingOrganizationSameAs, ['https://github.com/wemux-ai/wemux'])
  assert.equal(organization.url, 'https://wemux.ai/')
  assert.equal(organization.logo, 'https://wemux.ai/logo.png')
  assert.doesNotMatch(JSON.stringify(home), /DrKyro|https:\/\/github\.com\/DrKyro/i)
  assert.equal(home['@graph'][0]['@type'], 'Organization')
})

test('collection, topic, and content JSON-LD include CollectionPage/BreadcrumbList types', () => {
  const topic = getMarketingTopicBySlug('ai-native-organization-os')
  if (!topic) {
    throw new Error('missing ai-native-organization-os topic')
  }
  const blogEntry = getMarketingContentEntryByPath('/blog/what-is-an-ai-native-organization-os')
  const useCaseEntry = getMarketingContentEntryByPath('/use-cases/ai-native-organization-os')
  if (!blogEntry || !useCaseEntry) {
    throw new Error('missing new marketing content entries')
  }

  const collection = buildMarketingCollectionStructuredData({
    description: 'desc',
    documents: [blogEntry],
    path: '/blog',
    title: 'Blog',
  })
  const blogPosting = buildMarketingContentStructuredData(blogEntry)
  const article = buildMarketingContentStructuredData(useCaseEntry)
  const topicPage = buildMarketingTopicStructuredData({ ...topic, documents: [blogEntry] })
  const topicDirectory = buildMarketingTopicDirectoryStructuredData([{ ...topic, documents: [blogEntry] }])

  for (const graph of [collection, topicPage, topicDirectory]) {
    const types = graph['@graph'].map((node) => node['@type'])
    assert.ok(types.includes('CollectionPage'))
    assert.ok(types.includes('BreadcrumbList'))
  }

  assert.ok(blogPosting['@graph'].map((node) => node['@type']).includes('BlogPosting'))
  assert.ok(blogPosting['@graph'].map((node) => node['@type']).includes('BreadcrumbList'))
  assert.ok(article['@graph'].map((node) => node['@type']).includes('Article'))
  assert.ok(article['@graph'].map((node) => node['@type']).includes('BreadcrumbList'))
})

test('new topic links back to multi-agent orchestration', () => {
  const related = listRelatedMarketingTopics('ai-native-organization-os')
  assert.deepEqual(related.map((topic) => topic.slug), ['multi-agent-orchestration'])
  assert.equal(
    listRelatedMarketingTopics('multi-agent-orchestration').some((topic) => topic.slug === 'ai-native-organization-os'),
    true,
  )
})

test('robots.txt keeps Allow: / and the sitemap URL', () => {
  const robots = buildMarketingRobotsTxt()
  assert.match(robots, /^User-agent: \*/m)
  assert.match(robots, /^Allow: \/$/m)
  assert.match(robots, /^Sitemap: https:\/\/wemux\.ai\/sitemap\.xml$/m)
})
