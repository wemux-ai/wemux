// [INPUT]: SEO 输入
// [OUTPUT]: SEO 配置
// [POS]: 营销站点 SEO
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { getMarketingContentEntryByPath, listPublishedMarketingContentEntries, listPublishedMarketingContentEntriesByTopic } from './marketing-content'
import { listMarketingTopics } from './marketing-topics'
import { siteSeoLastUpdated, siteSeoUpdatedAt } from './site-seo-config'

export type IndexedMarketingPage = {
  changeFrequency: 'weekly'
  description: string
  lastModified: string
  path: string
  priority: number
  title: string
}

const staticIndexedMarketingPages = [
  {
    path: '/pricing',
    title: 'wemux Pricing — Plans for AI-Native Teams & Self-Hosting',
    description: 'Compare wemux pricing for Free, Pro, and Team plans: what each tier unlocks, self-hosting options, and how to choose before you start.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.8,
  },
  {
    path: '/privacy',
    title: 'wemux Privacy Policy',
    description: 'How wemux handles account data, repositories, execution logs, worker metadata, and communications for the AI-Native Operating System for organizations.',
    lastModified: siteSeoLastUpdated,
    changeFrequency: 'weekly',
    priority: 0.6,
  },
  {
    path: '/terms',
    title: 'wemux Terms of Service',
    description: 'The public terms for accessing wemux, including acceptable use, billing, beta limitations, and responsibilities when running AI delivery workflows.',
    lastModified: siteSeoLastUpdated,
    changeFrequency: 'weekly',
    priority: 0.6,
  },
  {
    path: '/',
    title: 'wemux — AI-Native Organization OS for AI Agent Teams',
    description: 'wemux is the AI-native organization OS: plan tasks, orchestrate AI agents on real machines, route workers, and review every result with humans in control.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 1.0,
  },
  {
    path: '/faq',
    title: 'wemux FAQ for AI Coding Teams',
    description: 'Answers for teams evaluating wemux: what it does, where workers run, why it is not another AI chat demo, and how it fits real delivery workflows.',
    lastModified: siteSeoLastUpdated,
    changeFrequency: 'weekly',
    priority: 0.8,
  },
  {
    path: '/blog',
    title: 'wemux Blog — AI-Native Organization & Agent Delivery Guides',
    description: 'Guides and founder notes on AI-native organization OS, multi-agent orchestration, persistent AI coding, remote handoff, and real workstations.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.7,
  },
  {
    path: '/compare',
    title: 'wemux Comparisons — AI Coding Platform vs Chat & Editors',
    description: 'Compare wemux with Grok Build (formerly Cursor), Claude Code, Codex, Copilot, Devin, Grok Bot, and more for multi-agent delivery, routing, and team review.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.7,
  },
  {
    path: '/download',
    title: 'Download wemux Desktop App for macOS & Windows',
    description: 'Download the wemux desktop client for macOS and Windows: manage AI agent tasks, workers, logs, and review from one console.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.8,
  },
  {
    path: '/docs/worker-install',
    title: 'Install a wemux Worker and Complete Your First Pairing',
    description: 'The shortest public wemux worker install path for beta users: generate a connect command, run it on the target machine, and finish the first task flow.',
    lastModified: siteSeoLastUpdated,
    changeFrequency: 'weekly',
    priority: 0.8,
  },
  {
    path: '/use-cases',
    title: 'wemux Use Cases — AI Agent Orchestration for Teams',
    description: 'See how teams use wemux for AI coding delivery, multi-agent orchestration, remote handoff, and persistent execution across real machines.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.7,
  },
  {
    path: '/topics',
    title: 'Topics — AI-Native Organization & Multi-Agent Workflows',
    description: 'Browse wemux guides, comparisons, and use cases on AI-native organization OS, agent orchestration, remote handoff, and persistent AI coding.',
    lastModified: siteSeoUpdatedAt,
    changeFrequency: 'weekly',
    priority: 0.7,
  },
] satisfies IndexedMarketingPage[]

const contentIndexedMarketingPages = listPublishedMarketingContentEntries().map((entry) => ({
  path: entry.path,
  title: entry.title,
  description: entry.description,
  lastModified: entry.updatedAt,
  changeFrequency: 'weekly',
  priority: entry.collection === 'blog' ? 0.7 : 0.8,
})) satisfies IndexedMarketingPage[]

const topicIndexedMarketingPages = listMarketingTopics().map((topic) => ({
  path: `/topics/${topic.slug}`,
  title: `${topic.title} | wemux Topic`,
  description: topic.description,
  lastModified: [
    topic.updatedAt,
    ...listPublishedMarketingContentEntriesByTopic(topic.slug).map((entry) => entry.updatedAt),
  ]
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1) || siteSeoLastUpdated,
  changeFrequency: 'weekly',
  priority: 0.7,
})) satisfies IndexedMarketingPage[]

const indexedMarketingPages = [...staticIndexedMarketingPages, ...contentIndexedMarketingPages, ...topicIndexedMarketingPages]

const indexedMarketingPageMap = new Map(
  indexedMarketingPages.map((page) => [page.path, page] satisfies [string, IndexedMarketingPage]),
)

export function listSeoIndexedMarketingPages() {
  return indexedMarketingPages
}

export function getSeoIndexedMarketingPage(path: string) {
  return indexedMarketingPageMap.get(path) ?? null
}

export function getMarketingContentSeoPage(path: string) {
  const entry = getMarketingContentEntryByPath(path)
  if (!entry) {
    return null
  }

  return getSeoIndexedMarketingPage(entry.path)
}
