import { getIndexedMarketingPage } from '@shared/site-seo'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MarketingSection } from './marketing-page-layout'
import { getMarketingSiblingDocumentsByTopic, getMarketingTopicsForDocument, type MarketingContentDocument } from '../../lib/marketing-content'

const collectionIndexByCollection = {
  blog: { label: 'Blog', path: '/blog' },
  compare: { label: 'Comparisons', path: '/compare' },
  'use-cases': { label: 'Use Cases', path: '/use-cases' },
} as const

export function MarketingMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="marketing-markdown max-w-none text-sm leading-8 text-zinc-300">
      <ReactMarkdown
        components={{
          h1: ({ children }) => (
            <h2 className="mt-8 text-2xl font-medium tracking-[-0.04em] text-white first:mt-0">{children}</h2>
          ),
        }}
        remarkPlugins={[remarkGfm]}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  )
}

export function MarketingContentPage({
  children,
  document,
}: {
  children?: React.ReactNode
  document: MarketingContentDocument
}) {
  const authorLine = document.authorUrl ? (
    <a className="underline decoration-white/20 underline-offset-4 transition hover:text-white hover:decoration-white/60" href={document.authorUrl} rel="author" target="_blank">
      {document.author}
    </a>
  ) : (
    document.author
  )
  const collectionIndex = collectionIndexByCollection[document.collection]

  return (
    <MarketingSection
      description={
        <>Published {document.publishedAt} · Updated {document.updatedAt} · By {authorLine}</>
      }
      title={document.heroTitle}
    >
      <div className="space-y-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 border-y border-white/[0.08] py-3 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
          <a className="transition hover:text-white" href="/">Home</a>
          <span aria-hidden="true">/</span>
          <a className="transition hover:text-white" href={collectionIndex.path}>{collectionIndex.label}</a>
          <span aria-hidden="true">/</span>
          <span className="text-zinc-300" aria-current="page">{document.heroTitle}</span>
        </nav>
        <div className="flex flex-wrap gap-2">
          {getMarketingTopicsForDocument(document).map((topic) => (
            <a
              className="border border-white/[0.12] px-3 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-300 transition hover:border-white/30 hover:text-white"
              href={`/topics/${topic.slug}`}
              key={topic.slug}
            >
              {topic.title}
            </a>
          ))}
        </div>
        <div className="grid gap-4 border border-white/[0.08] bg-black/20 p-4 md:grid-cols-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">Point of View</p>
            <p className="mt-2 text-sm leading-7 text-zinc-300">{document.pointOfView}</p>
          </div>
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">Key Claim</p>
            <p className="mt-2 text-sm leading-7 text-zinc-300">{document.keyClaim}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
          <a className="transition hover:text-white" href="/blog">All blog posts</a>
          <a className="transition hover:text-white" href="/compare">All comparisons</a>
          <a className="transition hover:text-white" href="/use-cases">All use cases</a>
          <a className="transition hover:text-white" href="/topics">All topics</a>
        </div>
        <img
          alt={document.imageAlt}
          className="w-full border border-white/[0.08] bg-black/20 object-cover"
          loading="eager"
          src={document.imagePath}
        />
        <MarketingMarkdown markdown={document.markdown} />
        {children}
      </div>
    </MarketingSection>
  )
}

export function MarketingRelatedLinks({ currentPath, relatedPaths }: { currentPath: string; relatedPaths: string[] }) {
  const relatedPages = relatedPaths
    .map((path) => getIndexedMarketingPage(path))
    .filter((page): page is NonNullable<ReturnType<typeof getIndexedMarketingPage>> => page !== null)
    .filter((page) => page.path !== currentPath)

  if (!relatedPages.length) {
    return null
  }

  return (
    <MarketingSection
      description="Continue with related comparisons, use cases, and setup guides."
      title="Related reading"
    >
      <div className="flex flex-wrap gap-3 font-mono text-[10px] uppercase tracking-[0.18em]">
        {relatedPages.map((page) => (
          <a
            className="border border-white/[0.12] px-4 py-3 text-zinc-300 transition hover:border-white/30 hover:text-white"
            href={page.path}
            key={page.path}
          >
            {page.title}
          </a>
        ))}
        <a className="bg-white px-4 py-3 text-white transition hover:bg-zinc-200" href="/login">
          Book a demo
        </a>
      </div>
    </MarketingSection>
  )
}

export function MarketingTopicSiblingLinks({ document }: { document: MarketingContentDocument }) {
  const siblingDocuments = getMarketingSiblingDocumentsByTopic(document)

  if (!siblingDocuments.length) {
    return null
  }

  return (
    <MarketingSection
      description="More guides and notes on the same topics."
      title="Related articles"
    >
      <div className="grid gap-4 md:grid-cols-2">
        {siblingDocuments.map((sibling) => (
          <article className="border border-white/[0.08] bg-black/25 p-5" key={sibling.path}>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">{sibling.publishedAt}</p>
            <h3 className="mt-3 text-lg font-medium tracking-[-0.03em] text-white">
              <a className="transition hover:text-white" href={sibling.path}>
                {sibling.heroTitle}
              </a>
            </h3>
            <p className="mt-3 text-sm leading-7 text-zinc-400">{sibling.description}</p>
          </article>
        ))}
      </div>
    </MarketingSection>
  )
}

export function MarketingContentIndex({
  collectionLabel,
  documents,
}: {
  collectionLabel: string
  documents: MarketingContentDocument[]
}) {
  return (
    <MarketingSection
      description={`Browse ${collectionLabel.toLowerCase()} articles and guides.`}
      title={`Explore ${collectionLabel}`}
    >
      <div className="grid gap-4 md:grid-cols-2">
        {documents.map((document) => (
          <article className="border border-white/[0.08] bg-black/25 p-5" key={document.path}>
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
              {document.publishedAt}
            </p>
            <h2 className="mt-3 text-xl font-medium tracking-[-0.03em] text-white">
              <a className="transition hover:text-white" href={document.path}>
                {document.heroTitle}
              </a>
            </h2>
            <p className="mt-3 text-sm leading-7 text-zinc-400">{document.description}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {getMarketingTopicsForDocument(document).map((topic) => (
                <a
                  className="border border-white/[0.08] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-400 transition hover:border-white/25 hover:text-zinc-200"
                  href={`/topics/${topic.slug}`}
                  key={topic.slug}
                >
                  {topic.title}
                </a>
              ))}
            </div>
          </article>
        ))}
      </div>
    </MarketingSection>
  )
}

export function MarketingFeaturedContent({
  documents,
  title,
}: {
  documents: MarketingContentDocument[]
  title: string
}) {
  if (!documents.length) {
    return null
  }

  const [featured, ...rest] = documents

  return (
    <MarketingSection
      description="Selected reading from the team."
      title={title}
    >
      <div className="space-y-4">
        <article className="border border-white/[0.08] bg-black/25 p-6">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">Featured</p>
          <h2 className="mt-3 text-2xl font-medium tracking-[-0.04em] text-white">
            <a className="transition hover:text-white" href={featured.path}>
              {featured.heroTitle}
            </a>
          </h2>
          <p className="mt-4 text-sm leading-8 text-zinc-400">{featured.description}</p>
        </article>
        {rest.length ? (
          <div className="grid gap-4 md:grid-cols-2">
            {rest.map((document) => (
              <article className="border border-white/[0.08] bg-black/20 p-5" key={document.path}>
                <h3 className="text-lg font-medium tracking-[-0.03em] text-white">
                  <a className="transition hover:text-white" href={document.path}>
                    {document.heroTitle}
                  </a>
                </h3>
                <p className="mt-3 text-sm leading-7 text-zinc-400">{document.description}</p>
              </article>
            ))}
          </div>
        ) : null}
      </div>
    </MarketingSection>
  )
}

export function MarketingTopicIndex({
  topics,
}: {
  topics: Array<{
    description: string
    documents: MarketingContentDocument[]
    slug: string
    title: string
  }>
}) {
  return (
    <MarketingSection
      description="Browse topics that group related guides, comparisons, and use cases."
      title="Browse by topic"
    >
      <div className="grid gap-4 md:grid-cols-2">
        {topics.map((topic) => (
          <article className="border border-white/[0.08] bg-black/25 p-5" key={topic.slug}>
            <h2 className="text-xl font-medium tracking-[-0.03em] text-white">
              <a className="transition hover:text-white" href={`/topics/${topic.slug}`}>
                {topic.title}
              </a>
            </h2>
            <p className="mt-3 text-sm leading-7 text-zinc-400">{topic.description}</p>
            <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
              {topic.documents.length} linked pages
            </p>
          </article>
        ))}
      </div>
    </MarketingSection>
  )
}
