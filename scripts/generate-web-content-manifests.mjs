import { syncWebContentManifests } from './lib/web-content-manifests.mjs'

const result = syncWebContentManifests()

if (result.changed) {
  console.log(
    `Updated web content manifests: ${result.marketingDocumentCount} marketing docs (${result.marketingTopicCount} topics), ${result.docsFileCount} docs pages.`,
  )
} else {
  console.log(
    `Web content manifests already up to date: ${result.marketingDocumentCount} marketing docs (${result.marketingTopicCount} topics), ${result.docsFileCount} docs pages.`,
  )
}
