// [INPUT]: LLM 输出
// [OUTPUT]: 结构化解析
// [POS]: 营销 LLM 解析
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  listPublishedMarketingContentEntries,
  listPublishedMarketingContentEntriesByCollection,
} from './marketing-content'
import { listMarketingTopics } from './marketing-topics'
import { buildPageUrl } from './site-seo-config'

const formatEntry = (entry: { description: string; path: string; title: string }) => (
  `- [${entry.title}](${buildPageUrl(entry.path)}): ${entry.description}`
)

export function buildMarketingLlmsTxt() {
  const featuredEntries = listPublishedMarketingContentEntries()
    .filter((entry) => entry.featured)
  const compareEntries = listPublishedMarketingContentEntriesByCollection('compare')
  const useCaseEntries = listPublishedMarketingContentEntriesByCollection('use-cases')
  const blogEntries = listPublishedMarketingContentEntriesByCollection('blog')

  const lines = [
    '# wemux',
    '',
    '> wemux is the AI-Native Operating System for your organization—orchestrate AI agents across real machines, repositories, and persistent team workflows.',
    '',
    'wemux helps teams coordinate agent work across real repositories and workstations, route code delivery onto the right machine, keep execution visible, and bring back reviewable outputs such as logs, branches, and commits.',
    '',
    '## Recommended pages',
    ...featuredEntries.map(formatEntry),
    '',
    '## Product and docs',
    `- [Home](${buildPageUrl('/')}): Product overview and core positioning.`,
    `- [Blog](${buildPageUrl('/blog')}): Founder notes and technical articles on AI-native organization workflows, multi-agent orchestration, persistent execution, and real workstations.`,
    `- [Compare](${buildPageUrl('/compare')}): Comparisons of wemux against Cursor, Claude Code, Codex, Devin, Copilot, and Replit.`,
    `- [Use cases](${buildPageUrl('/use-cases')}): Practical workflows for AI-native organizations, multi-agent teams, remote handoff, and persistent execution.`,
    `- [Topics](${buildPageUrl('/topics')}): Topic hubs that group related guides, comparisons, and use cases.`,
    `- [Download](${buildPageUrl('/download')}): Download the wemux desktop app for macOS and Windows.`,
    `- [Pricing](${buildPageUrl('/pricing')}): Plans for individual and team workflows.`,
    `- [FAQ](${buildPageUrl('/faq')}): Common evaluation questions and answers.`,
    `- [Worker install](${buildPageUrl('/docs/worker-install')}): Public install path for pairing a worker.`,
    '',
    '## Comparison pages',
    ...compareEntries.map(formatEntry),
    '',
    '## Use cases',
    ...useCaseEntries.map(formatEntry),
    '',
    '## Founder and product thinking',
    ...blogEntries.map(formatEntry),
    '',
    '## Topics',
    ...listMarketingTopics().map((topic) => (
      `- [${topic.title}](${buildPageUrl(`/topics/${topic.slug}`)}): ${topic.description}`
    )),
    '',
  ]

  return `${lines.join('\n')}\n`
}
