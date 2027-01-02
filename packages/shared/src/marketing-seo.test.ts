import assert from 'node:assert/strict'
import test from 'node:test'

import { getMarketingContentEntryByPath } from './marketing-content'
import { marketingFaqItems } from './marketing-faq'
import { buildMarketingRssXml } from './marketing-feed'
import {
  buildMarketingDiscoveryHeadLinkTags,
  buildMarketingDiscoveryHeadLinks,
  buildMarketingLlmsHeadLinks,
  marketingLlmsDescribeLink,
  marketingLlmsDescribeLinkTag,
} from './marketing-head-links'
import {
  buildMarketingMarkdownAlternateLink,
  getMarketingMarkdownPageByRoutePath,
  listMarketingMarkdownPages,
} from './marketing-markdown'
import { getMarketingTopicBySlug, listRelatedMarketingTopics } from './marketing-topics'
import {
  buildMarketingCollectionStructuredData,
  buildMarketingContentStructuredData,
  buildMarketingFaqStructuredData,
  buildMarketingHomeStructuredData,
  buildMarketingOrganizationStructuredData,
  buildMarketingSoftwareApplicationStructuredData,
  buildMarketingTopicDirectoryStructuredData,
  buildMarketingTopicStructuredData,
  marketingOrganizationSameAs,
} from './marketing-structured-data'
import { getSeoIndexedMarketingPage } from './marketing-site-seo'
import {
  buildIndexedMarketingSitemapXml,
  buildMarketingRobotsTxt,
  buildMarketingRobotsTxtForHost,
  buildNonIndexMarketingRobotsTxt,
  isMarketingRobotsIndexableHost,
  isMarketingSeoIndexableHost,
  listIndexedMarketingPages,
  marketingRobotsAiCrawlers,
  marketingRobotsContentSignal,
  marketingRobotsExplicitPaths,
  normalizeMarketingHost,
  resolveMarketingRequestHost,
} from './site-seo'

const newPaths = [
  '/use-cases/ai-native-organization-os',
  '/blog/what-is-an-ai-native-organization-os',
  '/topics/ai-native-organization-os',
]

const localNodeEntryPaths = [
  '/use-cases/local-node',
  '/use-cases/self-hosted-ai-native-organization-os',
  '/blog/connect-local-node-verify-first-bot-task',
] as const

test('indexed marketing pages expose the required exact titles and descriptions', () => {
  assert.equal(
    getSeoIndexedMarketingPage('/')?.title,
    'wemux — AI-Native Organization OS for AI Agent Teams',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/')?.description,
    'wemux is the AI-native organization OS: plan tasks, orchestrate AI agents on real machines, route workers, and review every result with humans in control.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/download')?.title,
    'Download wemux Desktop App for macOS & Windows',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/download')?.description,
    'Download the wemux desktop client for macOS and Windows: manage AI agent tasks, workers, logs, and review from one console.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/topics')?.title,
    'Topics — AI-Native Organization & Multi-Agent Workflows',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/topics')?.description,
    'Browse wemux guides, comparisons, and use cases on AI-native organization OS, agent orchestration, remote handoff, and persistent AI coding.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/blog')?.description,
    'Guides and founder notes on AI-native organization OS, multi-agent orchestration, persistent AI coding, remote handoff, and real workstations.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/compare')?.title,
    'wemux Comparisons — AI Coding Platform vs Chat & Editors',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/compare')?.description,
    'Compare wemux with Grok Build (formerly Cursor), Claude Code, Codex, Copilot, Devin, Grok Bot, and more for multi-agent delivery, routing, and team review.',
  )
  assert.equal(
    getSeoIndexedMarketingPage('/use-cases')?.description,
    'See how teams use wemux for AI coding delivery, multi-agent orchestration, remote handoff, and persistent execution across real machines.',
  )
})

test('rss feed uses the required description and includes the new blog post', () => {
  const rssXml = buildMarketingRssXml()

  assert.match(
    rssXml,
    /<description>Guides and founder notes on AI-native organization OS, multi-agent orchestration, persistent AI coding, remote handoff, and real workstations\.<\/description>/,
  )
  assert.match(rssXml, /https:\/\/wemux\.ai\/blog\/what-is-an-ai-native-organization-os/)
})

test('sitemap reflects changed marketing page dates and keeps unchanged pages on their prior lastmod', () => {
  const sitemapXml = buildIndexedMarketingSitemapXml()
  const expectedLastModified: Record<string, string> = {
    '/use-cases/ai-native-organization-os': '2027-01-02',
    '/blog/what-is-an-ai-native-organization-os': '2027-01-02',
    '/topics/ai-native-organization-os': '2027-01-02',
  }

  for (const path of newPaths) {
    const page = getSeoIndexedMarketingPage(path)
    assert.ok(page, `missing indexed page ${path}`)
    assert.equal(page.lastModified, expectedLastModified[path])
    assert.match(sitemapXml, new RegExp(`<loc>https://wemux\\.ai${path}</loc>\\n    <lastmod>${expectedLastModified[path]}</lastmod>`))
  }
})

test('sitemap and SEO index include the local node and self-hosted entries with real launch date', () => {
  const sitemapXml = buildIndexedMarketingSitemapXml()

  for (const path of localNodeEntryPaths) {
    const entry = getMarketingContentEntryByPath(path)
    assert.ok(entry, `missing marketing content entry ${path}`)
    assert.equal(entry.status, 'published')
    assert.equal(entry.publishedAt, '2027-01-02')
    assert.equal(entry.updatedAt, '2027-01-02')

    const page = getSeoIndexedMarketingPage(path)
    assert.ok(page, `missing indexed page ${path}`)
    assert.equal(page.lastModified, '2027-01-02')
    assert.equal(page.title, entry.title)
    assert.equal(page.description, entry.description)
    assert.match(sitemapXml, new RegExp(`<loc>https://wemux\\.ai${path}</loc>\\n    <lastmod>2027-01-02</lastmod>`))

    const structuredData = buildMarketingContentStructuredData(entry)
    const article = (structuredData['@graph'] as Array<Record<string, unknown>>).find((node) => node['@type'] !== 'BreadcrumbList')
    assert.ok(article, `missing article node for ${path}`)
    assert.equal(article.datePublished, '2027-01-02')
    assert.equal(article.dateModified, '2027-01-02')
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

test('sitemap excludes redirects, login, and console routes while keeping every marketing URL', () => {
  const sitemapXml = buildIndexedMarketingSitemapXml()
  const listedPaths = [...sitemapXml.matchAll(/<loc>https:\/\/wemux\.ai([^<]*)<\/loc>/g)].map((match) => match[1])
  const expectedPaths = listIndexedMarketingPages().map((page) => page.path)

  assert.equal(listedPaths.length, expectedPaths.length)
  for (const path of expectedPaths) {
    assert.ok(listedPaths.includes(path), `sitemap missing marketing path ${path}`)
  }
  for (const forbidden of ['/docs', '/docs/', '/computers', '/computers/', '/login', '/chat', '/workspace']) {
    assert.equal(listedPaths.includes(forbidden), false, `sitemap must not include ${forbidden}`)
  }
})

test('robots.txt keeps Content-Signal, Allow rules, sitemap, and explicit AI crawler groups', () => {
  const robots = buildMarketingRobotsTxt()

  assert.match(robots, /^User-agent: \*/m)
  assert.ok(robots.includes(marketingRobotsContentSignal))
  assert.match(robots, /^Content-Signal: search=yes, ai-input=yes, ai-train=no, use=reference$/m)
  assert.match(robots, /^Allow: \/$/m)
  assert.match(robots, /^Sitemap: https:\/\/wemux\.ai\/sitemap\.xml$/m)

  for (const path of marketingRobotsExplicitPaths) {
    assert.ok(robots.includes(`Allow: ${path}`), `robots.txt missing Allow: ${path}`)
  }

  const groups = robots.split('\n\n')
  for (const crawler of marketingRobotsAiCrawlers) {
    const group = groups.find((candidate) => candidate.startsWith(`User-agent: ${crawler}\n`))
    assert.ok(group, `robots.txt missing dedicated group for ${crawler}`)
    assert.match(group, /^Allow: \/$/m, `${crawler} group missing Allow: /`)
    for (const path of marketingRobotsExplicitPaths) {
      assert.ok(group.includes(`Allow: ${path}`), `${crawler} group missing Allow: ${path}`)
    }
  }

  for (const crawler of ['OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Claude-SearchBot', 'Googlebot']) {
    assert.ok(marketingRobotsAiCrawlers.includes(crawler as typeof marketingRobotsAiCrawlers[number]))
  }
})

test('robots.txt returns Disallow: / for non-index hosts and production rules for wemux.ai', () => {
  assert.equal(buildNonIndexMarketingRobotsTxt(), 'User-agent: *\nDisallow: /\n')
  assert.equal(isMarketingRobotsIndexableHost('wemux.ai'), true)
  assert.equal(isMarketingRobotsIndexableHost('www.wemux.ai:443'), true)
  assert.equal(isMarketingRobotsIndexableHost('preview.wemux.ai'), false)
  assert.equal(isMarketingRobotsIndexableHost('localhost:3000'), false)
  assert.match(buildMarketingRobotsTxtForHost('wemux.ai'), /OAI-SearchBot/)
  assert.equal(buildMarketingRobotsTxtForHost('preview.wemux.ai'), 'User-agent: *\nDisallow: /\n')
  assert.equal(buildMarketingRobotsTxtForHost('localhost'), 'User-agent: *\nDisallow: /\n')
})

test('SEO indexability and request host resolution only allow the production wemux.ai hosts', () => {
  assert.equal(isMarketingSeoIndexableHost('wemux.ai'), true)
  assert.equal(isMarketingSeoIndexableHost('www.wemux.ai:443'), true)
  assert.equal(isMarketingSeoIndexableHost('WEMUX.AI'), true)
  assert.equal(isMarketingSeoIndexableHost('wemux.xyz'), false)
  assert.equal(isMarketingSeoIndexableHost('pr-1.wemux.xyz'), false)
  assert.equal(isMarketingSeoIndexableHost('vibemux.com'), false)
  assert.equal(isMarketingSeoIndexableHost('wemux.ai.evil.test'), false)
  assert.equal(normalizeMarketingHost('https://pr-1.wemux.xyz:8443/path'), 'pr-1.wemux.xyz')

  assert.equal(
    resolveMarketingRequestHost((name) => (name === 'x-forwarded-host' ? 'pr-1.wemux.xyz, internal' : null), 'http://127.0.0.1/'),
    'pr-1.wemux.xyz',
  )
  assert.equal(
    resolveMarketingRequestHost((name) => (name === 'host' ? 'wemux.ai' : null), 'http://127.0.0.1/'),
    'wemux.ai',
  )
  assert.equal(resolveMarketingRequestHost(() => null, 'https://wemux.xyz/'), 'wemux.xyz')
})

test('FAQPage JSON-LD matches the visible shared FAQ content exactly', () => {
  const faqData = buildMarketingFaqStructuredData()
  const faqNode = faqData['@graph'].find((node) => node['@type'] === 'FAQPage') as {
    mainEntity: Array<{
      acceptedAnswer: { text: string; '@type': string }
      name: string
      '@type': string
    }>
  } | undefined

  assert.ok(faqNode, 'missing FAQPage node')
  assert.equal(faqNode.mainEntity.length, marketingFaqItems.length)
  assert.deepEqual(
    faqNode.mainEntity.map((item) => ({
      answer: item.acceptedAnswer.text,
      question: item.name,
    })),
    marketingFaqItems.map((item) => ({
      answer: item.answer,
      question: item.question,
    })),
  )
  assert.ok(faqData['@graph'].some((node) => node['@type'] === 'BreadcrumbList'))
})

test('home and software application JSON-LD expose Organization and SoftwareApplication', () => {
  const home = buildMarketingHomeStructuredData('homepage description')
  const types = home['@graph'].map((node) => node['@type'])
  assert.ok(types.includes('Organization'))
  assert.ok(types.includes('SoftwareApplication'))

  const software = buildMarketingSoftwareApplicationStructuredData({
    description: 'download description',
    operatingSystem: 'macOS, Windows',
    softwareVersion: '1.2.3',
    url: 'https://wemux.ai/download',
  })
  assert.equal(software['@type'], 'SoftwareApplication')
  assert.equal(software.softwareVersion, '1.2.3')
  assert.equal(software.url, 'https://wemux.ai/download')
})

test('describedby and alternate markdown metadata helpers expose the expected head links', () => {
  assert.deepEqual(marketingLlmsDescribeLink, {
    href: '/llms.txt',
    rel: 'describedby',
    type: 'text/markdown',
  })
  assert.equal(marketingLlmsDescribeLinkTag, '<link rel="describedby" href="/llms.txt" type="text/markdown" />')
  assert.deepEqual(buildMarketingLlmsHeadLinks(), [marketingLlmsDescribeLink])
  assert.match(buildMarketingDiscoveryHeadLinkTags('/'), /<link rel="describedby" href="\/llms\.txt" type="text\/markdown" \/>/)
  assert.match(buildMarketingDiscoveryHeadLinkTags('/'), /<link rel="alternate" href="\/index\.md" type="text\/markdown" \/>/)
  assert.deepEqual(buildMarketingMarkdownAlternateLink('/pricing'), {
    href: '/pricing.md',
    rel: 'alternate',
    type: 'text/markdown',
  })
  assert.deepEqual(buildMarketingDiscoveryHeadLinks('/faq'), [
    marketingLlmsDescribeLink,
    { href: '/faq.md', rel: 'alternate', type: 'text/markdown' },
  ])
  assert.equal(buildMarketingMarkdownAlternateLink('/blog/what-is-an-ai-native-organization-os'), null)
})

test('core markdown pages are generated as pure markdown with expected lookup paths', () => {
  const pages = listMarketingMarkdownPages()
  assert.ok(pages.length >= 8)
  for (const page of pages) {
    assert.equal(page.contentType, 'text/markdown; charset=utf-8')
    assert.match(page.markdown, /^# /)
    assert.match(page.markdown, /^Source: https:\/\/wemux\.ai\//m)
    assert.doesNotMatch(page.markdown, /<!doctype|<html|<head|<body|<script/i)
    assert.ok(getMarketingMarkdownPageByRoutePath(page.routePath))
  }
  assert.equal(getMarketingMarkdownPageByRoutePath('/index.md')?.sourcePath, '/')
  const faqPage = getMarketingMarkdownPageByRoutePath('/faq.md')
  assert.ok(faqPage)
  for (const item of marketingFaqItems) {
    assert.ok(faqPage.markdown.includes(item.question))
    assert.ok(faqPage.markdown.includes(item.answer))
  }
})
