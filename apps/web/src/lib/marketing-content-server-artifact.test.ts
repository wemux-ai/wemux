import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { build as esbuild } from 'esbuild'

import { listPublishedMarketingContentEntries } from '@shared/marketing-content'

const repoRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))

const serverEntrySource = `
import './apps/web/src/routes/blog.index'
import './apps/web/src/routes/blog.$slug'
import './apps/web/src/routes/compare.index'
import './apps/web/src/routes/compare.$slug'
import './apps/web/src/routes/use-cases.index'
import './apps/web/src/routes/use-cases.$slug'
import './apps/web/src/routes/topics.index'
import './apps/web/src/routes/topics.$slug'
import { listMarketingContentDocuments, getMarketingTopicMarkdown } from './apps/web/src/lib/marketing-content'
import { getDocsModel } from './apps/web/src/lib/docs/docs-source'

export const summary = {
  docsEnPages: getDocsModel('en').pages.length,
  marketingDocuments: listMarketingContentDocuments().length,
  marketingRoutesRegistered: true,
  topicMarkdownLength: getMarketingTopicMarkdown('ai-native-organization-os')?.length ?? 0,
}
`

test('server esbuild bundle loads marketing/docs routes in Node without Vite-only runtime APIs', async () => {
  const tempRoot = path.join(repoRoot, 'tmp')
  mkdirSync(tempRoot, { recursive: true })
  const tempDir = mkdtempSync(path.join(tempRoot, 'server-artifact-'))
  const outfile = path.join(tempDir, 'entry.mjs')

  try {
    await esbuild({
      bundle: true,
      format: 'esm',
      loader: {
        '.md': 'text',
        '.mdx': 'text',
      },
      logLevel: 'silent',
      outfile,
      packages: 'external',
      platform: 'node',
      sourcemap: false,
      stdin: {
        contents: serverEntrySource,
        loader: 'ts',
        resolveDir: repoRoot,
        sourcefile: 'server-artifact-entry.ts',
      },
      target: 'node22',
      tsconfig: path.join(repoRoot, 'tsconfig.server.json'),
    })

    const artifact = readFileSync(outfile, 'utf8')
    assert.doesNotMatch(artifact, /\bimport\.meta\.glob\b/, 'server artifact must not contain runtime import.meta.glob')
    assert.doesNotMatch(artifact, /\bimport\.meta\.hot\b/, 'server artifact must not contain runtime import.meta.hot')
    assert.doesNotMatch(artifact, /\bimport\.meta\.env\.DEV\b/, 'server artifact must not contain unguarded import.meta.env.DEV')
    assert.doesNotMatch(
      artifact,
      /(?:from\s+|import\s*\(\s*)["'][^"']+\?(?:raw|url)["']/,
      'server artifact must not contain unresolved ?raw/?url imports',
    )

    const imported = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`) as {
      summary: {
        docsEnPages: number
        marketingDocuments: number
        marketingRoutesRegistered: boolean
        topicMarkdownLength: number
      }
    }

    assert.equal(imported.summary.marketingRoutesRegistered, true)
    assert.equal(imported.summary.marketingDocuments, listPublishedMarketingContentEntries().length)
    assert.ok(imported.summary.topicMarkdownLength > 0)
    assert.ok(imported.summary.docsEnPages > 0)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
