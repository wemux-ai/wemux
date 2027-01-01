import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  getMarketingTopicBySlug,
  listMarketingTopics,
} from '@shared/marketing-topics'
import {
  listPublishedMarketingContentEntries,
  listPublishedMarketingContentEntriesByCollection,
  marketingCollections,
} from '@shared/marketing-content'

import {
  buildMarketingContentManifest,
  serializeMarketingContentManifest,
} from '../../../../scripts/lib/web-content-manifests.mjs'
import {
  getMarketingContentDocumentByCollectionSlug,
  getMarketingContentDocumentByPath,
  getMarketingRelatedTopics,
  getMarketingSiblingDocumentsByTopic,
  getMarketingTopicMarkdown,
  getMarketingTopicWithDocuments,
  getMarketingTopicsForDocument,
  listFeaturedMarketingContentDocumentsByCollection,
  listMarketingContentDocuments,
  listMarketingContentDocumentsByCollection,
  listMarketingTopicDocuments,
  listMarketingTopicsWithDocuments,
} from './marketing-content'

const repoRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const contentDir = path.join(repoRoot, 'apps/web/src/content')
const committedManifestPath = path.join(repoRoot, 'apps/web/src/lib/marketing-content.generated.json')

const readUtf8Normalized = (filePath: string) => readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n')

const stripGuideScopeSection = (markdown: string) => markdown.replace(
  /^## What this guide does not claim\n[\s\S]*?(?=^## )/m,
  '',
)

test('every published marketing entry materializes its markdown body', () => {
  const publishedEntries = listPublishedMarketingContentEntries()
  const documents = listMarketingContentDocuments()

  assert.ok(publishedEntries.length > 0)
  assert.equal(documents.length, publishedEntries.length)

  for (const entry of publishedEntries) {
    const document = getMarketingContentDocumentByPath(entry.path)
    assert.ok(document, `missing marketing document for ${entry.path}`)

    const sourcePath = path.join(contentDir, entry.collection, `${entry.slug}.md`)
    const expectedMarkdown = readUtf8Normalized(sourcePath)
    assert.equal(document.markdown, expectedMarkdown, `markdown mismatch for ${entry.path}`)
    assert.ok(document.markdown.trim().length > 0, `empty markdown for ${entry.path}`)
  }
})

test('collection indexes expose every published document and featured documents', () => {
  for (const collection of marketingCollections) {
    const expectedEntries = listPublishedMarketingContentEntriesByCollection(collection)
    const documents = listMarketingContentDocumentsByCollection(collection)

    assert.ok(expectedEntries.length > 0, `expected published entries for ${collection}`)
    assert.equal(documents.length, expectedEntries.length)
    assert.deepEqual(
      documents.map((document) => document.path),
      expectedEntries.map((entry) => entry.path),
    )
    assert.ok(documents.every((document) => document.markdown.trim().length > 0))

    const featured = listFeaturedMarketingContentDocumentsByCollection(collection)
    assert.ok(featured.every((document) => document.featured && document.markdown.trim().length > 0))
  }

  const newBlogPost = getMarketingContentDocumentByCollectionSlug('blog', 'what-is-an-ai-native-organization-os')
  assert.ok(newBlogPost)
  assert.match(newBlogPost.markdown, /^# /)
  assert.equal(getMarketingContentDocumentByCollectionSlug('blog', 'missing-slug'), null)
})

test('topic markdown and topic document listings load from content/topics', () => {
  const topicSlug = 'ai-native-organization-os'
  const expectedTopicMarkdown = readUtf8Normalized(path.join(contentDir, 'topics', `${topicSlug}.md`))

  assert.equal(getMarketingTopicMarkdown(topicSlug), expectedTopicMarkdown)
  assert.equal(getMarketingTopicMarkdown('missing-topic'), null)

  const topicDocuments = listMarketingTopicDocuments(topicSlug)
  assert.ok(topicDocuments.length > 0)
  assert.ok(topicDocuments.every((document) => document.markdown.trim().length > 0))

  const topic = getMarketingTopicWithDocuments(topicSlug)
  assert.ok(topic)
  assert.equal(topic.slug, topicSlug)
  assert.equal(topic.documents.length, topicDocuments.length)
  assert.equal(getMarketingTopicWithDocuments('missing-topic'), null)

  const allTopics = listMarketingTopicsWithDocuments()
  assert.equal(allTopics.length, listMarketingTopics().length)
  assert.ok(allTopics.every((entry) => Array.isArray(entry.documents)))

  const useCaseDocument = getMarketingContentDocumentByCollectionSlug('use-cases', 'ai-native-organization-os')
  assert.ok(useCaseDocument)
  const relatedTopics = getMarketingTopicsForDocument(useCaseDocument)
  assert.ok(relatedTopics.some((entry) => entry.slug === topicSlug))
  assert.deepEqual(getMarketingRelatedTopics(topicSlug), (getMarketingTopicBySlug(topicSlug)?.relatedTopicSlugs ?? []).map((slug) => getMarketingTopicBySlug(slug)).filter(Boolean))
  assert.ok(getMarketingSiblingDocumentsByTopic(useCaseDocument).every((document) => document.path !== useCaseDocument.path))
})

test('marketing content manifest automatically includes newly added markdown files', () => {
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-marketing-content-'))
  try {
    for (const dir of ['blog', 'compare', 'use-cases', 'topics']) {
      mkdirSync(path.join(fixtureRoot, dir), { recursive: true })
    }
    writeFileSync(path.join(fixtureRoot, 'blog/new-post.md'), '# New blog post\n', 'utf8')
    writeFileSync(path.join(fixtureRoot, 'compare/new-compare.md'), '# New comparison\n', 'utf8')
    writeFileSync(path.join(fixtureRoot, 'use-cases/new-use-case.md'), '# New use case\n', 'utf8')
    writeFileSync(path.join(fixtureRoot, 'topics/new-topic.md'), '# New topic\n', 'utf8')
    writeFileSync(path.join(fixtureRoot, 'blog/ignored.txt'), 'not markdown\n', 'utf8')

    const manifest = buildMarketingContentManifest(fixtureRoot)
    assert.deepEqual(Object.keys(manifest.documents), [
      '/blog/new-post',
      '/compare/new-compare',
      '/topics/new-topic',
      '/use-cases/new-use-case',
    ])
    assert.deepEqual(manifest.topics, {
      'new-topic': '# New topic\n',
    })
    assert.equal(manifest.documents['/blog/new-post'], '# New blog post\n')
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

test('committed marketing content manifest is up to date with content directories', () => {
  const expected = serializeMarketingContentManifest(buildMarketingContentManifest(contentDir))
  const actual = readUtf8Normalized(committedManifestPath)

  assert.equal(
    actual,
    expected,
    'stale apps/web/src/lib/marketing-content.generated.json; run `pnpm content:sync`',
  )
})

const localNodeEntrySpecs = [
  {
    collection: 'use-cases' as const,
    path: '/use-cases/local-node',
    slug: 'local-node',
    requiredPatterns: [
      /local node/i,
      /isolated Git worktree/i,
      /human review/i,
      /\/docs\/worker-install/,
      /\/docs\/en\/docs\/core-concepts\/execution-flow/,
      /\/docs\/en\/docs\/guides\/review-results/,
    ],
  },
  {
    collection: 'use-cases' as const,
    path: '/use-cases/self-hosted-ai-native-organization-os',
    slug: 'self-hosted-ai-native-organization-os',
    requiredPatterns: [
      /self-host/i,
      /control plane/i,
      /Apache-2\.0/,
      /\/docs\/worker-install/,
      /\/docs\/en\/docs\/core-concepts\/execution-flow/,
      /SELF-HOSTING\.md/,
    ],
  },
  {
    collection: 'blog' as const,
    path: '/blog/connect-local-node-verify-first-bot-task',
    slug: 'connect-local-node-verify-first-bot-task',
    requiredPatterns: [
      /local node/i,
      /Bot/i,
      /acceptance criteria/i,
      /\/docs\/worker-install/,
      /\/docs\/en\/docs\/guides\/review-results/,
      /\/docs\/en\/docs\/getting-started\/first-task/,
    ],
  },
] as const

test('local node and self-hosted entries load English content with public docs links and no unverified service promises', () => {
  for (const spec of localNodeEntrySpecs) {
    const document = getMarketingContentDocumentByCollectionSlug(spec.collection, spec.slug)
    assert.ok(document, `missing ${spec.path}`)
    assert.equal(document.path, spec.path)
    assert.equal(document.status, 'published')
    assert.match(document.markdown, /^# /)
    assert.ok(document.markdown.trim().split(/\s+/).length >= 180, `short content for ${spec.path}`)

    for (const pattern of spec.requiredPatterns) {
      assert.match(document.markdown, pattern, `${spec.path} missing ${pattern}`)
    }

    const docsLinks = [...document.markdown.matchAll(/\]\((\/docs\/[^)]+)\)/g)].map((match) => match[1])
    assert.ok(docsLinks.length > 0, `${spec.path} must link to public docs`)
    for (const docsLink of docsLinks) {
      assert.ok(
        docsLink === '/docs/worker-install' || /^\/docs\/en\/docs\/[a-z0-9-]+\/[a-z0-9-]+$/.test(docsLink),
        `${spec.path} has non-canonical public docs link ${docsLink}`,
      )
    }

    assert.doesNotMatch(document.markdown, /\bauto[- ]?pair(?:ing|ed)?\b/i)
    const markdownForServicePromises = spec.path === '/blog/connect-local-node-verify-first-bot-task'
      ? stripGuideScopeSection(document.markdown)
      : document.markdown
    assert.doesNotMatch(markdownForServicePromises, /\bremote desktop\b/i)
    assert.doesNotMatch(markdownForServicePromises, /\bmanaged cloud\b/i)
  }
})
