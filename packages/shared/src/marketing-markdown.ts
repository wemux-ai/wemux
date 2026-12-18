// [INPUT]: 公开营销索引页、FAQ、主题与公开内容元数据
// [OUTPUT]: 核心页 Markdown 镜像（.md 路由契约）与 alternate link 助手
// [POS]: AI Discovery 核心页面纯 Markdown 版本生成器
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { getSeoIndexedMarketingPage } from './marketing-site-seo'
import {
  listPublishedMarketingContentEntriesByCollection,
  type MarketingContentCollection,
} from './marketing-content'
import { marketingFaqItems } from './marketing-faq'
import {
  marketingCoreCapabilityLinks,
  marketingCoreDocumentationLinks,
  marketingCoreDownloadLinks,
  marketingCoreFaqLinks,
  marketingCoreOpenSourceLinks,
  marketingCorePricingLinks,
  marketingMarkdownContentType,
  marketingPositioningDetail,
} from './marketing-llms'
import { listMarketingTopics } from './marketing-topics'
import { buildPageUrl } from './site-seo-config'

export type MarketingMarkdownPage = {
  contentType: typeof marketingMarkdownContentType
  description: string
  markdown: string
  routePath: string
  sourcePath: string
  title: string
}

export type MarketingMarkdownAlternateLink = {
  href: string
  rel: 'alternate'
  type: 'text/markdown'
}

const markdownSourcePaths = [
  '/',
  '/pricing',
  '/faq',
  '/download',
  '/docs/worker-install',
  '/blog',
  '/compare',
  '/use-cases',
  '/topics',
] as const

const resolveMarkdownRoutePath = (sourcePath: string) => (
  sourcePath === '/' ? '/index.md' : `${sourcePath}.md`
)

const formatAnnotatedLink = (link: { description: string; path: string; title: string }) => (
  `- [${link.title}](${link.path ? buildPageUrl(link.path) : 'https://github.com/wemux-ai/wemux'}): ${link.description}`
)

const formatContentCollection = (collection: MarketingContentCollection) => {
  const entries = listPublishedMarketingContentEntriesByCollection(collection)
  return entries.map((entry) => [
    `- [${entry.title}](${buildPageUrl(entry.path)}): ${entry.description}`,
    entry.pointOfView ? `  Point of view: ${entry.pointOfView}` : '',
    entry.keyClaim ? `  Key claim: ${entry.keyClaim}` : '',
  ].filter(Boolean).join('\n'))
}

const buildMarkdownBody = (sourcePath: string) => {
  switch (sourcePath) {
    case '/':
      return [
        marketingPositioningDetail,
        '',
        '## Positioning',
        `- [Home](${buildPageUrl('/')}): Product overview for wemux as the AI-native organization operating system.`,
        `- [AI-native organization OS use case](${buildPageUrl('/use-cases/ai-native-organization-os')}): How teams plan work, command agent teams, route workers, and review results in one operating layer.`,
        `- [What is an AI-native organization operating system?](${buildPageUrl('/blog/what-is-an-ai-native-organization-os')}): A plain definition of the operating layer that coordinates people, agents, tasks, workers, and human review.`,
        '',
        '## Core capabilities',
        ...marketingCoreCapabilityLinks.map(formatAnnotatedLink),
        '',
        '## Documentation',
        ...marketingCoreDocumentationLinks.map(formatAnnotatedLink),
        '',
        '## Download and install',
        ...marketingCoreDownloadLinks.map(formatAnnotatedLink),
        '',
        '## Pricing',
        ...marketingCorePricingLinks.map(formatAnnotatedLink),
        '',
        '## Open source and cloud',
        'wemux is open source under Apache-2.0 and can be self-hosted; hosted cloud usage is described on the public pricing page.',
        '',
        ...marketingCoreOpenSourceLinks.map(formatAnnotatedLink),
        '',
        '## FAQ',
        ...marketingFaqItems.flatMap((item) => [
          `### ${item.question}`,
          '',
          item.answer,
          '',
        ]),
        ...marketingCoreFaqLinks.map(formatAnnotatedLink),
      ].join('\n')
    case '/faq':
      return marketingFaqItems.flatMap((item) => [
        `## ${item.question}`,
        '',
        item.answer,
        '',
      ]).join('\n')
    case '/pricing':
      return [
        'Pricing plans, limits, and plan comparisons are published on the pricing page.',
        '',
        `See ${buildPageUrl('/pricing')} for the current Free, Pro, and Team plan details.`,
      ].join('\n')
    case '/download':
      return [
        'The wemux desktop app is available for macOS, Windows, and Linux with version info and release notes on the download page.',
        '',
        `See ${buildPageUrl('/download')} for current builds.`,
        '',
        'After installing the desktop app, pair a worker or visit the worker install guide:',
        '',
        ...marketingCoreDownloadLinks.map(formatAnnotatedLink),
      ].join('\n')
    case '/docs/worker-install':
      return [
        'The fast path to pair a machine: open Execution in wemux, create a new executor, generate a connect command, run it on the target machine, and complete one task flow.',
        '',
        '1. Generate a connect command in the Wemux Execution page.',
        '2. Run the generated command on the target machine (Local macOS/Linux, Windows, or Docker).',
        '3. Confirm the paired machine shows online and route the first task to it.',
        '4. Confirm logs, branch output, and a review path come back.',
        '',
        `Full install reference: ${buildPageUrl('/docs/en/docs/getting-started/installation')}`,
        '',
        ...marketingCoreDownloadLinks.map(formatAnnotatedLink),
      ].join('\n')
    case '/blog':
    case '/compare':
    case '/use-cases': {
      const collection = sourcePath.slice(1) as MarketingContentCollection
      return formatContentCollection(collection).join('\n')
    }
    case '/topics':
      return listMarketingTopics().map((topic) => (
        `- [${topic.title}](${buildPageUrl(`/topics/${topic.slug}`)}): ${topic.description}`
      )).join('\n')
    default:
      return ''
  }
}

const buildMarketingMarkdownPage = (sourcePath: string): MarketingMarkdownPage | null => {
  if (!(markdownSourcePaths as readonly string[]).includes(sourcePath)) {
    return null
  }

  const page = getSeoIndexedMarketingPage(sourcePath)
  if (!page) {
    return null
  }

  const body = buildMarkdownBody(sourcePath).trim()
  const markdown = [
    `# ${page.title}`,
    '',
    `> ${page.description}`,
    '',
    `Source: ${buildPageUrl(sourcePath)}`,
    '',
    body,
    '',
  ].join('\n')

  return {
    contentType: marketingMarkdownContentType,
    description: page.description,
    markdown,
    routePath: resolveMarkdownRoutePath(sourcePath),
    sourcePath,
    title: page.title,
  }
}

export function listMarketingMarkdownPages(): MarketingMarkdownPage[] {
  return markdownSourcePaths
    .map((sourcePath) => buildMarketingMarkdownPage(sourcePath))
    .filter((page): page is MarketingMarkdownPage => page !== null)
}

export function getMarketingMarkdownPageByRoutePath(routePath: string) {
  return listMarketingMarkdownPages().find((page) => page.routePath === routePath) ?? null
}

export function buildMarketingMarkdownAlternatePath(sourcePath: string) {
  const page = buildMarketingMarkdownPage(sourcePath)
  return page?.routePath ?? null
}

export function buildMarketingMarkdownAlternateLink(sourcePath: string): MarketingMarkdownAlternateLink | null {
  const href = buildMarketingMarkdownAlternatePath(sourcePath)
  if (!href) {
    return null
  }

  return {
    href,
    rel: 'alternate',
    type: 'text/markdown' as const,
  }
}

export function buildMarketingMarkdownRouteLookup() {
  return new Map(listMarketingMarkdownPages().map((page) => [page.routePath, page]))
}
