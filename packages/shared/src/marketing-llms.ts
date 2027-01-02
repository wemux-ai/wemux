// [INPUT]: 公开营销内容、FAQ、公开文档快照
// [OUTPUT]: /llms.txt 与 /llms-full.txt 纯 Markdown + 路由/头部契约常量
// [POS]: 营销 LLM 发现内容生成器（私有 server 路由与公开 web 共用）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import marketingDocsContentJson from './marketing-docs-content.json'
import {
  listPublishedMarketingContentEntries,
  listPublishedMarketingContentEntriesByCollection,
} from './marketing-content'
import { marketingFaqItems } from './marketing-faq'
import { listMarketingTopics } from './marketing-topics'
import { buildPageUrl } from './site-seo-config'

export const marketingLlmsTxtPath = '/llms.txt'
export const marketingLlmsFullTxtPath = '/llms-full.txt'
export const marketingMarkdownContentType = 'text/markdown; charset=utf-8'
export const marketingLlmsTxtMaxBytes = 25 * 1024

type MarketingLlmsLink = {
  description: string
  path: string
  title: string
}

type MarketingDocsSnapshotPage = {
  description: string
  markdown: string
  sectionTitle: string
  title: string
  url: string
}

type MarketingDocsSnapshot = {
  locale: string
  pages: MarketingDocsSnapshotPage[]
}

const marketingDocsSnapshot = marketingDocsContentJson as MarketingDocsSnapshot

export const marketingPositioningSummary =
  'wemux is the AI-Native Operating System for your organization, an AI-native organization OS that orchestrates AI agents across real machines, repositories, and persistent team workflows.'

export const marketingPositioningDetail =
  'wemux helps teams coordinate agent work across real repositories and workstations, route code delivery onto the right machine, keep execution visible, and bring back reviewable outputs such as logs, branches, and commits. Teams can route work to local nodes on machines they control, start official cloud nodes on demand, transfer files between nodes, open remote terminals, and collaborate across web and desktop, with human acceptance recorded on the task by moving it to Done, while merging stays in your Git provider.'

export const marketingCoreCapabilityLinks: MarketingLlmsLink[] = [
  {
    path: '/docs/en/docs/core-concepts/execution-flow',
    title: 'Execution flow',
    description: 'How work moves from task intake and routing through isolated execution, human review, and delivery.',
  },
  {
    path: '/docs/en/docs/core-concepts/workers',
    title: 'Workers',
    description: 'How paired worker machines (local nodes) run AI agents in isolated Git worktrees and report logs, branches, and artifacts back.',
  },
  {
    path: '/docs/en/docs/core-concepts/tasks',
    title: 'Tasks',
    description: 'How tasks capture requirements, acceptance criteria, status, priority, and execution mode.',
  },
  {
    path: '/docs/en/docs/core-concepts/kanban',
    title: 'Kanban board',
    description: 'How distributed kanban stages track work from backlog through review and completion.',
  },
  {
    path: '/docs/en/docs/getting-started/workspaces',
    title: 'Workspaces',
    description: 'How shared workspaces keep people, agents, tasks, and execution context together in one place.',
  },
  {
    path: '/docs/en/docs/core-concepts/projects',
    title: 'Projects',
    description: 'How projects group repositories, tasks, workers, and team collaboration.',
  },
  {
    path: '/docs/en/docs/guides/review-results',
    title: 'Human review',
    description: 'How teams inspect logs, branches, and artifacts and decide whether to accept work by moving the task to Done, send it back with feedback, retry a failed run, or cancel a queued remote run.',
  },
  {
    path: '/use-cases/manage-multiple-ai-coding-agents',
    title: 'Multi-agent orchestration',
    description: 'How teams route work across multiple AI agents and keep execution and delivery reviewable.',
  },
  {
    path: '/use-cases/local-node',
    title: 'Local node',
    description: 'How teams connect a machine they control as a local node and run AI coding tasks in isolated Git worktrees.',
  },
  {
    path: '/use-cases/self-hosted-ai-native-organization-os',
    title: 'Self-hosted deployment',
    description: 'How teams self-host the open-source Wemux control plane and workers on their own infrastructure.',
  },
]

export const marketingCoreDocumentationLinks: MarketingLlmsLink[] = [
  {
    path: '/docs/en',
    title: 'Docs home',
    description: 'Entry point for English wemux documentation, guides, and reference pages.',
  },
  {
    path: '/docs/en/docs',
    title: 'Welcome to Wemux',
    description: 'Overview of the worker-first architecture and core concepts behind wemux.',
  },
  {
    path: '/docs/zh',
    title: 'Chinese docs',
    description: 'Entry point for Chinese wemux documentation and guides.',
  },
  {
    path: '/docs/en/docs/getting-started/first-task',
    title: 'Create your first task',
    description: 'Step-by-step walkthrough from task creation to worker execution and review.',
  },
  {
    path: '/docs/en/docs/guides/create-task',
    title: 'Create a task',
    description: 'How to define requirements, choose execution mode, and dispatch a task to a worker.',
  },
  {
    path: '/docs/en/docs/guides/manage-projects',
    title: 'Manage projects',
    description: 'How to create, configure, and organize projects, workers, and team collaboration.',
  },
  {
    path: '/docs/en/docs/guides/cli-reference',
    title: 'CLI reference',
    description: 'Command-line reference for managing projects, tasks, workspaces, agents, and channels.',
  },
  {
    path: '/docs/en/docs/configuration/opencode',
    title: 'OpenCode setup',
    description: 'How to configure the OpenCode agent runtime on wemux workers.',
  },
  {
    path: '/docs/en/docs/configuration/models',
    title: 'Model selection',
    description: 'How to choose and configure AI models for tasks, projects, and workers.',
  },
  {
    path: '/docs/en/docs/configuration/mcp',
    title: 'MCP servers',
    description: 'Configure MCP servers, including remote MCP OAuth 2.1 with dynamic client registration and encrypted server-side tokens.',
  },
  {
    path: '/docs/en/docs/troubleshooting/common-issues',
    title: 'Troubleshooting',
    description: 'Solutions to common issues encountered when running workers and tasks.',
  },
]

export const marketingCoreDownloadLinks: MarketingLlmsLink[] = [
  {
    path: '/docs/worker-install',
    title: 'Worker install',
    description: 'The shortest public path to generate a connect command, install a worker, pair a machine, and finish a first task.',
  },
  {
    path: '/download',
    title: 'Download',
    description: 'Download the Wemux desktop app for macOS and Windows, or open the browser console.',
  },
  {
    path: '/docs/en/docs/getting-started/installation',
    title: 'Installation guide',
    description: 'Install and configure the wemux worker on a machine and connect it to a control plane.',
  },
  {
    path: '/docs/en/docs/guides/pair-worker',
    title: 'Pair a worker',
    description: 'Connect a machine as a worker executor so it can receive and run tasks.',
  },
]

export const marketingCorePricingLinks: MarketingLlmsLink[] = [
  {
    path: '/pricing',
    title: 'Pricing',
    description: 'Public wemux pricing and plan differences for Free, Pro, and Team workflows.',
  },
]

export const marketingCoreOpenSourceLinks: MarketingLlmsLink[] = [
  {
    title: 'GitHub repository',
    path: '',
    description: 'Public Apache-2.0 source code for the wemux control plane, worker daemon, and web console.',
  },
  {
    path: '/docs/en/docs/getting-started/installation',
    title: 'Self-hosting guide',
    description: 'Steps for running wemux on your own machines and infrastructure.',
  },
  {
    path: '/pricing',
    title: 'Cloud and pricing',
    description: 'Public pricing page covering self-hosted and hosted wemux options.',
  },
]

export const marketingCoreFaqLinks: MarketingLlmsLink[] = [
  {
    path: '/faq',
    title: 'FAQ',
    description: 'Common evaluation questions and answers about what wemux does, where workers run, and how humans stay in control.',
  },
  {
    path: marketingLlmsFullTxtPath,
    title: 'Full LLM context',
    description: 'Merged concise full text of the wemux product overview and public documentation.',
  },
]

const githubRepositoryUrl = 'https://github.com/wemux-ai/wemux'

const resolveLinkUrl = (link: MarketingLlmsLink) => (
  link.path ? buildPageUrl(link.path) : githubRepositoryUrl
)

const formatLink = (link: MarketingLlmsLink) => (
  `- [${link.title}](${resolveLinkUrl(link)}): ${link.description}`
)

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
    '# Wemux',
    '',
    `> ${marketingPositioningSummary}`,
    '',
    `Base URL: ${buildPageUrl('/')}`,
    '',
    '## Product positioning',
    `- [Home](${buildPageUrl('/')}): Product overview for wemux as the AI-native organization operating system that coordinates people, agents, tasks, workers, and human review.`,
    `- [AI-native organization OS use case](${buildPageUrl('/use-cases/ai-native-organization-os')}): How teams plan work, command agent teams, route workers, and review results in one operating layer.`,
    `- [What is an AI-native organization operating system?](${buildPageUrl('/blog/what-is-an-ai-native-organization-os')}): A plain definition of the shared layer that coordinates people, agents, tasks, workers, and human review.`,
    `- [AI-native organization OS topic](${buildPageUrl('/topics/ai-native-organization-os')}): Collected guides and pages on running teams and agents in one AI-native operating layer.`,
    `- [AI chat vs AI delivery](${buildPageUrl('/compare/ai-chat-vs-ai-delivery')}): Why chat interfaces alone do not carry tasks, status, execution, and review over time.`,
    '',
    '## Core capabilities',
    ...marketingCoreCapabilityLinks.map(formatLink),
    '',
    '## Documentation',
    ...marketingCoreDocumentationLinks.map(formatLink),
    '',
    '## Download and install',
    ...marketingCoreDownloadLinks.map(formatLink),
    '',
    '## Pricing',
    ...marketingCorePricingLinks.map(formatLink),
    '',
    '## Open source and cloud',
    'wemux is open source under Apache-2.0 and can be self-hosted; hosted cloud usage is described on the public pricing page.',
    '',
    ...marketingCoreOpenSourceLinks.map(formatLink),
    '',
    '## FAQ',
    ...marketingCoreFaqLinks.map(formatLink),
    '',
    '## Recommended pages',
    ...featuredEntries.map(formatEntry),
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

const rewriteDocsLinks = (markdown: string) => markdown.replace(
  /\]\((\/docs\/[^)\s]+)\)/g,
  (match, rawPath: string) => {
    if (
      rawPath === '/docs'
      || rawPath.startsWith('/docs/en')
      || rawPath.startsWith('/docs/zh')
      || rawPath.startsWith('/docs/worker-install')
    ) {
      return match
    }

    const suffix = rawPath.slice('/docs/'.length)
    return `](/docs/en/docs/${suffix})`
  },
)

const demoteDocsMarkdown = (markdown: string, title: string) => {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const output: string[] = []
  let inCodeFence = false
  let removedTitleHeading = false

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence
      output.push(line)
      continue
    }

    if (!inCodeFence) {
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (heading) {
        const [, hashes, headingText] = heading
        if (!removedTitleHeading && hashes.length === 1) {
          removedTitleHeading = true
          continue
        }
        const nextDepth = Math.min(hashes.length + 3, 6)
        const rawTitle = headingText.trim()
        const isTitle = rawTitle.toLowerCase() === title.toLowerCase()
        if (!removedTitleHeading && isTitle) {
          removedTitleHeading = true
          continue
        }
        output.push(`${'#'.repeat(nextDepth)} ${rawTitle}`)
        continue
      }
    }

    output.push(line)
  }

  return output.join('\n').trim()
}

const formatDocsPage = (page: MarketingDocsSnapshotPage) => [
  `#### ${page.title}`,
  '',
  page.description ? `_${page.description}_` : '',
  page.description ? '' : undefined,
  `Source: ${buildPageUrl(page.url)}`,
  '',
  rewriteDocsLinks(demoteDocsMarkdown(page.markdown, page.title)),
  '',
].filter((line): line is string => line !== undefined).join('\n')

const formatDocsSection = (pages: MarketingDocsSnapshotPage[]) => {
  const lines: string[] = []
  let currentSection = ''

  for (const page of pages) {
    if (page.sectionTitle !== currentSection) {
      currentSection = page.sectionTitle
      lines.push(`### ${currentSection}`, '')
    }
    lines.push(formatDocsPage(page))
  }

  return lines
}

export function buildMarketingLlmsFullTxt() {
  const featuredEntries = listPublishedMarketingContentEntries().filter((entry) => entry.featured)
  const compareEntries = listPublishedMarketingContentEntriesByCollection('compare')
  const useCaseEntries = listPublishedMarketingContentEntriesByCollection('use-cases')
  const blogEntries = listPublishedMarketingContentEntriesByCollection('blog')

  const lines = [
    '# Wemux — Full LLM Context',
    '',
    `> ${marketingPositioningSummary}`,
    '',
    `Base URL: ${buildPageUrl('/')}`,
    '',
    '## Product overview',
    marketingPositioningDetail,
    '',
    'wemux treats people, agents, tasks, and execution as one operating loop: plan work on a shared board, route tasks to real workers, keep execution visible, and keep final approval with humans.',
    '',
    '### Core capabilities',
    ...marketingCoreCapabilityLinks.map((link) => `- **${link.title}**: ${link.description}`),
    '',
    '### Open source and cloud',
    'wemux is open source under Apache-2.0 and self-hostable; hosted cloud usage is described on the public pricing page.',
    '',
    `- [Pricing](${buildPageUrl('/pricing')}): Public wemux pricing and plan differences for Free, Pro, and Team workflows.`,
    `- [GitHub repository](${githubRepositoryUrl}): Public source code for the wemux control plane, worker daemon, and web console.`,
    '',
    '### Featured pages',
    ...featuredEntries.map(formatEntry),
    '',
    '### Use cases',
    ...useCaseEntries.map(formatEntry),
    '',
    '### Comparisons',
    ...compareEntries.map(formatEntry),
    '',
    '### Blog',
    ...blogEntries.map(formatEntry),
    '',
    '### Topics',
    ...listMarketingTopics().map((topic) => (
      `- [${topic.title}](${buildPageUrl(`/topics/${topic.slug}`)}): ${topic.description}`
    )),
    '',
    '## FAQ',
    ...marketingFaqItems.flatMap((item) => [
      `### ${item.question}`,
      '',
      item.answer,
      '',
    ]),
    '## Documentation',
    '',
    ...formatDocsSection(marketingDocsSnapshot.pages),
    '',
  ]

  return `${lines.join('\n')}\n`
}
