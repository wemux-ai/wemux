import path from 'node:path'

import { collectDocsModel } from '../../packages/shared/src/docs-fs'

export type MarketingDocsSnapshotPage = {
  description: string
  markdown: string
  sectionTitle: string
  title: string
  url: string
}

export type MarketingDocsSnapshot = {
  locale: 'en'
  pages: MarketingDocsSnapshotPage[]
}

export const defaultDocsContentDir = path.resolve(process.cwd(), 'apps/web/src/content/docs')

const normalizeMarkdown = (markdown: string) => markdown.replace(/\r\n/g, '\n').trim()

export async function buildMarketingDocsSnapshot(contentDir = defaultDocsContentDir): Promise<MarketingDocsSnapshot> {
  const model = await collectDocsModel(contentDir, 'en')
  const sectionTitleByUrl = new Map<string, string>()

  if (model.index) {
    sectionTitleByUrl.set(model.index.url, 'Overview')
  }
  for (const section of model.sections) {
    for (const page of section.pages) {
      sectionTitleByUrl.set(page.url, section.title)
    }
  }

  return {
    locale: 'en',
    pages: model.pages.map((page) => ({
      description: page.description ?? '',
      markdown: normalizeMarkdown(page.markdown),
      sectionTitle: sectionTitleByUrl.get(page.url) ?? 'Documentation',
      title: page.title,
      url: page.url,
    })),
  }
}

export function serializeMarketingDocsSnapshot(snapshot: MarketingDocsSnapshot) {
  return `${JSON.stringify(snapshot, null, 2)}\n`
}
