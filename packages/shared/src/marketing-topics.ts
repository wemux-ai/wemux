// [INPUT]: 主题输入
// [OUTPUT]: 主题库
// [POS]: 营销主题
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type MarketingTopic = {
  description: string
  relatedTopicSlugs?: string[]
  slug: string
  title: string
  updatedAt?: string
}

export const marketingTopics: MarketingTopic[] = [
  {
    slug: 'ai-native-organization-os',
    title: 'AI-Native Organization OS',
    description: 'Guides on the AI-native organization OS: how teams plan tasks, coordinate agents, route workers, and review results, plus multi-agent orchestration reads.',
    relatedTopicSlugs: ['multi-agent-orchestration'],
    updatedAt: '2026-12-18',
  },
  {
    slug: 'ai-coding-delivery',
    title: 'AI Coding Delivery',
    description: 'Pages about turning AI coding output into routed, reviewable, production-facing delivery work.',
  },
  {
    slug: 'real-workstations',
    title: 'Real Workstations',
    description: 'Pages about why AI coding needs real machines, real repos, and accountable execution surfaces.',
  },
  {
    slug: 'persistent-ai-coding',
    title: 'Persistent AI Coding',
    description: 'Pages about keeping AI coding tasks alive across long-running workflows, time, and device changes.',
  },
  {
    slug: 'remote-handoff',
    title: 'Remote Handoff',
    description: 'Pages about moving active AI coding work between laptops, remote hosts, and cloud environments.',
  },
  {
    slug: 'multi-agent-orchestration',
    title: 'Multi-Agent Orchestration',
    description: 'Pages about coordinating multiple AI agents, routing tasks, and keeping execution reviewable.',
    relatedTopicSlugs: ['ai-native-organization-os'],
    updatedAt: '2026-12-18',
  },
  {
    slug: 'small-engineering-teams',
    title: 'Small Engineering Teams',
    description: 'Pages for small teams that need AI leverage without losing delivery control or execution visibility.',
  },
]

const marketingTopicMap = new Map<string, MarketingTopic>(marketingTopics.map((topic) => [topic.slug, topic]))

for (const topic of marketingTopics) {
  for (const relatedTopicSlug of topic.relatedTopicSlugs ?? []) {
    if (!marketingTopicMap.has(relatedTopicSlug)) {
      throw new Error(`Unknown related marketing topic slug "${relatedTopicSlug}" in ${topic.slug}`)
    }
  }
}

export function listMarketingTopics() {
  return marketingTopics
}

export function getMarketingTopicBySlug(slug: string) {
  return marketingTopicMap.get(slug) ?? null
}

export function listRelatedMarketingTopics(slug: string) {
  const topic = marketingTopicMap.get(slug)
  if (!topic) {
    return []
  }

  return (topic.relatedTopicSlugs ?? [])
    .map((relatedSlug) => marketingTopicMap.get(relatedSlug))
    .filter((relatedTopic): relatedTopic is MarketingTopic => relatedTopic !== undefined)
}
