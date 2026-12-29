// [INPUT]: FAQ 请求
// [OUTPUT]: FAQ 页
// [POS]: FAQ 页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { marketingFaqItems } from '@shared/marketing-faq'
import { buildMarketingFaqStructuredData } from '@shared/marketing-structured-data'
import { requireIndexedMarketingPage } from '@shared/site-seo'
import { MarketingPageLayout, MarketingSection } from '../components/marketing/marketing-page-layout'
import { buildMarketingHead } from '../lib/marketing-site'

const seoPage = requireIndexedMarketingPage('/faq')
const { title, description } = seoPage

export const Route = createFileRoute('/faq')({
  head: () => buildMarketingHead({
    description,
    path: '/faq',
    structuredData: buildMarketingFaqStructuredData(),
    title,
  }),
  component: FaqRoute,
})

function FaqRoute() {
  return (
    <MarketingPageLayout
      description="This page answers the first questions engineering teams ask when they move from AI demos to a real delivery workflow."
      eyebrow="Wemux FAQ"
      title="Questions teams ask before they trust AI coding in a real repo."
    >
      <MarketingSection
        description="The FAQ is written for engineering leads and operators evaluating how AI work should move from prompt output to auditable delivery."
        title="Core answers"
      >
        <div className="divide-y divide-white/[0.08] border-y border-white/[0.08]">
          {marketingFaqItems.map((item) => (
            <article className="py-6" key={item.question}>
              <h3 className="text-xl font-medium tracking-[-0.03em] text-white">{item.question}</h3>
              <p className="mt-3 max-w-3xl text-sm leading-7 text-zinc-400">{item.answer}</p>
            </article>
          ))}
        </div>
      </MarketingSection>

      <MarketingSection
        description="Continue with the homepage, comparisons, and setup guides."
        title="Continue exploring"
      >
        <div className="flex flex-wrap gap-3 font-mono text-[10px] uppercase tracking-[0.18em]">
          <a className="border border-white/[0.12] px-4 py-3 text-zinc-300 transition hover:border-white/30 hover:text-white" href="/">
            Return to homepage
          </a>
          <a
            className="border border-white/[0.12] px-4 py-3 text-zinc-300 transition hover:border-white/30 hover:text-white"
            href="/compare/ai-chat-vs-ai-delivery"
          >
            Read chat vs delivery
          </a>
          <a className="border border-white/[0.12] px-4 py-3 text-zinc-300 transition hover:border-white/30 hover:text-white" href="/docs/worker-install">
            See worker install
          </a>
          <a className="border border-white/[0.12] px-4 py-3 text-zinc-300 transition hover:border-white/30 hover:text-white" href="/use-cases/ai-coding-delivery">
            AI coding delivery
          </a>
          <a className="bg-violet-600 px-4 py-3 text-white transition hover:bg-violet-500" href="/login">
            Book a demo
          </a>
        </div>
      </MarketingSection>
    </MarketingPageLayout>
  )
}
