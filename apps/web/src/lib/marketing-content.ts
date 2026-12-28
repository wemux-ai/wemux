// [INPUT]: generated marketing content manifest + shared marketing metadata
// [OUTPUT]: MarketingContentDocument lists/lookups and topic markdown
// [POS]: web marketing content data layer (client + SSR)
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { getMarketingContentEntryByCollectionSlug, getMarketingContentEntryByPath, listFeaturedMarketingContentEntriesByCollection, listPublishedMarketingContentEntries, listPublishedMarketingContentEntriesByCollection, listPublishedMarketingContentEntriesByTopic, type MarketingContentCollection, type MarketingContentEntry } from '@shared/marketing-content'
import { getMarketingTopicBySlug, listMarketingTopics, listRelatedMarketingTopics } from '@shared/marketing-topics'

import marketingContentManifest from './marketing-content.generated.json'

export type MarketingContentDocument = MarketingContentEntry & {
  markdown: string
}

// 内容目录即路由来源：生成器扫描 `content/*/*.md` 产出静态清单，
// dev/build/typecheck 自动同步，Vite 与 Node 服务器产物均无需运行时 glob。
const contentMarkdownByPath = new Map<string, string>(
  Object.entries(marketingContentManifest.documents),
)

const topicMarkdownBySlug = new Map<string, string>(
  Object.entries(marketingContentManifest.topics),
)

export function getMarketingTopicMarkdown(slug: string) {
  return topicMarkdownBySlug.get(slug) ?? null
}

const materializeDocument = (entry: MarketingContentEntry | null): MarketingContentDocument | null => {
  if (!entry) {
    return null
  }

  const markdown = contentMarkdownByPath.get(entry.path)
  if (!markdown) {
    return null
  }

  return {
    ...entry,
    markdown,
  }
}

export function listMarketingContentDocuments() {
  return listPublishedMarketingContentEntries()
    .map((entry) => materializeDocument(entry))
    .filter((entry): entry is MarketingContentDocument => entry !== null)
}

export function listMarketingContentDocumentsByCollection(collection: MarketingContentCollection) {
  return listPublishedMarketingContentEntriesByCollection(collection)
    .map((entry) => materializeDocument(entry))
    .filter((entry): entry is MarketingContentDocument => entry !== null)
}

export function getMarketingContentDocumentByCollectionSlug(collection: MarketingContentCollection, slug: string) {
  return materializeDocument(getMarketingContentEntryByCollectionSlug(collection, slug))
}

export function getMarketingContentDocumentByPath(path: string) {
  return materializeDocument(getMarketingContentEntryByPath(path))
}

export function listMarketingTopicDocuments(topicSlug: string) {
  return listPublishedMarketingContentEntriesByTopic(topicSlug)
    .map((entry) => materializeDocument(entry))
    .filter((entry): entry is MarketingContentDocument => entry !== null)
}

export function listFeaturedMarketingContentDocumentsByCollection(collection: MarketingContentCollection) {
  return listFeaturedMarketingContentEntriesByCollection(collection)
    .map((entry) => materializeDocument(entry))
    .filter((entry): entry is MarketingContentDocument => entry !== null)
}

export function listMarketingTopicsWithDocuments() {
  return listMarketingTopics().map((topic) => ({
    ...topic,
    documents: listMarketingTopicDocuments(topic.slug),
  }))
}

export function getMarketingTopicWithDocuments(slug: string) {
  const topic = getMarketingTopicBySlug(slug)
  if (!topic) {
    return null
  }

  return {
    ...topic,
    documents: listMarketingTopicDocuments(slug),
  }
}

export function getMarketingTopicsForDocument(document: MarketingContentDocument) {
  return document.topicSlugs
    .map((slug) => getMarketingTopicBySlug(slug))
    .filter((topic): topic is NonNullable<ReturnType<typeof getMarketingTopicBySlug>> => topic !== null)
}

export function getMarketingSiblingDocumentsByTopic(document: MarketingContentDocument, maxItems = 4) {
  const siblingMap = new Map<string, MarketingContentDocument>()

  for (const topicSlug of document.topicSlugs) {
    for (const sibling of listMarketingTopicDocuments(topicSlug)) {
      if (sibling.path === document.path) {
        continue
      }

      if (!siblingMap.has(sibling.path)) {
        siblingMap.set(sibling.path, sibling)
      }
    }
  }

  return [...siblingMap.values()].slice(0, maxItems)
}

export function getMarketingRelatedTopics(slug: string) {
  return listRelatedMarketingTopics(slug)
}
