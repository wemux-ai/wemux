export type MarketingContentManifest = {
  documents: Record<string, string>
  topics: Record<string, string>
}

export type DocsContentManifest = {
  markdown: Record<string, string>
  meta: Record<string, unknown>
}

export type SyncWebContentManifestsOptions = {
  rootDir?: string
}

export type SyncWebContentManifestsResult = {
  changed: boolean
  docsChanged: boolean
  docsFileCount: number
  marketingChanged: boolean
  marketingDocumentCount: number
  marketingTopicCount: number
}

export const marketingContentDirRelative: string
export const marketingContentManifestRelative: string
export const docsContentDirRelative: string
export const docsContentManifestRelative: string

export function buildMarketingContentManifest(contentDir?: string): MarketingContentManifest
export function serializeMarketingContentManifest(manifest: MarketingContentManifest): string
export function buildDocsContentManifest(docsDir?: string): DocsContentManifest
export function serializeDocsContentManifest(manifest: DocsContentManifest): string
export function syncWebContentManifests(options?: SyncWebContentManifestsOptions): SyncWebContentManifestsResult
