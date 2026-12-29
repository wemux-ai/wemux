import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  buildMarketingDocsSnapshot,
  defaultDocsContentDir,
  serializeMarketingDocsSnapshot,
} from './lib/marketing-docs-snapshot'

const outputPath = path.resolve(process.cwd(), 'packages/shared/src/marketing-docs-content.json')

async function main() {
  const snapshot = await buildMarketingDocsSnapshot(defaultDocsContentDir)
  const next = serializeMarketingDocsSnapshot(snapshot)

  try {
    const current = await readFile(outputPath, 'utf8')
    if (current === next) {
      console.log(`Marketing docs snapshot already up to date (${snapshot.pages.length} pages).`)
      return
    }
  } catch {
    // First generation.
  }

  await writeFile(outputPath, next, 'utf8')
  console.log(`Updated ${path.relative(process.cwd(), outputPath)} with ${snapshot.pages.length} public docs pages.`)
}

await main()
